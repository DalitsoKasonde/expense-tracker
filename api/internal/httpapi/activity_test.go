package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"testing"
)

func (l *ledger) activity(query url.Values) (notes []string, total int) {
	l.t.Helper()
	response := l.send("GET", "/v1/activity?"+query.Encode(), "", nil)
	if response.Code != http.StatusOK {
		l.t.Fatalf("status = %d: %s", response.Code, response.Body)
	}
	var page struct {
		Items []struct {
			Note *string `json:"note"`
		} `json:"items"`
		Total int `json:"total"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &page); err != nil {
		l.t.Fatal(err)
	}
	if page.Items == nil {
		l.t.Fatalf("items must be a list even when empty: %s", response.Body)
	}
	for _, item := range page.Items {
		if item.Note == nil {
			notes = append(notes, "")
			continue
		}
		notes = append(notes, *item.Note)
	}
	return notes, page.Total
}

func TestAnOldEntryIsFoundBehindHundredsOfNewerOnes(t *testing.T) {
	l := newLedger(t)
	wallet := l.account("Wallet", "bank", 0)
	old := spending(wallet, 4500, 0)
	old["transactionDate"], old["note"] = "2024-02-03", "Plumber deposit"
	l.id(l.send("POST", "/v1/transactions", "", old), http.StatusCreated)
	// One statement gives every row the same created_at, as an import does.
	if _, err := l.db.Exec(context.Background(), `
		insert into transactions (user_id, transaction_date, entry_kind, amount, currency, account_id, note, source)
		select $1, date '2026-01-01', 'expense_living', 100, 'ZMW', $2, 'Bread ' || n, 'manual' from generate_series(1, 250) n
	`, l.userID, wallet); err != nil {
		t.Fatal(err)
	}

	if notes, total := l.activity(url.Values{"q": {"plumber"}}); total != 1 || !slices.Equal(notes, []string{"Plumber deposit"}) {
		t.Errorf("search found %v of %d", notes, total)
	}
	first, total := l.activity(url.Values{})
	if len(first) != 100 || total != 251 {
		t.Errorf("first page has %d of %d, want 100 of 251", len(first), total)
	}
	more, _ := l.activity(url.Values{"limit": {"200"}})
	if len(more) != 200 || !slices.Equal(more[:100], first) {
		t.Error("showing more changed the entries already on screen")
	}
	all, _ := l.activity(url.Values{"limit": {"300"}})
	if len(all) != 251 || all[250] != "Plumber deposit" {
		t.Errorf("the whole history has %d entries", len(all))
	}
}

func TestActivityFilters(t *testing.T) {
	l := newLedger(t)
	wallet, savings := l.account("Wallet", "bank", 0), l.account("Savings", "bank", 0)
	category := l.id(l.send("POST", "/v1/categories", "", map[string]any{"name": "Groceries", "categoryGroup": "expense"}), http.StatusCreated)
	add := func(note, date, kind string, extra map[string]any) string {
		entry := map[string]any{"transactionDate": date, "entryKind": kind, "amount": 100, "currency": "ZMW", "accountId": wallet, "note": note}
		for key, value := range extra {
			entry[key] = value
		}
		return l.id(l.send("POST", "/v1/transactions", "", entry), http.StatusCreated)
	}
	add("100% juice", "2026-03-01", "expense_living", map[string]any{"categoryId": category})
	add("Salary", "2026-03-02", "income_earned", nil)
	add("Rainy day", "2026-03-03", "saving_transfer", map[string]any{"destinationAccountId": savings})
	add("Interest", "2026-03-04", "income_earned", map[string]any{"accountId": savings})
	l.send("DELETE", "/v1/transactions/"+add("Mistake", "2026-03-02", "expense_living", nil), "", nil)

	for name, test := range map[string]struct {
		query url.Values
		want  []string
	}{
		"everything, newest first":     {url.Values{}, []string{"Interest", "Rainy day", "Salary", "100% juice"}},
		"note, any case":               {url.Values{"q": {"SALARY"}}, []string{"Salary"}},
		"kind, words in any order":     {url.Values{"q": {"living expense"}}, []string{"100% juice"}},
		"category name":                {url.Values{"q": {"groceries"}}, []string{"100% juice"}},
		"percent is not a wildcard":    {url.Values{"q": {"%"}}, []string{"100% juice"}},
		"every word has to match":      {url.Values{"q": {"salary juice"}}, nil},
		"money in":                     {url.Values{"direction": {"inflow"}}, []string{"Interest", "Salary"}},
		"money out":                    {url.Values{"direction": {"outflow"}}, []string{"Rainy day", "100% juice"}},
		"both dates are included":      {url.Values{"from": {"2026-03-02"}, "to": {"2026-03-03"}}, []string{"Rainy day", "Salary"}},
		"account":                      {url.Values{"accountId": {savings}}, []string{"Interest"}},
		"category":                     {url.Values{"categoryId": {category}}, []string{"100% juice"}},
		"filters combine":              {url.Values{"accountId": {wallet}, "direction": {"inflow"}}, []string{"Salary"}},
		"an account that is not there": {url.Values{"accountId": {"gone"}}, nil},
	} {
		if notes, total := l.activity(test.query); !slices.Equal(notes, test.want) || total != len(test.want) {
			t.Errorf("%s: %v (total %d), want %v", name, notes, total, test.want)
		}
	}

	for _, query := range []string{"direction=sideways", "from=yesterday", "to=2026-02-30", "limit=0", "limit=-5", "limit=many", "q=%00"} {
		if response := l.send("GET", "/v1/activity?"+query, "", nil); response.Code != http.StatusBadRequest {
			t.Errorf("%s: status = %d, want 400", query, response.Code)
		}
	}
}

func TestActivityShowsOnlyYourOwnEntries(t *testing.T) {
	mine, theirs := newLedger(t), newLedger(t)
	wallet := theirs.account("Wallet", "bank", 0)
	theirs.id(theirs.send("POST", "/v1/transactions", "", spending(wallet, 100, 0)), http.StatusCreated)

	for _, query := range []url.Values{{}, {"q": {"shoprite"}}, {"accountId": {wallet}}} {
		if notes, total := mine.activity(query); len(notes) != 0 || total != 0 {
			t.Errorf("%s: saw %v of someone else's entries (total %d)", fmt.Sprint(query), notes, total)
		}
	}
}
