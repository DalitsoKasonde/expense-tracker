package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

// Each records money in an account, then asks for a change that would alter it.
func (l *ledger) changesToRecordedMoney(ctx context.Context) map[string]func(account string) (method, path string, body map[string]any) {
	return map[string]func(string) (string, string, map[string]any){
		"deleting an investment": func(account string) (string, string, map[string]any) {
			asset := l.emptyAsset(ctx, "Zanaco", "ZMW")
			l.id(l.send("POST", "/v1/transactions", "", map[string]any{
				"transactionDate": "2026-12-01", "entryKind": "investment_buy", "amount": 1_000, "currency": "ZMW",
				"accountId": account, "assetId": asset, "quantity": 10, "unitPrice": 100,
			}), http.StatusCreated)
			return "DELETE", "/v1/assets/" + asset, nil
		},
		"changing a loan's amount": func(account string) (string, string, map[string]any) {
			loan := l.loan("Lender", "ZMW", account, 5_000)
			return "PATCH", "/v1/loans/" + loan, map[string]any{"creditorName": "Lender", "principalAmountMinor": 6_000}
		},
	}
}

func (l *ledger) closed(ctx context.Context, account string) {
	l.t.Helper()
	if _, err := l.db.Exec(ctx, `update accounts set archived_at = now() where id = $1`, account); err != nil {
		l.t.Fatal(err)
	}
}

func (l *ledger) recorded(ctx context.Context, account string) (sum int64) {
	l.t.Helper()
	if err := l.db.QueryRow(ctx, `select coalesce(sum(amount), 0)::bigint from transactions where account_id = $1 and deleted_at is null`, account).Scan(&sum); err != nil {
		l.t.Fatal(err)
	}
	return sum
}

func TestAClosedAccountsPastIsNotRewritten(t *testing.T) {
	ctx := context.Background()
	for name := range (&ledger{}).changesToRecordedMoney(ctx) {
		t.Run(name, func(t *testing.T) {
			l := newLedger(t)
			account := l.account("Old wallet", "cash", 0)
			method, path, body := l.changesToRecordedMoney(ctx)[name](account)
			before := l.recorded(ctx, account)
			l.closed(ctx, account)
			if response := l.send(method, path, "", body); response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "Old wallet") {
				t.Errorf("status = %d: %s", response.Code, response.Body)
			}
			if after := l.recorded(ctx, account); after != before {
				t.Errorf("entries came to %d and now %d", before, after)
			}
			if body != nil {
				// What does not touch the money can still be corrected.
				body["creditorName"], body["principalAmountMinor"] = "Better name", 5_000
				if response := l.send(method, path, "", body); response.Code != http.StatusOK {
					t.Errorf("rename: %d %s", response.Code, response.Body)
				}
			}
		})
		t.Run(name+", closed meanwhile", func(t *testing.T) {
			l := newLedger(t)
			ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
			defer cancel()
			account := l.account("Old wallet", "cash", 0)
			method, path, body := l.changesToRecordedMoney(ctx)[name](account)
			gate, err := l.db.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer gate.Rollback(context.Background())
			if _, err := gate.Exec(ctx, `update accounts set archived_at = now() where id = $1`, account); err != nil {
				t.Fatal(err)
			}
			status := make(chan int, 1)
			go func() { status <- l.send(method, path, "", body).Code }()
			l.waitForBlocked(ctx, gate, 1, nil)
			if err := gate.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			if got := <-status; got != http.StatusBadRequest {
				t.Errorf("status = %d, want it refused", got)
			}
		})
		t.Run(name+", still open", func(t *testing.T) {
			l := newLedger(t)
			method, path, body := l.changesToRecordedMoney(ctx)[name](l.account("Airtel", "cash", 0))
			if response := l.send(method, path, "", body); response.Code >= 300 {
				t.Errorf("status = %d: %s", response.Code, response.Body)
			}
		})
	}
}

