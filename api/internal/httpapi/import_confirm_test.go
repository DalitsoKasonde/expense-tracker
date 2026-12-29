package httpapi

import (
	"context"
	"crypto/md5"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

// preparedImport stores an uploaded workbook's rows as the upload does.
func (l *ledger) preparedImport(ctx context.Context, entries ...store.ImportEntry) string {
	l.t.Helper()
	imports := store.NewImportStore(l.db)
	imp, err := imports.Create(ctx, l.userID, "2024.xlsx")
	if err != nil {
		l.t.Fatal(err)
	}
	for index, entry := range entries {
		row, err := imports.CreateRow(ctx, imp.ID, "Overall", index+1, marshalLegacyJSON(map[string]string{"label": "Row"}))
		if err != nil {
			l.t.Fatal(err)
		}
		if err := imports.UpdateRowMapped(ctx, row.ID, marshalLegacyJSON(entry), nil); err != nil {
			l.t.Fatal(err)
		}
	}
	if err := imports.UpdateStatus(ctx, imp.ID, l.userID, "ready_to_confirm", nil); err != nil {
		l.t.Fatal(err)
	}
	return imp.ID
}

func importedExpense(account, category string, amount int64) store.ImportEntry {
	return store.ImportEntry{TransactionDate: "2024-01-15", EntryKind: "expense_living", Amount: amount, Currency: "ZMW", AccountID: account, CategoryName: &category}
}

func importedIncome(account, source string, amount int64) store.ImportEntry {
	return store.ImportEntry{TransactionDate: "2024-01-15", EntryKind: "income_earned", Amount: amount, Currency: "ZMW", AccountID: account, IncomeSourceName: &source}
}

func (l *ledger) importState(id string) store.Import {
	l.t.Helper()
	response := l.send("GET", "/v1/imports/"+id, "", nil)
	var imp store.Import
	if err := json.Unmarshal(response.Body.Bytes(), &imp); err != nil {
		l.t.Fatalf("%d %s: %v", response.Code, response.Body, err)
	}
	return imp
}

func (l *ledger) named(ctx context.Context, table string) int {
	l.t.Helper()
	var count int
	if err := l.db.QueryRow(ctx, `select count(*) from `+table+` where user_id = $1`, l.userID).Scan(&count); err != nil {
		l.t.Fatal(err)
	}
	return count
}

func TestAConfirmedImportRecordsEveryRowOnce(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	account := l.account("Airtel", "cash", 0)
	id := l.preparedImport(ctx,
		importedIncome(account, "Salary", 10_000),
		importedExpense(account, "Food", 1_000),
		importedExpense(account, "food", 500),
		store.ImportEntry{TransactionDate: "2024-01-15", EntryKind: "saving_transfer", Amount: 2_000, Currency: "ZMW", AccountID: account},
	)

	// The second is what a retry sends when the first answer never arrived.
	for range 2 {
		if response := l.send("POST", "/v1/imports/"+id+"/confirm", "", nil); response.Code != http.StatusOK {
			t.Fatalf("status = %d: %s", response.Code, response.Body)
		}
	}
	l.wantBalance(account, 6_500)
	if imp := l.importState(id); imp.Status != "confirmed" || imp.RowCount != 4 || imp.RecordedCount != 4 {
		t.Errorf("import = %+v", imp)
	}
	if got := l.named(ctx, "categories"); got != 1 {
		t.Errorf("categories = %d, want food and Food to share one", got)
	}
}

func TestSimultaneousConfirmationsRecordAnImportOnce(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	account := l.account("Airtel", "cash", 0)
	id := l.preparedImport(ctx, importedIncome(account, "Salary", 10_000), importedExpense(account, "Food", 1_000))

	var wait sync.WaitGroup
	codes := make([]int, 6)
	for index := range codes {
		wait.Add(1)
		go func() {
			defer wait.Done()
			codes[index] = l.send("POST", "/v1/imports/"+id+"/confirm", "", nil).Code
		}()
	}
	wait.Wait()
	for _, code := range codes {
		if code != http.StatusOK {
			t.Errorf("codes = %v", codes)
			break
		}
	}
	l.wantBalance(account, 9_000)
}

// Each of these used to lose rows and still say the import was confirmed.
func TestAnImportThatCannotBeRecordedInFullRecordsNothing(t *testing.T) {
	tests := map[string]struct {
		prepare func(ctx context.Context, l *ledger, account string) store.ImportEntry
		says    string
	}{
		"a category name already used for income": {func(ctx context.Context, l *ledger, account string) store.ImportEntry {
			if _, err := l.db.Exec(ctx, `insert into categories (user_id, name, category_group) values ($1, 'Church', 'income')`, l.userID); err != nil {
				l.t.Fatal(err)
			}
			return importedExpense(account, "Church", 100)
		}, "Church"},
		"a row that could not be read": {func(context.Context, *ledger, string) store.ImportEntry {
			return store.ImportEntry{}
		}, "row 2"},
		"a date that does not exist": {func(_ context.Context, _ *ledger, account string) store.ImportEntry {
			entry := importedExpense(account, "Food", 100)
			entry.TransactionDate = "2024-02-31"
			return entry
		}, "row 2"},
		"an account in another currency": {func(_ context.Context, _ *ledger, account string) store.ImportEntry {
			entry := importedExpense(account, "Food", 100)
			entry.Currency = "USD"
			return entry
		}, "ZMW"},
		"someone else's account": {func(_ context.Context, l *ledger, _ string) store.ImportEntry {
			return importedExpense(newLedger(l.t).account("Theirs", "cash", 0), "Food", 100)
		}, "account"},
	}
	for name, test := range tests {
		t.Run(name, func(t *testing.T) {
			l := newLedger(t)
			ctx := context.Background()
			account := l.account("Airtel", "cash", 5_000)
			bad := test.prepare(ctx, l, account)
			categories := l.named(ctx, "categories")
			id := l.preparedImport(ctx, importedIncome(account, "Salary", 10_000), bad, importedExpense(account, "Rent", 1_000))

			response := l.send("POST", "/v1/imports/"+id+"/confirm", "", nil)
			if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), test.says) {
				t.Errorf("status = %d: %s", response.Code, response.Body)
			}
			l.wantBalance(account, 5_000)
			if imp := l.importState(id); imp.Status != "ready_to_confirm" || imp.RecordedCount != 0 {
				t.Errorf("import = %+v, want it still waiting", imp)
			}
			if l.named(ctx, "categories") != categories || l.named(ctx, "income_sources") != 0 {
				t.Error("a failed import left categories or income sources behind")
			}
		})
	}
}

