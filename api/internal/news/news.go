// Package news reads headlines from a short list of news sites.
//
// The list is fixed here and not something a person can add to, so the server
// never fetches an address somebody gave it. Only the headline, its link and its
// time are kept, in memory: the story is read on the site that wrote it.
package news

import (
	"cmp"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"html"
	"io"
	"log"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

type Source struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Topic string `json:"topic"`
	feed  string
}

// Sources is in the order people are shown them.
var Sources = []Source{
	{"lusaka-times", "Lusaka Times", "Zambia", "https://www.lusakatimes.com/feed/"},
	{"news-diggers", "News Diggers", "Zambia", "https://diggers.news/feed/"},
	{"daily-mail", "Zambia Daily Mail", "Zambia", "https://www.daily-mail.co.zm/feed/"},
	{"bbc-africa", "BBC Africa", "Africa and the world", "https://feeds.bbci.co.uk/news/world/africa/rss.xml"},
	{"bbc-world", "BBC World", "Africa and the world", "https://feeds.bbci.co.uk/news/world/rss.xml"},
	{"al-jazeera", "Al Jazeera", "Africa and the world", "https://www.aljazeera.com/xml/rss/all.xml"},
	{"bbc-business", "BBC Business", "Business and technology", "https://feeds.bbci.co.uk/news/business/rss.xml"},
	{"bbc-technology", "BBC Technology", "Business and technology", "https://feeds.bbci.co.uk/news/technology/rss.xml"},
	{"ars-technica", "Ars Technica", "Business and technology", "https://feeds.arstechnica.com/arstechnica/index"},
	{"conversation-africa", "The Conversation Africa", "Learning", "https://theconversation.com/africa/articles.atom"},
	{"nasa", "NASA", "Learning", "https://www.nasa.gov/feed/"},
	{"vatican-news", "Vatican News", "Faith", "https://www.vaticannews.va/en.rss.xml"},
}

// Find returns nil for a source that is not in the list, or no longer is.
func Find(id string) *Source {
	if i := slices.IndexFunc(Sources, func(source Source) bool { return source.ID == id }); i >= 0 {
		return &Sources[i]
	}
	return nil
}

type Headline struct {
	Source string `json:"source"`
	Title  string `json:"title"`
	URL    string `json:"url"`
	// Null when the site does not say.
	PublishedAt *time.Time `json:"publishedAt"`
}

const (
	fresh = 30 * time.Minute
	// A site that is down is left alone for a while instead of holding up
	// everyone who opens the page.
	retry = 5 * time.Minute
	// Older than this, a headline is no longer news.
	stale       = 48 * time.Hour
	perSource   = 15
	maxFeed     = 4 << 20
	longestName = 300
)

type kept struct {
	mutex     sync.Mutex
	headlines []Headline
	fetched   time.Time
	tried     time.Time
}

// Reader fetches each source at most once in half an hour, for everyone.
type Reader struct {
	client *http.Client
	now    func() time.Time
	kept   map[string]*kept
}

func NewReader(client *http.Client, now func() time.Time) *Reader {
	reader := &Reader{client: client, now: now, kept: map[string]*kept{}}
	for _, source := range Sources {
		reader.kept[source.ID] = &kept{}
	}
	return reader
}

// NewClient only follows a redirect to another secure address.
func NewClient() *http.Client {
	return &http.Client{
		Timeout: 8 * time.Second,
		CheckRedirect: func(request *http.Request, via []*http.Request) error {
			if request.URL.Scheme != "https" || len(via) > 4 {
				return errors.New("news: refused to follow a redirect")
			}
			return nil
		},
	}
}

// Read returns the newest headlines first, and the names of sources that have
// none to show because they could not be reached.
func (r *Reader) Read(ctx context.Context, ids []string) ([]Headline, []string) {
	found := make([][]Headline, len(ids))
	failed := make([]string, len(ids))
	var wait sync.WaitGroup
	for i, id := range ids {
		source := Find(id)
		if source == nil {
			continue
		}
		wait.Add(1)
		go func() {
			defer wait.Done()
			var ok bool
			if found[i], ok = r.source(ctx, source); !ok {
				failed[i] = source.Name
			}
		}()
	}
	wait.Wait()

	headlines := []Headline{}
	seen := map[string]bool{}
	for _, headline := range slices.Concat(found...) {
		// BBC Africa and BBC World carry the same story.
		if !seen[headline.URL] {
			seen[headline.URL] = true
			headlines = append(headlines, headline)
		}
	}
	slices.SortStableFunc(headlines, func(a, b Headline) int {
		return cmp.Compare(unix(b.PublishedAt), unix(a.PublishedAt))
	})
	return headlines, slices.DeleteFunc(failed, func(name string) bool { return name == "" })
}

func unix(at *time.Time) int64 {
	if at == nil {
		return 0
	}
	return at.Unix()
}