func TestAShareOutGoesToAnOpenAccountInItsCurrencyOnce(t *testing.T) {
	l := newLedger(t)
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	wallet, old, dollars := l.account("Airtel", "cash", 5_000), l.account("Old wallet", "cash", 0), l.currencyAccount("Dollars", "USD", 0)
	group := l.id(l.send("POST", "/v1/savings-groups", "", map[string]any{
		"name": "Chilimba", "currency": "ZMW", "isShareoutGroup": true, "cycleStart": "2026-01-01", "cycleLengthMonths": 12,
	}), http.StatusCreated)
	var saved string
	if err := l.db.QueryRow(ctx, `select account_id from savings_groups where id = $1`, group).Scan(&saved); err != nil {
		t.Fatal(err)
	}
	l.id(l.send("POST", "/v1/transactions", "", map[string]any{
		"transactionDate": "2026-02-01", "entryKind": "saving_transfer", "amount": 500, "currency": "ZMW", "accountId": wallet, "destinationAccountId": saved,
	}), http.StatusCreated)
	l.closed(ctx, old)
	shareOut := func(account, currency string) int {
		return l.send("POST", "/v1/savings-groups/"+group+"/shareout", "", map[string]any{
			"cashAccountId": account, "payoutMinor": 600, "cycleEnd": "2026-11-30", "currency": currency,
		}).Code
	}
	for name, status := range map[string]int{
		"closed account": shareOut(old, "ZMW"), "other currency": shareOut(dollars, "ZMW"), "wrong currency": shareOut(dollars, "USD"), "no account": shareOut("", "ZMW"),
	} {
		if status != http.StatusBadRequest {
			t.Errorf("%s: %d", name, status)
		}
	}

	// Sent twice at once, as a double tap does, by a version of the app that names
	// no key. The wallet is held until both have read the group.
	gate, err := l.db.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer gate.Rollback(context.Background())
	if _, err := gate.Exec(ctx, `select 1 from accounts where id = $1 for update`, wallet); err != nil {
		t.Fatal(err)
	}
	statuses := make(chan int, 2)
	for range 2 {
		go func() { statuses <- shareOut(wallet, "ZMW") }()
	}
	l.waitForBlocked(ctx, gate, 2, nil)
	if err := gate.Rollback(ctx); err != nil {
		t.Fatal(err)
	}
	if first, second := <-statuses, <-statuses; first+second != http.StatusCreated+http.StatusBadRequest {
		t.Errorf("answers = %d and %d, want one recorded and one refused", first, second)
	}
	l.wantBalance(wallet, 5_100)
}

// A reply lost on a weak connection leaves the form open, and pressing the button
// again sends the same share-out after the cycle has already rolled forward.
func TestAShareOutSentAgainIsRecordedOnce(t *testing.T) {
	l := newLedger(t)
	wallet := l.account("Airtel", "cash", 5_000)
	group := l.id(l.send("POST", "/v1/savings-groups", "", map[string]any{
		"name": "Chilimba", "currency": "ZMW", "isShareoutGroup": true, "cycleStart": "2026-01-01", "cycleLengthMonths": 12,
	}), http.StatusCreated)
	send := func(key string, payout int, end string) *httptest.ResponseRecorder {
		return l.send("POST", "/v1/savings-groups/"+group+"/shareout", key, map[string]any{
			"cashAccountId": wallet, "payoutMinor": payout, "cycleEnd": end, "currency": "ZMW",
		})
	}
	event := func(response *httptest.ResponseRecorder) string {
		t.Helper()
		var result store.SavingsGroupCloseResult
		if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil || response.Code != http.StatusCreated || result.Group.ID != group || len(result.Transactions) != 1 {
			t.Fatalf("%d %s (%v)", response.Code, response.Body, err)
		}
		return result.OriginEventID
	}
	first := event(send("one", 600, "2026-11-30"))
	if again := event(send("one", 600, "2026-11-30")); again != first {
		t.Errorf("sent again it became another share-out, %s and %s", first, again)
	}
	if response := send("one", 700, "2026-11-30"); response.Code != http.StatusConflict {
		t.Errorf("changed and sent again: %d %s", response.Code, response.Body)
	}
	l.wantBalance(wallet, 5_600)

	// The cycle does not move when it ends the day before it starts, so only the
	// key tells these apart from a second share-out.
	answers := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { answers <- send("two", 40, "2026-11-30") }()
	}
	if a, b := event(<-answers), event(<-answers); a != b || a == first {
		t.Errorf("recorded as %s and %s", a, b)
	}
	l.wantBalance(wallet, 5_640)

	// More at once than there are database connections: each must give its own
	// back, or they all wait for one another and the whole app stops with them.
	many := int(l.db.Config().MaxConns) * 3
	crowd := make(chan *httptest.ResponseRecorder, many)
	for range many {
		go func() { crowd <- send("crowd", 5, "2026-11-30") }()
	}
	recorded := map[string]bool{}
	for range many {
		select {
		case response := <-crowd:
			recorded[event(response)] = true
		case <-time.After(10 * time.Second):
			t.Fatal("identical share-outs are waiting for one another")
		}
	}
	if len(recorded) != 1 {
		t.Errorf("recorded %d times", len(recorded))
	}
	l.wantBalance(wallet, 5_645)

	// One that was refused can be corrected and sent with the same key.
	if response := send("three", -1, "2026-11-30"); response.Code != http.StatusBadRequest {
		t.Errorf("negative payout: %d", response.Code)
	}
	event(send("three", 60, "2026-11-30"))
	l.wantBalance(wallet, 5_705)
}

func TestBorrowingIsRefusedWhenTheLoansOwnAccountIsClosed(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	wallet := l.account("Airtel", "cash", 0)
	loan := l.loan("Lender", "ZMW", wallet, 100)
	var owed string
	if err := l.db.QueryRow(ctx, `select liability_account_id from loans where id = $1`, loan).Scan(&owed); err != nil {
		t.Fatal(err)
	}
	l.closed(ctx, owed)
	if response := l.send("POST", "/v1/loans/borrowed", "", map[string]any{
		"loanId": loan, "cashAccountId": wallet, "amountMinor": 70, "currency": "ZMW", "transactionDate": "2026-02-01",
	}); response.Code != http.StatusBadRequest {
		t.Errorf("status = %d: %s", response.Code, response.Body)
	}
	l.wantBalance(wallet, 100)
}