func TestAnImportIntoAClosedAccountIsRefused(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	account := l.account("Airtel", "cash", 0)
	id := l.preparedImport(ctx, importedExpense(account, "Food", 100))
	if _, err := l.db.Exec(ctx, `update accounts set archived_at = now() where id = $1`, account); err != nil {
		t.Fatal(err)
	}
	if response := l.send("POST", "/v1/imports/"+id+"/confirm", "", nil); response.Code != http.StatusBadRequest {
		t.Errorf("status = %d: %s", response.Code, response.Body)
	}
	if got := l.importState(id).RecordedCount; got != 0 {
		t.Errorf("recorded = %d", got)
	}
}

func TestAnUndoneImportStaysUndone(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	account := l.account("Airtel", "cash", 5_000)
	id := l.preparedImport(ctx, importedExpense(account, "Food", 1_000))

	if response := l.send("POST", "/v1/imports/"+id+"/undo", "", nil); response.Code != http.StatusBadRequest {
		t.Errorf("undo before confirming: %d", response.Code)
	}
	for _, step := range []struct {
		path string
		want int
	}{{"confirm", http.StatusOK}, {"undo", http.StatusOK}, {"undo", http.StatusOK}, {"confirm", http.StatusBadRequest}} {
		if response := l.send("POST", "/v1/imports/"+id+"/"+step.path, "", nil); response.Code != step.want {
			t.Errorf("%s: status = %d: %s", step.path, response.Code, response.Body)
		}
	}
	l.wantBalance(account, 5_000)
}

func TestSomeoneElsesImportIsNotFound(t *testing.T) {
	owner, other := newLedger(t), newLedger(t)
	account := owner.account("Airtel", "cash", 0)
	id := owner.preparedImport(context.Background(), importedExpense(account, "Food", 100))
	for _, path := range []string{"confirm", "undo"} {
		if response := other.send("POST", "/v1/imports/"+id+"/"+path, "", nil); response.Code != http.StatusNotFound {
			t.Errorf("%s: status = %d", path, response.Code)
		}
	}
	if got := owner.importState(id); got.Status != "ready_to_confirm" {
		t.Errorf("status = %s", got.Status)
	}
}

func TestThePreviewShowsEveryRow(t *testing.T) {
	l := newLedger(t)
	account := l.account("Airtel", "cash", 0)
	entries := make([]store.ImportEntry, 14)
	for index := range entries {
		entries[index] = importedExpense(account, "Food", int64(index+1))
	}
	id := l.preparedImport(context.Background(), entries...)
	var imp store.Import
	if err := json.Unmarshal(l.send("GET", "/v1/imports/"+id+"/preview", "", nil).Body.Bytes(), &imp); err != nil {
		t.Fatal(err)
	}
	if len(imp.Rows) != 14 {
		t.Errorf("rows = %d, want 14", len(imp.Rows))
	}
}

