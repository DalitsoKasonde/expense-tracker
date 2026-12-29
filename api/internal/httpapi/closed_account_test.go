package httpapi

import (
	"context"
	"net/http"
	"strings"
	"testing"
	"time"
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
	ctx := context.Background()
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

	// Sent twice at once, as a double tap does.
	statuses := make(chan int, 2)
	for range 2 {
		go func() { statuses <- shareOut(wallet, "ZMW") }()
	}
	if first, second := <-statuses, <-statuses; first+second != http.StatusCreated+http.StatusBadRequest {
		t.Errorf("answers = %d and %d, want one recorded and one refused", first, second)
	}
	l.wantBalance(wallet, 5_100)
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
