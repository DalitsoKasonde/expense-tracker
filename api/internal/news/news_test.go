package news

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

var now = time.Date(2027, 1, 2, 12, 0, 0, 0, time.UTC)

const rss = `<?xml version="1.0" encoding="UTF-8"?>
<rss xmlns:atom="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/" version="2.0"><channel>
<title>The paper</title><link>https://paper.test</link><atom:link href="https://paper.test/feed" rel="self"/>
<item><title>Older</title><link>https://paper.test/1</link><pubDate>Fri, 01 Jan 2027 08:00:00 +0200</pubDate></item>
<item><title><![CDATA[Kwacha &amp; <b>copper</b> &#8217;rise&#8217;]]></title><link> https://paper.test/2?a=1&amp;b=2 </link><pubDate>Sat, 02 Jan 2027 09:00:00 GMT</pubDate></item>
<item><title>Runs in the app</title><link>javascript:alert(1)</link></item>
<item><title></title><link>https://paper.test/3</link></item>
<item><title>From tomorrow</title><link>https://paper.test/4</link><pubDate>Sun, 03 Jan 2027 09:00:00 GMT</pubDate></item>
<item><title>No date&nbsp;here</title><link>https://paper.test/5</link></item>
</channel></rss>`

const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><title>Talk</title><link href="https://talk.test"/>
<entry><title type="html">Why it rains</title><link rel="self" href="https://talk.test/api/9"/><link rel="alternate" href="https://talk.test/9"/><published>2027-01-02T07:30:00Z</published><updated>2027-01-02T11:00:00Z</updated></entry></feed>`

func titles(headlines []Headline) string {
	var all []string
	for _, headline := range headlines {
		all = append(all, headline.Title)
	}
	return strings.Join(all, " | ")
}

func TestHeadlinesAreReadAsPlainWordsWithSafeLinks(t *testing.T) {
	headlines, err := parse(strings.NewReader(rss), "paper", now)
	if err != nil {
		t.Fatal(err)
	}
	if got := titles(headlines); got != "From tomorrow | Kwacha & copper ’rise’ | Older | No date here" {
		t.Errorf("titles = %q", got)
	}
	if !headlines[0].PublishedAt.Equal(now) {
		t.Errorf("a story from tomorrow is dated %v", headlines[0].PublishedAt)
	}
	if headlines[1].URL != "https://paper.test/2?a=1&b=2" || headlines[3].PublishedAt != nil {
		t.Errorf("%+v", headlines)
	}
	headlines, err = parse(strings.NewReader(atom), "talk", now)
	if err != nil || len(headlines) != 1 || headlines[0].URL != "https://talk.test/9" || headlines[0].PublishedAt.Hour() != 7 {
		t.Errorf("atom: %+v %v", headlines, err)
	}
}

func TestAFeedThatIsCutShortKeepsWhatCame(t *testing.T) {
	headlines, err := parse(strings.NewReader(rss[:strings.Index(rss, "<item><title></title>")+10]), "paper", now)
	if err != nil || len(headlines) != 2 {
		t.Errorf("%q %v", titles(headlines), err)
	}
	for _, page := range []string{"", "<html><body>Moved", `{"no":"feed"}`} {
		if headlines, err := parse(strings.NewReader(page), "paper", now); err == nil {
			t.Errorf("%q gave %+v", page, headlines)
		}
	}
}

func TestOnlyWebAddressesAreLinks(t *testing.T) {
	for text, want := range map[string]string{
		"https://a.test/x": "https://a.test/x", " http://a.test ": "http://a.test",
		"javascript:alert(1)": "", "data:text/html,x": "", "//a.test": "", "/x": "", "https://": "", "https://bank.test@evil.test/": "", "a.test": "",
	} {
		if got := Link(text); got != want {
			t.Errorf("Link(%q) = %q", text, got)
		}
	}
}

type answers func(*http.Request) (*http.Response, error)

func (a answers) RoundTrip(r *http.Request) (*http.Response, error) { return a(r) }

func TestASiteIsAskedOnceInHalfAnHourAndLeftAloneWhenItIsDown(t *testing.T) {
	clock, asked, down := now, atomic.Int32{}, atomic.Bool{}
	reader := NewReader(&http.Client{Transport: answers(func(*http.Request) (*http.Response, error) {
		asked.Add(1)
		if down.Load() {
			return nil, errors.New("down")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(rss))}, nil
	})}, func() time.Time { return clock })
	read := func(wantAsked int32, wantTitles int, wantFailed string) {
		t.Helper()
		headlines, failed := reader.Read(context.Background(), []string{"bbc-africa", "no-such-paper"})
		if asked.Load() != wantAsked || len(headlines) != wantTitles || strings.Join(failed, ",") != wantFailed {
			t.Errorf("asked %d times, want %d; %d headlines, failed %q", asked.Load(), wantAsked, len(headlines), failed)
		}
	}
	read(1, 4, "")
	clock = clock.Add(29 * time.Minute)
	read(1, 4, "")
	down.Store(true)
	clock = clock.Add(time.Minute)
	// Out of reach, the last ones are still news.
	read(2, 4, "")
	clock = clock.Add(4 * time.Minute)
	read(2, 4, "")
	clock = clock.Add(48 * time.Hour)
	read(3, 0, "BBC Africa")
	down.Store(false)
	clock = clock.Add(5 * time.Minute)
	read(4, 4, "")
}

func TestTheSameStoryFromTwoSourcesIsShownOnce(t *testing.T) {
	reader := NewReader(&http.Client{Transport: answers(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(rss))}, nil
	})}, func() time.Time { return now })
	if headlines, _ := reader.Read(context.Background(), []string{"bbc-africa", "bbc-world"}); len(headlines) != 4 {
		t.Errorf("%q", titles(headlines))
	}
}

func TestARedirectToAnInsecureAddressIsRefused(t *testing.T) {
	check := NewClient().CheckRedirect
	insecure, _ := http.NewRequest("GET", "http://127.0.0.1/", nil)
	secure, _ := http.NewRequest("GET", "https://paper.test/", nil)
	if check(insecure, nil) == nil || check(secure, nil) != nil {
		t.Error("only secure redirects may be followed")
	}
}

func TestEverySourceCanBeStored(t *testing.T) {
	seen := map[string]bool{}
	for _, source := range Sources {
		if seen[source.ID] || strings.Trim(source.ID, "abcdefghijklmnopqrstuvwxyz-") != "" || Link(source.feed) == "" || !strings.HasPrefix(source.feed, "https://") {
			t.Errorf("%+v", source)
		}
		seen[source.ID] = true
	}
}