func TestUndoingNeverReopensAClosedAccount(t *testing.T) {
	l := newLedger(t)
	account := l.account("Old wallet", "cash", 1_000)
	id := l.preparedImport(context.Background(), importedExpense(account, "Food", 1_000))
	if response := l.send("POST", "/v1/imports/"+id+"/confirm", "", nil); response.Code != http.StatusOK {
		t.Fatalf("confirm: %d %s", response.Code, response.Body)
	}
	if response := l.send("DELETE", "/v1/accounts/"+account, "", nil); response.Code >= 300 {
		t.Fatalf("close: %d %s", response.Code, response.Body)
	}
	response := l.send("POST", "/v1/imports/"+id+"/undo", "", nil)
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "Old wallet") {
		t.Errorf("status = %d: %s", response.Code, response.Body)
	}
	if imp := l.importState(id); imp.Status != "confirmed" || l.liveEntries() != 1 {
		t.Errorf("status = %s with %d entries, want it untouched", imp.Status, l.liveEntries())
	}
}

// An entry deleted on purpose was still recorded, so it is not a missing row.
func TestADeletedEntryDoesNotCountAsMissing(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	account := l.account("Airtel", "cash", 0)
	id := l.preparedImport(ctx, importedExpense(account, "Food", 100), importedExpense(account, "Rent", 200))
	l.send("POST", "/v1/imports/"+id+"/confirm", "", nil)
	var entry string
	if err := l.db.QueryRow(ctx, `select id from transactions where import_id = $1 limit 1`, id).Scan(&entry); err != nil {
		t.Fatal(err)
	}
	if response := l.send("DELETE", "/v1/transactions/"+entry, "", nil); response.Code >= 300 {
		t.Fatalf("delete: %d %s", response.Code, response.Body)
	}
	if got := l.importState(id).RecordedCount; got != 2 || l.liveEntries() != 1 {
		t.Errorf("recorded = %d with %d live", got, l.liveEntries())
	}
}

func TestImportsNamingTheSameCategoriesDoNotBlockEachOther(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	account := l.account("Airtel", "cash", 0)
	var forward, backward []store.ImportEntry
	for index := range 30 {
		entry := importedExpense(account, "Category "+string(rune('A'+index)), 100)
		forward, backward = append(forward, entry), append([]store.ImportEntry{entry}, backward...)
	}
	ids := []string{l.preparedImport(ctx, forward...), l.preparedImport(ctx, backward...)}
	var wait sync.WaitGroup
	for _, id := range ids {
		wait.Add(1)
		go func() {
			defer wait.Done()
			if response := l.send("POST", "/v1/imports/"+id+"/confirm", "", nil); response.Code != http.StatusOK {
				t.Errorf("status = %d: %s", response.Code, response.Body)
			}
		}()
	}
	wait.Wait()
	l.wantBalance(account, -6_000)
}

// The change waits for what is being recorded, then has to see it.
func TestAnAccountIsNotEditedOrClosedWhileMoneyIsBeingRecorded(t *testing.T) {
	for name, request := range map[string]struct {
		method string
		body   any
	}{
		"currency": {"PATCH", map[string]any{"name": "Airtel", "accountType": "cash", "accountClass": "asset", "currency": "USD"}},
		"closing":  {"DELETE", nil},
	} {
		t.Run(name, func(t *testing.T) { testAccountWaits(t, request.method, request.body) })
	}
}