func (r *Reader) source(ctx context.Context, source *Source) ([]Headline, bool) {
	kept := r.kept[source.ID]
	// Held while fetching, so that ten people opening the page ask once.
	kept.mutex.Lock()
	defer kept.mutex.Unlock()
	now := r.now()
	if now.Sub(kept.fetched) >= fresh && now.Sub(kept.tried) >= retry {
		kept.tried = now
		// It is for everyone who is waiting, not only for whoever asked first
		// and may have closed the page.
		headlines, err := r.fetch(context.WithoutCancel(ctx), source, now)
		if err != nil {
			log.Printf("news: %s: %v", source.ID, err)
		} else {
			kept.headlines, kept.fetched = headlines, now
		}
	}
	if kept.fetched.IsZero() || now.Sub(kept.fetched) >= stale {
		return nil, false
	}
	return kept.headlines, true
}

func (r *Reader) fetch(ctx context.Context, source *Source, now time.Time) ([]Headline, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, source.feed, nil)
	if err != nil {
		return nil, err
	}
	// Some sites turn away anything that does not say what it is.
	request.Header.Set("User-Agent", "Mozilla/5.0 (compatible; feed reader)")
	request.Header.Set("Accept", "application/rss+xml, application/atom+xml, application/xml, text/xml")
	response, err := r.client.Do(request)
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("answered %d", response.StatusCode)
	}
	return parse(io.LimitReader(response.Body, maxFeed), source.ID, now)
}

// entry is an item of RSS or an entry of Atom.
type entry struct {
	Title string `xml:"title"`
	Links []struct {
		Href string `xml:"href,attr"`
		Rel  string `xml:"rel,attr"`
		Text string `xml:",chardata"`
	} `xml:"link"`
	PubDate   string `xml:"pubDate"`
	Published string `xml:"published"`
	Updated   string `xml:"updated"`
	Date      string `xml:"date"`
}

func parse(body io.Reader, source string, now time.Time) ([]Headline, error) {
	decoder := xml.NewDecoder(body)
	// Feeds written by hand or by plugins are rarely perfect XML.
	decoder.Strict = false
	decoder.Entity = xml.HTMLEntity

	var headlines []Headline
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			// Cut short or broken near its end, what came before is still good.
			if len(headlines) > 0 {
				break
			}
			return nil, err
		}
		start, ok := token.(xml.StartElement)
		if !ok || (start.Name.Local != "item" && start.Name.Local != "entry") {
			continue
		}
		var item entry
		if err := decoder.DecodeElement(&item, &start); err != nil {
			if len(headlines) > 0 {
				break
			}
			return nil, err
		}
		if headline, ok := item.headline(source, now); ok {
			headlines = append(headlines, headline)
		}
	}
	if len(headlines) == 0 {
		return nil, errors.New("no headlines in it")
	}
	slices.SortStableFunc(headlines, func(a, b Headline) int {
		return cmp.Compare(unix(b.PublishedAt), unix(a.PublishedAt))
	})
	return slices.Clone(headlines[:min(len(headlines), perSource)]), nil
}

func (e entry) headline(source string, now time.Time) (Headline, bool) {
	title, link := plain(e.Title), ""
	for _, candidate := range e.Links {
		if address := Link(cmp.Or(candidate.Href, candidate.Text)); address != "" && (candidate.Rel == "" || candidate.Rel == "alternate") {
			link = address
			break
		}
	}
	if title == "" || link == "" {
		return Headline{}, false
	}
	headline := Headline{Source: source, Title: title, URL: link}
	if at, ok := when(cmp.Or(e.PubDate, e.Published, e.Date, e.Updated)); ok {
		// A clock that runs fast must not keep a story at the top.
		if at.After(now) {
			at = now
		}
		headline.PublishedAt = &at
	}
	return headline, true
}

var tags = regexp.MustCompile(`<[^>]*>`)

// plain is a title as words: some feeds put HTML in theirs, escaped once more.
func plain(text string) string {
	text = html.UnescapeString(tags.ReplaceAllString(html.UnescapeString(text), ""))
	text = strings.Join(strings.Fields(strings.ToValidUTF8(strings.ReplaceAll(text, "\x00", ""), "")), " ")
	if utf8.RuneCountInString(text) > longestName {
		text = string([]rune(text)[:longestName-1]) + "…"
	}
	return text
}

// Link returns an address that is safe to put on a page, or nothing. A
// "javascript:" one would run as if it were part of the app.
func Link(text string) string {
	address, err := url.Parse(strings.TrimSpace(text))
	if err != nil || (address.Scheme != "https" && address.Scheme != "http") || address.Host == "" || address.User != nil {
		return ""
	}
	return address.String()
}

func when(text string) (time.Time, bool) {
	text = strings.TrimSpace(text)
	for _, layout := range []string{time.RFC1123Z, time.RFC1123, time.RFC3339, "Mon, 2 Jan 2006 15:04:05 -0700", "Mon, 2 Jan 2006 15:04:05 MST", "2 Jan 2006 15:04:05 -0700"} {
		if at, err := time.Parse(layout, text); err == nil {
			return at.UTC(), true
		}
	}
	return time.Time{}, false
}
