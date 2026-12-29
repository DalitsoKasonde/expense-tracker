package httpapi

import (
	"context"
	"net/http"
	"sync"
	"testing"
	"time"
)

func (l *ledger) expense(account string, amount int64) map[string]any {
	return map[string]any{"transactionDate": "2026-12-01", "entryKind": "expense_living", "amount": amount, "currency": "ZMW", "accountId": account}
}

// The entry's first look at the account comes before the change is committed, so
// only the second one, made while saving, can catch it.
func TestAnEntryIsRefusedWhenItsAccountChangesFirst(t *testing.T) {
	for name, change := range map[string]string{
		"closed":           `update accounts set archived_at = now() where id = $1`,
		"another currency": `update accounts set currency = 'USD' where id = $1`,
	} {
		for _, kind := range []string{"new", "edited", "transfer"} {
			t.Run(name+" "+kind, func(t *testing.T) {
				l := newLedger(t)
				ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
				defer cancel()
				from, contested := l.account("Airtel", "cash", 5_000), l.account("Contested", "cash", 0)
				method, path, body, before := "POST", "/v1/transactions", l.expense(contested, 100), 0
				switch kind {
				case "edited":
					path += "/" + l.id(l.send("POST", path, "", l.expense(from, 100)), http.StatusCreated)
					method, before = "PATCH", 1
				case "transfer":
					body = l.expense(from, 100)
					body["entryKind"], body["destinationAccountId"] = "saving_transfer", contested
				}

				gate, err := l.db.Begin(ctx)
				if err != nil {
					t.Fatal(err)
				}
				defer gate.Rollback(context.Background())
				if _, err := gate.Exec(ctx, change, contested); err != nil {
					t.Fatal(err)
				}
				status := make(chan int, 1)
				go func() { status <- l.send(method, path, "", body).Code }()
				l.waitForBlocked(ctx, gate, 1, nil)
				if err := gate.Commit(ctx); err != nil {
					t.Fatal(err)
				}
				if got := <-status; got != http.StatusBadRequest {
					t.Errorf("status = %d, want the entry refused", got)
				}
				if got := l.liveEntries(); got != before {
					t.Errorf("entries = %d, want %d", got, before)
				}
			})
		}
	}
}

func TestAnEntryCannotBeMovedOutOfAClosedAccount(t *testing.T) {
	l := newLedger(t)
	old, current := l.account("Old wallet", "cash", 100), l.account("Airtel", "cash", 5_000)
	entry := l.id(l.send("POST", "/v1/transactions", "", l.expense(old, 100)), http.StatusCreated)
	if response := l.send("DELETE", "/v1/accounts/"+old, "", nil); response.Code != http.StatusNoContent {
		t.Fatalf("close: %d %s", response.Code, response.Body)
	}
	if response := l.send("PATCH", "/v1/transactions/"+entry, "", l.expense(current, 100)); response.Code != http.StatusBadRequest {
		t.Errorf("status = %d: %s", response.Code, response.Body)
	}
	l.wantBalance(current, 5_000)
}

func TestAnEntryCannotNameSomeoneElsesDestination(t *testing.T) {
	l, stranger := newLedger(t), newLedger(t)
	entry := l.expense(l.account("Airtel", "cash", 5_000), 100)
	entry["destinationAccountId"] = stranger.account("Private", "cash", 0)
	if response := l.send("POST", "/v1/transactions", "", entry); response.Code != http.StatusBadRequest {
		t.Errorf("status = %d: %s", response.Code, response.Body)
	}
}

// Deleted entries are kept, and still refer to the account they were in.
func TestAnAccountWhoseEntriesWereDeletedCanBeRemoved(t *testing.T) {
	l := newLedger(t)
	account := l.account("Mistake", "cash", 0)
	entry := l.id(l.send("POST", "/v1/transactions", "", l.expense(account, 100)), http.StatusCreated)
	if response := l.send("DELETE", "/v1/transactions/"+entry, "", nil); response.Code >= 300 {
		t.Fatalf("delete entry: %d %s", response.Code, response.Body)
	}
	if response := l.send("DELETE", "/v1/accounts/"+account, "", nil); response.Code != http.StatusNoContent {
		t.Fatalf("remove account: %d %s", response.Code, response.Body)
	}
	// Its name is free again, which is how a closed account behaves.
	l.account("Mistake", "cash", 0)
}

// Lots bought in one go share a date and a time, so nothing else decides which
// is locked first.
func TestSalesOfLotsBoughtTogetherDoNotBlockEachOther(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	account, asset := l.account("Airtel", "cash", 0), l.emptyAsset(ctx, "Zanaco", "ZMW")
	if _, err := l.db.Exec(ctx, `
		insert into asset_lots (user_id, asset_id, quantity, remaining_quantity, unit_cost, unit_price, total_cost, acquired_at, acquisition_date)
		select $1, $2, 100, 100, 10, 10, 1000, '2026-01-01', '2026-01-01' from generate_series(1, 40)
	`, l.userID, asset); err != nil {
		t.Fatal(err)
	}
	var wait sync.WaitGroup
	for range 40 {
		wait.Add(1)
		go func() {
			defer wait.Done()
			response := l.send("POST", "/v1/assets/"+asset+"/sell", "", map[string]any{
				"cashAccountId": account, "quantity": 5, "unitPriceMinor": 20, "currency": "ZMW", "executionDate": "2026-12-02",
			})
			if response.Code != http.StatusCreated {
				t.Errorf("status = %d: %s", response.Code, response.Body)
			}
		}()
	}
	wait.Wait()
	l.wantBalance(account, 4_000)
}
