package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

func (l *ledger) currencyAccount(name, currency string, openingMinor int64) string {
	l.t.Helper()
	return l.id(l.send("POST", "/v1/accounts", "", map[string]any{
		"name": name, "accountType": "cash", "accountClass": "asset", "currency": currency, "openingBalanceMinor": openingMinor,
	}), http.StatusCreated)
}

func (l *ledger) loan(name, currency, account string, amountMinor int64) string {
	l.t.Helper()
	return l.id(l.send("POST", "/v1/loans", "", map[string]any{
		"creditorName": name, "loanType": "personal", "interestMethod": "fixed", "currency": currency,
		"openedAt": "2026-01-05", "transactionDate": "2026-01-05", "initialAmountMinor": amountMinor, "cashAccountId": account,
	}), http.StatusCreated)
}

func TestInsightsDescribeOnlyTheCurrencyAskedFor(t *testing.T) {
	l := newLedger(t)
	kwacha := l.currencyAccount("Airtel", "ZMW", 0)
	dollars := l.currencyAccount("Dollar account", "USD", 0)
	l.loan("Kwacha lender", "ZMW", kwacha, 500_000)
	l.loan("Dollar lender", "USD", dollars, 2_000)
	for account, entry := range map[string]struct {
		currency string
		amount   int64
	}{kwacha: {"ZMW", 90_000}, dollars: {"USD", 700}} {
		l.id(l.send("POST", "/v1/transactions", "", map[string]any{
			"transactionDate": dashboardAsOf(time.Now()).Format("2006-01-02"), "entryKind": "income_earned",
			"amount": entry.amount, "currency": entry.currency, "accountId": account,
		}), http.StatusCreated)
	}

	for currency, want := range map[string]insightSummaryResponse{
		"ZMW": {FreeCashFlow: 90_000, DebtRemaining: 500_000},
		"USD": {FreeCashFlow: 700, DebtRemaining: 2_000},
		"EUR": {},
	} {
		response := l.send("GET", "/v1/dashboard/insights?currency="+currency, "", nil)
		var got insightSummaryResponse
		if err := json.Unmarshal(response.Body.Bytes(), &got); err != nil {
			t.Fatalf("%v: %s", err, response.Body)
		}
		if got.Currency != currency || got.FreeCashFlow != want.FreeCashFlow || got.DebtRemaining != want.DebtRemaining {
			t.Errorf("%s: got %s flow %d debt %d, want flow %d debt %d", currency, got.Currency, got.FreeCashFlow, got.DebtRemaining, want.FreeCashFlow, want.DebtRemaining)
		}
	}
}

func TestJanuaryComparesNetWorthWithDecember(t *testing.T) {
	l := newLedger(t)
	account := l.currencyAccount("Airtel", "ZMW", 1_000_000)
	l.id(l.send("POST", "/v1/transactions", "", map[string]any{
		"transactionDate": "2026-01-03", "entryKind": "income_earned", "amount": 5_000, "currency": "ZMW", "accountId": account,
	}), http.StatusCreated)

	server := &Server{db: l.db, loans: store.NewLoanStore(l.db)}
	summary, err := server.insightSummaryAsOf(context.Background(), l.userID, "ZMW", time.Date(2026, time.January, 10, 9, 0, 0, 0, lusakaLocation))
	if err != nil {
		t.Fatal(err)
	}
	if summary.NetWorthChange != 5_000 {
		t.Errorf("January's change = %d, want the 5000 earned, not the whole net worth", summary.NetWorthChange)
	}
}

func TestALoanMovesOnlyInItsOwnCurrency(t *testing.T) {
	l := newLedger(t)
	kwacha := l.currencyAccount("Airtel", "ZMW", 0)
	dollars := l.currencyAccount("Dollar account", "USD", 100_000)
	loan := l.loan("Kwacha lender", "ZMW", kwacha, 50_000)

	movement := map[string]any{"loanId": loan, "cashAccountId": dollars, "amountMinor": 50_000, "currency": "USD", "transactionDate": "2026-01-06"}
	for _, path := range []string{"/v1/loans/" + loan + "/repayments", "/v1/loans/borrowed"} {
		response := l.send("POST", path, "", movement)
		if response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "this loan is in ZMW") {
			t.Errorf("%s: %d %s", path, response.Code, response.Body)
		}
	}

	entry := map[string]any{"transactionDate": "2026-01-06", "entryKind": "debt_principal_payment", "amount": 100, "currency": "USD", "accountId": dollars, "loanId": loan}
	if response := l.send("POST", "/v1/transactions", "", entry); response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "this loan is in ZMW") {
		t.Errorf("general entry: %d %s", response.Code, response.Body)
	}

	entry["accountId"], entry["currency"] = kwacha, "ZMW"
	stranger := newLedger(t)
	theirs := stranger.loan("Private lender", "ZMW", stranger.currencyAccount("Theirs", "ZMW", 0), 100)
	for name, id := range map[string]string{"blank": "", "malformed": "loan", "someone else's": theirs} {
		entry["loanId"] = id
		if response := l.send("POST", "/v1/transactions", "", entry); response.Code != http.StatusBadRequest {
			t.Errorf("%s loan: %d %s", name, response.Code, response.Body)
		}
	}

	movement["cashAccountId"], movement["currency"] = kwacha, "ZMW"
	if response := l.send("POST", "/v1/loans/"+loan+"/repayments", "", movement); response.Code != http.StatusCreated {
		t.Errorf("repayment in the loan's currency: %d %s", response.Code, response.Body)
	}
}

func TestLoanAlertKeepsCurrenciesApart(t *testing.T) {
	debt := func(currency string, amount int64) store.LoanSummary {
		return store.LoanSummary{Currency: currency, TotalRemainingBalance: amount}
	}
	for want, loans := range map[string][]store.LoanSummary{
		"debt is ZMW 50.00.":                         {debt("ZMW", 3_000), debt("ZMW", 2_000), debt("USD", 0)},
		"debt is ZMW 50.00, EUR 1.00 and USD 20.00.": {debt("USD", 2_000), debt("ZMW", 5_000), debt("EUR", 100)},
	} {
		items := buildNotifications(notificationInputs{Loans: loans, Currency: "ZMW"})
		if len(items) != 1 || !strings.HasSuffix(items[0].Body, want) {
			t.Errorf("got %+v, want one alert ending %q", items, want)
		}
	}
}
