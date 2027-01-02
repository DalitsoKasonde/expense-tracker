package httpapi

import (
	"net/http"
	"testing"

	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

func (l *ledger) forecast() store.Forecast {
	l.t.Helper()
	return answer[store.Forecast](l, l.send("GET", "/v1/forecast", "", nil), http.StatusOK)
}

func (l *ledger) expect(name, next string, amount int64) string {
	l.t.Helper()
	return l.plan("expected-income", fields{"name": name, "amountMinor": amount, "currency": "zmw", "frequency": "monthly", "nextOn": next})
}

func (l *ledger) earn(account, day string, amount int64) {
	l.t.Helper()
	entry := spending(account, amount, 0)
	entry["entryKind"], entry["transactionDate"], entry["note"] = "income_earned", day, "Pay"
	l.id(l.send("POST", "/v1/transactions", "", entry), http.StatusCreated)
}

func TestAForecastStartsFromWhatCanBeSpent(t *testing.T) {
	l := newLedger(t)
	l.on("2027-01-18")
	wallet, savings := l.account("Wallet", "mobile_money", 500000), l.account("Pocket", "savings", 9000000)
	l.spend(wallet, "", "2027-01-08", 100000, 0)
	// Recorded ahead of time: not in the balance yet, but known.
	l.spend(wallet, "", "2027-01-30", 40000, 0)
	moved := transfer("saving_transfer", wallet, savings, 30000, 0)
	moved["transactionDate"] = "2027-02-01"
	l.id(l.send("POST", "/v1/transactions", "", moved), http.StatusCreated)
	l.id(l.send("POST", "/v1/accounts", "", fields{"name": "Dollars", "accountType": "bank", "accountClass": "asset", "currency": "USD", "openingBalanceMinor": 50000}), http.StatusCreated)

	forecast := l.forecast()
	if forecast.StartMinor != 400000 || forecast.Currency != "ZMW" || forecast.EverydayMinor != 10000 || len(forecast.Days) != 61 {
		t.Errorf("start %d, everyday %d, %d days", forecast.StartMinor, forecast.EverydayMinor, len(forecast.Days))
	}
	if got := forecast.Days[60].BalanceMinor; got != 400000-60*10000-70000 {
		t.Errorf("after 60 days = %d", got)
	}
	if len(forecast.OtherCurrencies) != 1 || forecast.OtherCurrencies[0] != "USD" {
		t.Errorf("other currencies: %v", forecast.OtherCurrencies)
	}
}

func TestABondPaymentIsExpectedWhereItCanBeSpent(t *testing.T) {
	l := newLedger(t)
	l.on("2027-06-20")
	bank := l.account("Bank", "bank", 5000000)
	l.newBond(fields{"cashAccountId": bank})
	events := l.forecast().Events
	if len(events) != 1 || events[0].Kind != "bond" || events[0].Day != "2027-07-04" || events[0].AmountMinor <= 0 {
		t.Errorf("events: %+v", events)
	}
}

func TestExpectedIncomeIsAddedChangedAndMetByWhatArrives(t *testing.T) {
	l := newLedger(t)
	l.on("2027-01-18")
	wallet := l.account("Wallet", "mobile_money", 100000)
	id := l.expect("Salary", "2027-01-31", 1200000)
	income := l.forecast().Income
	if len(income) != 1 || *income[0].NextOn != "2027-01-31" || income[0].Currency != "ZMW" {
		t.Fatalf("income: %+v", income)
	}
	l.on("2027-02-27")
	l.earn(wallet, "2027-01-29", 1190000)
	l.earn(wallet, "2027-02-26", 1210000)
	if next := *l.forecast().Income[0].NextOn; next != "2027-03-31" {
		t.Errorf("after February's came, the next is %s", next)
	}
	change := func(body fields) store.ExpectedIncome {
		return answer[store.ExpectedIncome](l, l.send("PATCH", "/v1/expected-income/"+id, "", body), http.StatusOK)
	}
	// The form sends the date back as it was shown.
	if got := change(fields{"amountMinor": 1300000, "nextOn": "2027-03-31", "frequency": "monthly"}); got.AmountMinor != 1300000 || *got.NextOn != "2027-03-31" {
		t.Errorf("changed: %+v", got)
	}
	if got := change(fields{"nextOn": "2027-03-25"}); *got.NextOn != "2027-03-25" {
		t.Errorf("moved: %+v", got)
	}
	l.wantRefused("PATCH", "/v1/expected-income/"+id, fields{"amountMinor": 0}, http.StatusBadRequest, "above zero")
	l.wantRefused("PATCH", "/v1/expected-income/"+id, fields{"nextOn": "2020-01-01"}, http.StatusBadRequest, "next date")
	if response := l.send("DELETE", "/v1/expected-income/"+id, "", nil); response.Code != http.StatusNoContent || len(l.forecast().Income) != 0 {
		t.Error(response.Code, response.Body)
	}
}

func TestEverydaySpendingCanBeSetAndPutBack(t *testing.T) {
	l := newLedger(t)
	l.on("2027-01-18")
	l.spend(l.account("Wallet", "mobile_money", 500000), "", "2027-01-08", 100000, 0)
	set := func(amount any) store.Forecast {
		return answer[store.Forecast](l, l.send("POST", "/v1/forecast/everyday", "", fields{"amountMinor": amount}), http.StatusOK)
	}
	if got := set(0); got.EverydayMinor != 0 || !got.EverydayIsSet || got.UsualEverydayMinor != 10000 {
		t.Errorf("set to nothing: %+v", got)
	}
	if got := set(nil); got.EverydayMinor != 10000 || got.EverydayIsSet {
		t.Errorf("put back: %d", got.EverydayMinor)
	}
	l.wantRefused("POST", "/v1/forecast/everyday", fields{"amountMinor": -1}, http.StatusBadRequest, "each day")
}

func TestRegularPayIsOfferedUntilItIsDeclined(t *testing.T) {
	l := newLedger(t)
	l.on("2027-01-18")
	wallet := l.account("Wallet", "mobile_money", 0)
	for _, day := range []string{"2026-10-25", "2026-11-25", "2026-12-24"} {
		l.earn(wallet, day, 1200000)
	}
	seen := l.forecast().Suggestion
	if seen == nil || seen.Name != "Pay" || seen.NextOn != "2027-01-24" {
		t.Fatalf("seen: %+v", seen)
	}
	for range 2 {
		if got := answer[store.Forecast](l, l.send("POST", "/v1/forecast/decline", "", fields{"amountMinor": seen.AmountMinor}), http.StatusOK); got.Suggestion != nil {
			t.Errorf("declined, it asks again: %+v", got.Suggestion)
		}
	}
}

func TestTodayWarnsOnlyOnceMoneyIsExpected(t *testing.T) {
	l := newLedger(t)
	l.on("2027-01-18")
	wallet := l.account("Wallet", "mobile_money", 100000)
	bill := rent(wallet)
	bill["nextDue"] = "2027-01-20"
	l.plan("bills", bill)
	today := func() *store.RunningShort {
		return answer[store.Today](l, l.send("GET", "/v1/today", "", nil), http.StatusOK).Short
	}
	if short := today(); short != nil {
		t.Errorf("with no income said: %+v", short)
	}
	l.expect("Salary", "2027-01-25", 1200000)
	short := today()
	if short == nil || short.From != "2027-01-20" || *short.UntilName != "Salary" || short.Advice == nil || short.Currency != "ZMW" {
		t.Errorf("short: %+v", short)
	}
}

func TestAForecastBelongsToOnePerson(t *testing.T) {
	mine, other := newLedger(t), newLedger(t)
	mine.on("2027-01-18")
	other.on("2027-01-18")
	theirs := other.expect("Salary", "2027-01-25", 1200000)
	if forecast := mine.forecast(); len(forecast.Income) != 0 || len(forecast.Events) != 0 {
		t.Errorf("mine has theirs: %+v", forecast)
	}
	for _, method := range []string{"PATCH", "DELETE"} {
		mine.wantRefused(method, "/v1/expected-income/"+theirs, fields{"name": "Mine"}, http.StatusNotFound, "")
	}
}
