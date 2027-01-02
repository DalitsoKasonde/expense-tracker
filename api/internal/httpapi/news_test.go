package httpapi

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/config"
	"github.com/dalitsokasonde/expense-tracker/api/internal/news"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

type newsSites func(*http.Request) (*http.Response, error)

func (n newsSites) RoundTrip(r *http.Request) (*http.Response, error) { return n(r) }

func TestNewsIsOnlyFromTheSourcesAPersonChose(t *testing.T) {
	l, other := newLedger(t), newLedger(t)
	var asked []string
	server := NewServer(config.Config{JWTSecret: "test-only", MaxBodyBytes: 1 << 20}, l.db)
	server.news = news.NewReader(&http.Client{Transport: newsSites(func(r *http.Request) (*http.Response, error) {
		asked = append(asked, r.URL.Host)
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`<rss><channel><item><title>Maize</title><link>https://paper.test/1</link></item></channel></rss>`))}, nil
	})}, time.Now)
	l.handler, other.handler = server.Handler(), server.Handler()

	page := answer[newsPage](l, l.send("GET", "/v1/news", "", nil), 200)
	if len(page.Chosen) != 0 || len(page.Headlines) != 0 || len(asked) != 0 || len(page.Sources) != len(news.Sources) {
		t.Errorf("before choosing: %+v, asked %v", page, asked)
	}
	page = answer[newsPage](l, l.send("POST", "/v1/news/sources", "", fields{"sources": []string{"lusaka-times"}}), 200)
	if len(page.Headlines) != 1 || page.Headlines[0].Source != "lusaka-times" || len(asked) != 1 {
		t.Errorf("%+v, asked %v", page, asked)
	}
	if page = answer[newsPage](other, other.send("GET", "/v1/news", "", nil), 200); len(page.Chosen) != 0 {
		t.Errorf("one person's choice shows for another: %+v", page)
	}
	// An address is not a source, whatever it says.
	if response := l.send("POST", "/v1/news/sources", "", fields{"sources": []string{"http://127.0.0.1/"}}); response.Code != 400 {
		t.Errorf("an address as a source = %d", response.Code)
	}
	if page = answer[newsPage](l, l.send("POST", "/v1/news/sources", "", fields{"sources": []string{}}), 200); len(page.Chosen) != 0 {
		t.Errorf("after choosing none: %+v", page)
	}
}

func (l *ledger) readingList() string {
	l.t.Helper()
	var titles []string
	for _, item := range answer[struct{ Items []store.ReadingItem }](l, l.send("GET", "/v1/reading", "", nil), 200).Items {
		titles = append(titles, item.Title)
	}
	return strings.Join(titles, ", ")
}

func TestTheReadingListHasWhatIsBeingReadFirst(t *testing.T) {
	l := newLedger(t)
	article := l.plan("reading", fields{"title": "Copper", "url": "https://paper.test/1"})
	if again := l.plan("reading", fields{"title": "Copper again", "url": "https://paper.test/1"}); again != article {
		t.Error("the same link was saved twice")
	}
	book := l.plan("reading", fields{"title": "A book"})
	l.plan("reading", fields{"title": "Another book"})
	l.plan("reading", fields{"title": "Read before", "status": "done"})

	change := func(id string, body fields) store.ReadingItem {
		return answer[store.ReadingItem](l, l.send("PATCH", "/v1/reading/"+id, "", body), 200)
	}
	change(book, fields{"status": "reading"})
	if got := l.readingList(); got != "A book, Another book, Copper, Read before" {
		t.Errorf("list = %q", got)
	}
	finished := change(article, fields{"status": "done", "note": "Prices follow China"})
	if finished.FinishedAt == nil {
		t.Error("finished without a date")
	}
	if noted := change(article, fields{"note": "More"}); noted.FinishedAt == nil || !noted.FinishedAt.Equal(*finished.FinishedAt) {
		t.Errorf("writing a note moved the day it was finished: %v", noted.FinishedAt)
	}
	if again := change(article, fields{"status": "to_read"}); again.FinishedAt != nil || again.Note != "More" {
		t.Errorf("%+v", again)
	}
	if response := l.send("PATCH", "/v1/reading/"+book, "", fields{"url": "https://paper.test/1"}); response.Code != 400 || !strings.Contains(response.Body.String(), "already in your list") {
		t.Errorf("a link twice = %d %s", response.Code, response.Body)
	}
	for _, body := range []fields{{}, {"title": " "}, {"title": "x", "url": "javascript:alert(1)"}, {"title": "x", "status": "lost"}, {"title": strings.Repeat("x", 301)}} {
		if response := l.send("POST", "/v1/reading", "", body); response.Code != 400 {
			t.Errorf("%v = %d", body, response.Code)
		}
	}
	if response := l.send("DELETE", "/v1/reading/"+book, "", nil); response.Code != 204 {
		t.Errorf("delete = %d", response.Code)
	}
	if got := l.readingList(); got != "Another book, Copper, Read before" && got != "Copper, Another book, Read before" {
		t.Errorf("list = %q", got)
	}
}

func TestAReadingListBelongsToOnePersonAndHasAnEnd(t *testing.T) {
	l, other := newLedger(t), newLedger(t)
	id := l.plan("reading", fields{"title": "Mine", "url": "https://paper.test/1"})
	if other.plan("reading", fields{"title": "Theirs", "url": "https://paper.test/1"}) == id {
		t.Error("one person was given another's")
	}
	for _, request := range []struct{ method, path string }{{"PATCH", "/v1/reading/" + id}, {"DELETE", "/v1/reading/" + id}, {"PATCH", "/v1/reading/x"}} {
		if response := other.send(request.method, request.path, "", fields{"title": "Taken"}); response.Code != 404 {
			t.Errorf("%s by another person = %d", request.method, response.Code)
		}
	}
	if _, err := l.db.Exec(t.Context(), `insert into reading_items (user_id, title) select $1, 'n' || n from generate_series(1, 499) n`, l.userID); err != nil {
		t.Fatal(err)
	}
	if response := l.send("POST", "/v1/reading", "", fields{"title": "One too many"}); response.Code != 400 || !strings.Contains(response.Body.String(), fmt.Sprint(500)) {
		t.Errorf("over the limit = %d %s", response.Code, response.Body)
	}
}
