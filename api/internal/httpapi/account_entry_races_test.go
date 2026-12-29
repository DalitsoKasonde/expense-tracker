package httpapi

import (
	"context"
	"net/http"
	"strings"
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

func TestATransferCannotReachSomeoneElsesAccount(t *testing.T) {
	l, stranger := newLedger(t), newLedger(t)
	entry := l.expense(l.account("Airtel", "cash", 5_000), 100)
	entry["entryKind"], entry["destinationAccountId"] = "saving_transfer", stranger.account("Private", "cash", 0)
	if response := l.send("POST", "/v1/transactions", "", entry); response.Code != http.StatusBadRequest {
		t.Errorf("status = %d: %s", response.Code, response.Body)
	}
}

// The form used to send its hidden, pre-filled destination with every entry, and
// entries queued offline still carry it. It means nothing for an expense.
func TestALeftoverDestinationDoesNotGetInTheWay(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	dollars, wallet, other := l.currencyAccount("Dollars", "USD", 5_000), l.account("Airtel", "cash", 5_000), l.account("MTN", "cash", 0)
	entry := l.expense(dollars, 500)
	entry["currency"], entry["destinationAccountId"] = "USD", other
	id := l.id(l.send("POST", "/v1/transactions", "", entry), http.StatusCreated)
	var stored bool
	if err := l.db.QueryRow(ctx, `select destination_account_id is not null from transactions where id = $1`, id).Scan(&stored); err != nil {
		t.Fatal(err)
	}
	if stored {
		t.Error("an expense was saved with a destination")
	}

	// Entries saved before this still have one, and must stay editable.
	var old []string
	for range 2 {
		id := l.id(l.send("POST", "/v1/transactions", "", l.expense(wallet, 100)), http.StatusCreated)
		if _, err := l.db.Exec(ctx, `update transactions set destination_account_id = $2 where id = $1`, id, other); err != nil {
			t.Fatal(err)
		}
		old = append(old, id)
	}
	if response := l.send("DELETE", "/v1/accounts/"+other, "", nil); response.Code != http.StatusNoContent {
		t.Fatalf("close: %d %s", response.Code, response.Body)
	}
	if response := l.send("PATCH", "/v1/transactions/"+old[0], "", l.expense(wallet, 150)); response.Code != http.StatusOK {
		t.Errorf("edit: %d %s", response.Code, response.Body)
	}
	if response := l.send("DELETE", "/v1/transactions/"+old[1], "", nil); response.Code != http.StatusNoContent {
		t.Errorf("delete: %d %s", response.Code, response.Body)
	}
	l.wantBalance(wallet, 4_850)
}

func TestAnEntryInTheWrongCurrencyCanBeMovedToARightAccount(t *testing.T) {
	l := newLedger(t)
	dollars, wallet := l.currencyAccount("Dollars", "USD", 0), l.account("Airtel", "cash", 5_000)
	id := l.id(l.send("POST", "/v1/transactions", "", l.expense(wallet, 100)), http.StatusCreated)
	if _, err := l.db.Exec(context.Background(), `update transactions set account_id = $2 where id = $1`, id, dollars); err != nil {
		t.Fatal(err)
	}
	if response := l.send("PATCH", "/v1/transactions/"+id, "", l.expense(wallet, 100)); response.Code != http.StatusOK {
		t.Errorf("status = %d: %s", response.Code, response.Body)
	}
	l.wantBalance(wallet, 4_900)
}

// An edit checks the account it read. If the entry has moved on since, that check
// says nothing about the account it is in now.
func TestAnEntryMovedMeanwhileIsNotChanged(t *testing.T) {
	for name, moved := range map[string]string{
		"PATCH entry": `id = $1`, "DELETE entry": `id = $1`,
		"PATCH fee": `origin_event_type = 'transaction_fee' and origin_event_id = (select origin_event_id from transactions where id = $1)`, "DELETE fee": `origin_event_type = 'transaction_fee' and origin_event_id = (select origin_event_id from transactions where id = $1)`,
	} {
		t.Run(name, func(t *testing.T) {
			method, _, _ := strings.Cut(name, " ")
			l := newLedger(t)
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			first, second, third := l.account("First", "cash", 0), l.account("Second", "cash", 0), l.account("Third", "cash", 0)
			entry := l.expense(first, 100)
			entry["transactionFee"] = 10
			id := l.id(l.send("POST", "/v1/transactions", "", entry), http.StatusCreated)
			gate, err := l.db.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer gate.Rollback(context.Background())
			if _, err := gate.Exec(ctx, `select 1 from accounts where id = $1 for update`, first); err != nil {
				t.Fatal(err)
			}
			status := make(chan int, 1)
			go func() { status <- l.send(method, "/v1/transactions/"+id, "", l.expense(third, 100)).Code }()
			l.waitForBlocked(ctx, gate, 1, nil)
			if _, err := gate.Exec(ctx, `update transactions set account_id = $2 where `+moved, id, second); err != nil {
				t.Fatal(err)
			}
			if err := gate.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			if got := <-status; got != http.StatusConflict {
				t.Errorf("status = %d, want a conflict", got)
			}
			if total := l.balance(first) + l.balance(second); total != -110 {
				t.Errorf("the entry and its fee come to %d, want them left alone at -110", total)
			}
		})
	}
}

// Old entries can have a fee with no account. While it is being given one, the
// entry has to wait, or it would take the fee from an account nobody checked.
func TestAFeeBeingGivenAnAccountIsWaitedFor(t *testing.T) {
	for _, method := range []string{"PATCH", "DELETE"} {
		t.Run(method, func(t *testing.T) {
			l := newLedger(t)
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			wallet, other := l.account("Airtel", "cash", 0), l.account("Other", "cash", 0)
			entry := l.expense(wallet, 100)
			entry["transactionFee"] = 10
			id := l.id(l.send("POST", "/v1/transactions", "", entry), http.StatusCreated)
			if _, err := l.db.Exec(ctx, `
				update transactions set account_id = null, source = 'historical_backfill' where user_id = $1 and origin_event_type = 'transaction_fee'
			`, l.userID); err != nil {
				t.Fatal(err)
			}
			gate, err := l.db.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer gate.Rollback(context.Background())
			if _, err := gate.Exec(ctx, `update transactions set account_id = $2 where user_id = $1 and origin_event_type = 'transaction_fee'`, l.userID, other); err != nil {
				t.Fatal(err)
			}
			status := make(chan int, 1)
			go func() { status <- l.send(method, "/v1/transactions/"+id, "", l.expense(wallet, 100)).Code }()
			l.waitForBlocked(ctx, gate, 1, nil)
			if err := gate.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			if got := <-status; got != http.StatusConflict {
				t.Errorf("status = %d, want a conflict", got)
			}
			l.wantBalance(other, -10)
		})
	}
}

// The fee has to stay where it was found until the edit is saved, not only until
// it was looked at.
func TestAFeeStaysPutWhileItsEntryIsEdited(t *testing.T) {
	l := newLedger(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	wallet, other := l.account("Airtel", "cash", 0), l.account("Other", "cash", 0)
	category := l.id(l.send("POST", "/v1/categories", "", map[string]any{"name": "Groceries", "categoryGroup": "expense"}), http.StatusCreated)
	entry := l.expense(wallet, 100)
	entry["transactionFee"] = 10
	id := l.id(l.send("POST", "/v1/transactions", "", entry), http.StatusCreated)
	var fee string
	if err := l.db.QueryRow(ctx, `select id from transactions where user_id = $1 and origin_event_type = 'transaction_fee'`, l.userID).Scan(&fee); err != nil {
		t.Fatal(err)
	}
	// Holding its new category stops the edit after it has looked at the fee.
	gate, err := l.db.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer gate.Rollback(context.Background())
	if _, err := gate.Exec(ctx, `select 1 from categories where id = $1 for update`, category); err != nil {
		t.Fatal(err)
	}
	edit := l.expense(wallet, 100)
	edit["categoryId"] = category
	status := make(chan int, 1)
	go func() { status <- l.send("PATCH", "/v1/transactions/"+id, "", edit).Code }()
	l.waitForBlocked(ctx, gate, 1, nil)
	if _, err := l.db.Exec(ctx, `set lock_timeout = '100ms'; update transactions set account_id = '`+other+`' where id = '`+fee+`'; reset lock_timeout`); err == nil {
		t.Error("the fee was moved in the middle of the edit")
	}
	if err := gate.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := <-status; got != http.StatusOK {
		t.Errorf("status = %d", got)
	}
	l.wantBalance(wallet, -110)
}

func TestAFeeIsNotTakenOutOfAClosedAccount(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	wallet, feeWallet := l.account("Airtel", "cash", 5_000), l.account("Fees", "cash", 10)
	entry := l.expense(wallet, 100)
	entry["transactionFee"] = 10
	id := l.id(l.send("POST", "/v1/transactions", "", entry), http.StatusCreated)
	if _, err := l.db.Exec(ctx, `update transactions set account_id = $2 where user_id = $1 and origin_event_type = 'transaction_fee'`, l.userID, feeWallet); err != nil {
		t.Fatal(err)
	}
	if response := l.send("DELETE", "/v1/accounts/"+feeWallet, "", nil); response.Code != http.StatusNoContent {
		t.Fatalf("close: %d %s", response.Code, response.Body)
	}
	for _, method := range []string{"PATCH", "DELETE"} {
		if response := l.send(method, "/v1/transactions/"+id, "", l.expense(wallet, 200)); response.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", method, response.Code, response.Body)
		}
	}
	l.wantBalance(wallet, 4_900)
}

func TestMoneyDoesNotLandInAnAccountBeingClosed(t *testing.T) {
	type request struct {
		path string
		body map[string]any
	}
	for name, prepare := range map[string]func(l *ledger, ctx context.Context, account string) request{
		"sale": func(l *ledger, ctx context.Context, account string) request {
			asset := l.emptyAsset(ctx, "Zanaco", "ZMW")
			if _, err := l.db.Exec(ctx, `
				insert into asset_lots (user_id, asset_id, quantity, remaining_quantity, unit_cost, unit_price, total_cost, acquired_at, acquisition_date)
				values ($1, $2, 10, 10, 10, 10, 100, '2026-01-01', '2026-01-01')
			`, l.userID, asset); err != nil {
				l.t.Fatal(err)
			}
			return request{"/v1/assets/" + asset + "/sell", map[string]any{"cashAccountId": account, "quantity": 1, "unitPriceMinor": 20, "currency": "ZMW", "executionDate": "2026-12-02"}}
		},
		"loan": func(_ *ledger, _ context.Context, account string) request {
			return request{"/v1/loans", map[string]any{
				"creditorName": "Lender", "loanType": "personal", "interestMethod": "fixed", "currency": "ZMW",
				"openedAt": "2026-01-05", "transactionDate": "2026-01-05", "initialAmountMinor": 100, "cashAccountId": account,
			}}
		},
		"coupon": func(l *ledger, ctx context.Context, account string) request {
			bond := l.maturedBond(ctx, "Paying bond", account)
			var coupon string
			if err := l.db.QueryRow(ctx, `select id from bond_cashflows where asset_id = $1 and event_type = 'coupon'`, bond).Scan(&coupon); err != nil {
				l.t.Fatal(err)
			}
			return request{"/v1/bonds/" + bond + "/cashflows/" + coupon + "/confirm", map[string]any{"cashAccountId": account, "grossAmountMinor": 600, "paymentDate": "2020-01-01"}}
		},
		"redemption": func(l *ledger, ctx context.Context, account string) request {
			bond := l.maturedBond(ctx, "Repaid bond", "")
			return request{"/v1/bonds/" + bond + "/redemption/confirm", map[string]any{"cashAccountId": account, "amountMinor": 12000, "paymentDate": "2020-01-06"}}
		},
		"bond purchase": func(_ *ledger, _ context.Context, account string) request {
			return request{"/v1/bonds", map[string]any{
				"name": "New bond", "currency": "ZMW", "cashAccountId": account, "principalMinor": 1000, "couponRateBps": 1000,
				"issueDate": "2026-01-01", "maturityDate": "2030-01-01", "couponFrequencyPerYear": 2, "reinvestmentCutoffDate": "2029-01-01",
			}}
		},
		"pocket interest": func(l *ledger, ctx context.Context, account string) request {
			if _, err := l.db.Exec(ctx, `update accounts set account_type = 'savings' where id = $1`, account); err != nil {
				l.t.Fatal(err)
			}
			pocket := l.id(l.send("POST", "/v1/savings-pockets", "", map[string]any{"existingAccountId": account, "name": "Pocket", "currency": "ZMW"}), http.StatusCreated)
			return request{"/v1/savings-pockets/" + pocket + "/interest", map[string]any{"amountMinor": 100, "transactionDate": "2026-12-01"}}
		},
	} {
		t.Run(name, func(t *testing.T) {
			l := newLedger(t)
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			account := l.account("Closing", "cash", 0)
			request := prepare(l, ctx, account)
			gate, err := l.db.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer gate.Rollback(context.Background())
			if _, err := gate.Exec(ctx, `update accounts set archived_at = now() where id = $1`, account); err != nil {
				t.Fatal(err)
			}
			status := make(chan int, 1)
			go func() { status <- l.send("POST", request.path, "", request.body).Code }()
			l.waitForBlocked(ctx, gate, 1, nil)
			if err := gate.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			if got := <-status; got < 400 || got >= 500 {
				t.Errorf("status = %d, want it refused", got)
			}
			if got := l.liveEntries(); got != 0 {
				t.Errorf("entries = %d in a closed account", got)
			}
		})
	}
}

// Its balance is zero in between, which is when closing it used to be allowed.
func TestARepaidLoanAndASharedOutGroupKeepTheirAccounts(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	wallet := l.account("Airtel", "cash", 5_000)
	loan := l.loan("Lender", "ZMW", wallet, 100)
	if response := l.send("POST", "/v1/loans/"+loan+"/repayments", "", map[string]any{
		"cashAccountId": wallet, "amountMinor": 100, "currency": "ZMW", "transactionDate": "2026-02-01",
	}); response.Code >= 300 {
		t.Fatalf("repay: %d %s", response.Code, response.Body)
	}
	group := l.id(l.send("POST", "/v1/savings-groups", "", map[string]any{
		"name": "Chilimba", "currency": "ZMW", "isShareoutGroup": true, "cycleStart": "2026-01-01", "cycleLengthMonths": 12,
	}), http.StatusCreated)
	var loanAccount, groupAccount string
	if err := l.db.QueryRow(ctx, `
		select (select liability_account_id from loans where id = $1), (select account_id from savings_groups where id = $2)
	`, loan, group).Scan(&loanAccount, &groupAccount); err != nil {
		t.Fatal(err)
	}
	for _, way := range [][2]string{{wallet, groupAccount}, {groupAccount, wallet}} {
		entry := l.expense(way[0], 100)
		entry["entryKind"], entry["destinationAccountId"] = "saving_transfer", way[1]
		l.id(l.send("POST", "/v1/transactions", "", entry), http.StatusCreated)
	}
	for name, account := range map[string]string{"loan": loanAccount, "group": groupAccount} {
		if response := l.send("DELETE", "/v1/accounts/"+account, "", nil); response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "loan or savings group") {
			t.Errorf("%s: %d %s", name, response.Code, response.Body)
		}
	}
}

func TestALoansOwnAccountCannotBeRemoved(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	loan := l.loan("Lender", "ZMW", l.account("Airtel", "cash", 0), 100)
	var account string
	if err := l.db.QueryRow(ctx, `select liability_account_id from loans where id = $1`, loan).Scan(&account); err != nil {
		t.Fatal(err)
	}
	// Nothing borrowed any more, so only the loan itself still needs it.
	if _, err := l.db.Exec(ctx, `update transactions set deleted_at = now() where user_id = $1`, l.userID); err != nil {
		t.Fatal(err)
	}
	if response := l.send("DELETE", "/v1/accounts/"+account, "", nil); response.Code != http.StatusBadRequest {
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
