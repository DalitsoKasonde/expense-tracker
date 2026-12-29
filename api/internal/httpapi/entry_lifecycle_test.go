package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/auth"
	"github.com/dalitsokasonde/expense-tracker/api/internal/config"
	"github.com/dalitsokasonde/expense-tracker/api/internal/database"
	"github.com/dalitsokasonde/expense-tracker/api/internal/migrations"
	"github.com/jackc/pgx/v5/pgxpool"
)

// These tests cover promises that only the database can keep: that deleting an
// entry puts the balance back, and that one save is recorded once. They run
// against TEST_DATABASE_URL and are skipped without it:
//
//	TEST_DATABASE_URL=postgres://localhost/expenses_test go test ./internal/httpapi
type ledger struct {
	t       *testing.T
	db      *pgxpool.Pool
	handler http.Handler
	token   string
	userID  string
}

// checkDisposableDatabase accepts only a database on this machine whose name says
// it is for tests. The parsed settings are checked rather than the text, because
// a URL can name several hosts and take missing parts from the environment.
func checkDisposableDatabase(url string) error {
	parsed, err := pgxpool.ParseConfig(url)
	if err != nil {
		return errors.New("TEST_DATABASE_URL is not a valid connection string")
	}
	if name := parsed.ConnConfig.Database; !strings.Contains(name, "test") {
		return fmt.Errorf("refusing to run against %q: the database name must contain \"test\"", name)
	}
	hosts := []string{parsed.ConnConfig.Host}
	for _, fallback := range parsed.ConnConfig.Fallbacks {
		hosts = append(hosts, fallback.Host)
	}
	for _, host := range hosts {
		// A leading slash is a socket directory, which cannot leave the machine.
		if host != "localhost" && host != "127.0.0.1" && host != "::1" && !strings.HasPrefix(host, "/") {
			return fmt.Errorf("refusing to run against host %q: the test database must be on this machine", host)
		}
	}
	return nil
}

func TestOnlyALocalTestDatabaseIsAccepted(t *testing.T) {
	for url, want := range map[string]bool{
		"postgres://u@localhost/expenses_test":                 true,
		"postgres://u@127.0.0.1:5432/expenses_test":            true,
		"postgres://u@/expenses_test?host=/tmp/pg":             true,
		"postgres://u@localhost/expenses":                      false,
		"postgres://u@db.example.test/expenses_test":           false,
		"postgres://u@localhost,db.example.test/expenses_test": false,
		"postgres://u@localhost/expenses_test?host=10.0.0.5":   false,
		"not a url": false,
	} {
		if err := checkDisposableDatabase(url); (err == nil) != want {
			t.Errorf("%s: accepted = %v, want %v (%v)", url, err == nil, want, err)
		}
	}
}

func newLedger(t *testing.T) *ledger {
	t.Helper()
	url := os.Getenv("TEST_DATABASE_URL")
	if url == "" {
		// A skip reads as a pass, so CI losing its database would quietly switch
		// off every test that guards money.
		if os.Getenv("CI") != "" {
			t.Fatal("TEST_DATABASE_URL must be set in CI: these tests may not be skipped there")
		}
		t.Skip("TEST_DATABASE_URL is not set")
	}
	// The tests migrate and write to whatever they are pointed at, so a real
	// database has to be ruled out before connecting, not by care.
	if err := checkDisposableDatabase(url); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	db, err := database.Open(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(db.Close)
	if err := migrations.RunWithOptions(ctx, db, "up", "../../migrations", migrations.Options{SkipDevelopmentSeeds: true}); err != nil {
		t.Fatal(err)
	}

	l := &ledger{t: t, db: db}
	email := fmt.Sprintf("ledger-%d@example.test", time.Now().UnixNano())
	if err := db.QueryRow(ctx, `
		insert into users (email, password_hash, display_name, role) values ($1, 'x', 'Ledger', 'member') returning id
	`, email).Scan(&l.userID); err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{JWTSecret: "test-only", MaxBodyBytes: 1 << 20}
	if l.token, err = auth.IssueToken(cfg.JWTSecret, l.userID, "member"); err != nil {
		t.Fatal(err)
	}
	l.handler = New(cfg, db)
	return l
}

func (l *ledger) send(method, path, key string, body any) *httptest.ResponseRecorder {
	l.t.Helper()
	encoded, err := json.Marshal(body)
	if err != nil {
		l.t.Fatal(err)
	}
	request := httptest.NewRequest(method, path, bytes.NewReader(encoded))
	request.Header.Set("Authorization", "Bearer "+l.token)
	request.Header.Set("Content-Type", "application/json")
	if key != "" {
		request.Header.Set("X-Idempotency-Key", key)
	}
	recorder := httptest.NewRecorder()
	l.handler.ServeHTTP(recorder, request)
	return recorder
}

func (l *ledger) id(response *httptest.ResponseRecorder, wantStatus int) string {
	l.t.Helper()
	if response.Code != wantStatus {
		l.t.Fatalf("status = %d, want %d: %s", response.Code, wantStatus, response.Body)
	}
	var created struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &created); err != nil {
		l.t.Fatal(err)
	}
	return created.ID
}