func testAccountWaits(t *testing.T, method string, body any) {
	l := newLedger(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	account := l.account("Airtel", "cash", 0)
	entry, err := l.db.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer entry.Rollback(context.Background())
	if _, err := entry.Exec(ctx, `
		insert into transactions (user_id, account_id, entry_kind, amount, currency, transaction_date) values ($1, $2, 'income_earned', 100, 'ZMW', '2024-01-15')
	`, l.userID, account); err != nil {
		t.Fatal(err)
	}
	status := make(chan int, 1)
	go func() {
		status <- l.send(method, "/v1/accounts/"+account, "", body).Code
	}()
	l.waitForBlocked(ctx, entry, 1, nil)
	if err := entry.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := <-status; got != http.StatusBadRequest {
		t.Errorf("status = %d, want the change refused", got)
	}
}

// The other order: an import looks again at an account being edited.
func TestAnImportWaitsForAnAccountBeingChanged(t *testing.T) {
	l := newLedger(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	account := l.account("Airtel", "cash", 0)
	id := l.preparedImport(ctx, importedExpense(account, "Food", 100))
	change, err := l.db.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer change.Rollback(context.Background())
	if _, err := change.Exec(ctx, `update accounts set currency = 'USD' where id = $1`, account); err != nil {
		t.Fatal(err)
	}
	status := make(chan int, 1)
	go func() { status <- l.send("POST", "/v1/imports/"+id+"/confirm", "", nil).Code }()
	l.waitForBlocked(ctx, change, 1, nil)
	if err := change.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := <-status; got != http.StatusBadRequest {
		t.Errorf("status = %d, want the import refused", got)
	}
}

func TestEveryClashingCategoryIsNamedAtOnce(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	account := l.account("Airtel", "cash", 0)
	// Food already has an expense category in another case, so it is not in the way.
	if _, err := l.db.Exec(ctx, `
		insert into categories (user_id, name, category_group)
		values ($1, 'Church', 'income'), ($1, 'Rent', 'income'), ($1, 'Food', 'income'), ($1, 'food', 'expense')
	`, l.userID); err != nil {
		t.Fatal(err)
	}
	id := l.preparedImport(ctx, importedExpense(account, "Rent", 100), importedExpense(account, "Food", 100), importedExpense(account, "Church", 100))
	response := l.send("POST", "/v1/imports/"+id+"/confirm", "", nil)
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), `"Church", "Rent"`) || strings.Contains(response.Body.String(), "Food") {
		t.Errorf("status = %d: %s", response.Code, response.Body)
	}

	if _, err := l.db.Exec(ctx, `update categories set name = name || ' income' where user_id = $1 and name in ('Church', 'Rent')`, l.userID); err != nil {
		t.Fatal(err)
	}
	if response := l.send("POST", "/v1/imports/"+id+"/confirm", "", nil); response.Code != http.StatusOK {
		t.Errorf("after renaming: %d %s", response.Code, response.Body)
	}
	l.wantBalance(account, -300)
}

func TestAnAccountEditIsSaved(t *testing.T) {
	l := newLedger(t)
	account := l.account("Airtel", "cash", 0)
	l.id(l.send("PATCH", "/v1/accounts/"+account, "", map[string]any{
		"name": "Dollars", "accountType": "bank", "accountClass": "asset", "currency": "USD", "openingBalanceMinor": 700,
	}), http.StatusOK)
	var got string
	if err := l.db.QueryRow(context.Background(), `
		select concat_ws(' ', name, account_type, currency, opening_balance::bigint) from accounts where id = $1
	`, account).Scan(&got); err != nil {
		t.Fatal(err)
	}
	if got != "Dollars bank USD 700" {
		t.Errorf("saved account = %q", got)
	}
	if response := l.send("DELETE", "/v1/accounts/"+l.account("Unused", "cash", 0), "", nil); response.Code >= 300 {
		t.Errorf("delete: %d %s", response.Code, response.Body)
	}
	if got := l.named(context.Background(), "accounts"); got != 1 {
		t.Errorf("accounts = %d, want the unused one gone", got)
	}
}

// A phone can retry, after an update, an entry the server saved before it. The
// text below is what earlier versions hashed, so it must never change.
func TestAnEntrySavedBeforeAnUpdateIsStillRecognised(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	account := l.account("Airtel", "cash", 0)
	l.id(l.send("POST", "/v1/transactions", "retry-1", map[string]any{
		"transactionDate": "2026-12-01", "entryKind": "income_earned", "amount": 100, "currency": "ZMW", "accountId": account,
		"importId": "00000000-0000-0000-0000-000000000001",
	}), http.StatusCreated)
	l.id(l.send("POST", "/v1/transactions", "retry-2", map[string]any{
		"transactionDate": "2026-12-01", "entryKind": "income_earned", "amount": 100, "currency": "ZMW", "accountId": account,
	}), http.StatusCreated)

	want := fmt.Sprintf("%x", md5.Sum([]byte(`{"transactionDate":"2026-12-01","entryKind":"income_earned","amount":100,"currency":"ZMW","accountId":"`+account+
		`","destinationAccountId":null,"categoryId":null,"incomeSourceId":null,"businessId":null,"assetId":null,"loanId":null,"quantity":null,"unitPrice":null,"fees":null,"transactionFee":null,"note":null,"source":"manual","importId":null,"clientId":null,"originEventId":null,"originEventType":null,"historicalBackfill":false}`)))
	var hash string
	if err := l.db.QueryRow(ctx, `select request_hash from idempotency_keys where user_id = $1 and key = 'retry-2'`, l.userID).Scan(&hash); err != nil {
		t.Fatal(err)
	}
	if hash != want {
		t.Errorf("hash = %s, want %s: retries of entries already saved would be refused", hash, want)
	}
	var claimed int
	if err := l.db.QueryRow(ctx, `select count(*) from transactions where user_id = $1 and import_id is not null`, l.userID).Scan(&claimed); err != nil {
		t.Fatal(err)
	}
	if claimed != 0 {
		t.Error("an entry claimed to belong to an import")
	}
}
