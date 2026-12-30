package httpapi

import (
	"encoding/json"
	"net/http"
	"testing"
)

func (l *ledger) readings() (answer dailyReadings) {
	l.t.Helper()
	response := l.send("GET", "/v1/readings", "", nil)
	if response.Code != http.StatusOK {
		l.t.Fatal(response.Code, response.Body)
	}
	if err := json.Unmarshal(response.Body.Bytes(), &answer); err != nil {
		l.t.Fatal(err)
	}
	return answer
}

func (l *ledger) prefer(extra fields) {
	l.t.Helper()
	body := fields{"defaultCurrency": "ZMW"}
	for name, value := range extra {
		body[name] = value
	}
	if response := l.send("PATCH", "/v1/user/preferences", "", body); response.Code != http.StatusOK {
		l.t.Fatal(response.Code, response.Body)
	}
}

func TestReadingsAreOnlyForSomeoneWhoAskedForThem(t *testing.T) {
	l := newLedger(t)
	l.on("2027-01-14")
	if answer := l.readings(); answer.On || answer.Day != nil {
		t.Fatalf("nobody asked, and got %+v", answer)
	}

	l.prefer(fields{"dailyReadings": true})
	answer := l.readings()
	if !answer.On || answer.Date != "2027-01-14" || answer.Day == nil || answer.Day.Date != "2027-01-14" {
		t.Fatalf("asked for, and got %+v", answer)
	}

	// A copy of the app from before this setting saves the rest without it.
	l.prefer(nil)
	if !l.readings().On {
		t.Error("an older app switched them off")
	}
	l.prefer(fields{"dailyReadings": false})
	if l.readings().On {
		t.Error("they cannot be switched off")
	}
}

func TestReadingsThatHaveRunOutAreNotAnError(t *testing.T) {
	l := newLedger(t)
	l.on("2031-01-14")
	l.prefer(fields{"dailyReadings": true})
	if answer := l.readings(); !answer.On || answer.Day != nil {
		t.Fatalf("past the last file, got %+v", answer)
	}
}