func (l *ledger) account(name, accountType string, openingMinor int64) string {
	l.t.Helper()
	return l.id(l.send("POST", "/v1/accounts", "", map[string]any{
		"name": name, "accountType": accountType, "accountClass": "asset", "currency": "ZMW", "openingBalanceMinor": openingMinor,
	}), http.StatusCreated)
}

func (l *ledger) balance(accountID string) int64 {
	l.t.Helper()
	response := l.send("GET", "/v1/dashboard/unified?currency=ZMW", "", nil)
	var dashboard struct {
		AccountBalances []struct {
			AccountID    string `json:"accountId"`
			BalanceMinor int64  `json:"balanceMinor"`
		} `json:"accountBalances"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &dashboard); err != nil {
		l.t.Fatalf("%v: %s", err, response.Body)
	}
	for _, account := range dashboard.AccountBalances {
		if account.AccountID == accountID {
			return account.BalanceMinor
		}
	}
	l.t.Fatalf("account %s is not on the dashboard: %s", accountID, response.Body)
	return 0
}

func (l *ledger) liveEntries() int {
	l.t.Helper()
	var count int
	if err := l.db.QueryRow(context.Background(), `
		select count(*) from transactions where user_id = $1 and deleted_at is null
	`, l.userID).Scan(&count); err != nil {
		l.t.Fatal(err)
	}
	return count
}

func (l *ledger) wantBalance(accountID string, want int64) {
	l.t.Helper()
	if got := l.balance(accountID); got != want {
		l.t.Errorf("balance = %d, want %d", got, want)
	}
}

func spending(accountID string, amount, fee int64) map[string]any {
	return map[string]any{
		"transactionDate": time.Now().Format("2006-01-02"), "entryKind": "expense_living",
		"amount": amount, "transactionFee": fee, "currency": "ZMW", "accountId": accountID, "note": "Shoprite",
	}
}

func transfer(kind, from, to string, amount, fee int64) map[string]any {
	entry := spending(from, amount, fee)
	entry["entryKind"] = kind
	entry["destinationAccountId"] = to
	return entry
}

func TestDeletingAnEntryAlsoRemovesItsFeeAndRestoresTheBalance(t *testing.T) {
	l := newLedger(t)
	wallet := l.account("Airtel Money", "mobile_money", 100000)
	l.id(l.send("POST", "/v1/transactions", "", spending(wallet, 1000, 50)), http.StatusCreated)
	doomed := l.id(l.send("POST", "/v1/transactions", "", spending(wallet, 20000, 250)), http.StatusCreated)
	l.wantBalance(wallet, 100000-1050-20250)

	if response := l.send("DELETE", "/v1/transactions/"+doomed, "", nil); response.Code != http.StatusNoContent {
		t.Fatalf("delete = %d: %s", response.Code, response.Body)
	}
	l.wantBalance(wallet, 100000-1050)
	if got := l.liveEntries(); got != 2 {
		t.Errorf("live entries = %d, want the other entry and its own fee", got)
	}
	if response := l.send("DELETE", "/v1/transactions/"+doomed, "", nil); response.Code != http.StatusNotFound {
		t.Errorf("second delete = %d, want 404", response.Code)
	}
}

func TestDeletingATransferRestoresBothAccounts(t *testing.T) {
	l := newLedger(t)
	wallet, savings := l.account("Wallet", "mobile_money", 50000), l.account("Savings", "savings", 0)
	id := l.id(l.send("POST", "/v1/transactions", "", transfer("saving_transfer", wallet, savings, 30000, 200)), http.StatusCreated)
	l.wantBalance(savings, 30000)
	l.send("DELETE", "/v1/transactions/"+id, "", nil)
	l.wantBalance(wallet, 50000)
	l.wantBalance(savings, 0)
}

func TestAnEntryCanBeRecordedAgainWithTheSameKeyAfterItIsDeleted(t *testing.T) {
	l := newLedger(t)
	wallet := l.account("Wallet", "mobile_money", 50000)
	const key = "catch-up:sms-MP260923.2136.G64740"
	first := l.id(l.send("POST", "/v1/transactions", key, spending(wallet, 1000, 0)), http.StatusCreated)
	l.send("DELETE", "/v1/transactions/"+first, "", nil)

	second := l.id(l.send("POST", "/v1/transactions", key, spending(wallet, 1000, 0)), http.StatusCreated)
	if second == first {
		t.Fatal("the deleted entry was returned instead of a new one being recorded")
	}
	l.wantBalance(wallet, 49000)
}

func TestMoneyLentCannotBeDeletedWhileRepaymentsDependOnIt(t *testing.T) {
	l := newLedger(t)
	wallet, owed := l.account("Wallet", "mobile_money", 100000), l.account("Loan to Mary", "receivable", 0)
	lent := l.id(l.send("POST", "/v1/transactions", "", transfer("loan_receivable_advance", wallet, owed, 50000, 300)), http.StatusCreated)
	repaid := l.id(l.send("POST", "/v1/transactions", "", transfer("loan_receivable_repayment", owed, wallet, 20000, 0)), http.StatusCreated)

	response := l.send("DELETE", "/v1/transactions/"+lent, "", nil)
	if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "delete the repayments first") {
		t.Fatalf("delete = %d: %s", response.Code, response.Body)
	}
	// Refused means untouched, including the fee.
	l.wantBalance(owed, 30000)
	l.wantBalance(wallet, 100000-50000-300+20000)

	for _, id := range []string{repaid, lent} {
		if response := l.send("DELETE", "/v1/transactions/"+id, "", nil); response.Code != http.StatusNoContent {
			t.Fatalf("delete = %d: %s", response.Code, response.Body)
		}
	}
	l.wantBalance(owed, 0)
	l.wantBalance(wallet, 100000)
}

func TestAnEntryOnAClosedAccountCannotBeDeleted(t *testing.T) {
	l := newLedger(t)
	wallet := l.account("Old wallet", "mobile_money", 1000)
	id := l.id(l.send("POST", "/v1/transactions", "", spending(wallet, 1000, 0)), http.StatusCreated)
	if response := l.send("DELETE", "/v1/accounts/"+wallet, "", nil); response.Code != http.StatusNoContent {
		t.Fatalf("closing the account = %d: %s", response.Code, response.Body)
	}
	if response := l.send("DELETE", "/v1/transactions/"+id, "", nil); response.Code != http.StatusBadRequest {
		t.Errorf("delete = %d, want 400: %s", response.Code, response.Body)
	}
}

func TestLedgerEntriesCannotBeDeletedFromActivity(t *testing.T) {
	l := newLedger(t)
	wallet := l.account("Wallet", "mobile_money", 1000)
	id := l.id(l.send("POST", "/v1/transactions", "", spending(wallet, 100, 0)), http.StatusCreated)
	if _, err := l.db.Exec(context.Background(), `update transactions set origin_event_type = 'loan_repayment', origin_event_id = gen_random_uuid() where id = $1`, id); err != nil {
		t.Fatal(err)
	}
	if response := l.send("DELETE", "/v1/transactions/"+id, "", nil); response.Code != http.StatusBadRequest {
		t.Errorf("delete = %d, want 400", response.Code)
	}
	if l.liveEntries() != 1 {
		t.Error("the entry was removed")
	}
}

func TestOneSaveSentManyTimesAtOnceIsRecordedOnce(t *testing.T) {
	l := newLedger(t)
	wallet := l.account("Wallet", "mobile_money", 50000)
	ids := make([]string, 8)
	var wait sync.WaitGroup
	for i := range ids {
		wait.Go(func() {
			response := l.send("POST", "/v1/transactions", "entry:same", spending(wallet, 1000, 50))
			var created struct {
				ID string `json:"id"`
			}
			_ = json.Unmarshal(response.Body.Bytes(), &created)
			ids[i] = created.ID
		})
	}
	wait.Wait()
	for _, id := range ids {
		if id == "" || id != ids[0] {
			t.Fatalf("responses disagree: %v", ids)
		}
	}
	if got := l.liveEntries(); got != 2 {
		t.Errorf("live entries = %d, want one entry and its fee", got)
	}
	l.wantBalance(wallet, 48950)
}

func TestAnEntryThatCanNeverBeSavedIsRefusedAndLeavesTheKeyUnused(t *testing.T) {
	l := newLedger(t)
	wallet := l.account("Wallet", "mobile_money", 50000)
	entry := spending(wallet, 1000, 50)
	entry["categoryId"] = "00000000-0000-0000-0000-000000000000"
	if response := l.send("POST", "/v1/transactions", "entry:bad", entry); response.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400 so an offline queue stops retrying: %s", response.Code, response.Body)
	}
	delete(entry, "categoryId")
	l.id(l.send("POST", "/v1/transactions", "entry:bad", entry), http.StatusCreated)
}

func TestMovingAnEntryStillMovesItsFee(t *testing.T) {
	l := newLedger(t)
	first, second := l.account("First", "mobile_money", 10000), l.account("Second", "mobile_money", 10000)
	entry := spending(first, 1000, 50)
	id := l.id(l.send("POST", "/v1/transactions", "", entry), http.StatusCreated)
	entry["accountId"] = second
	l.id(l.send("PATCH", "/v1/transactions/"+id, "", entry), http.StatusOK)
	l.wantBalance(first, 10000)
	l.wantBalance(second, 8950)
}
