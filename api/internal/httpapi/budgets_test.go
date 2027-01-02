package httpapi

import (
	"net/http"
	"testing"

	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

func (l *ledger) budget(month string) store.Budget {
	l.t.Helper()
	return answer[store.Budget](l, l.send("GET", "/v1/budgets?month="+month, "", nil), http.StatusOK)
}

func (l *ledger) setBudget(amounts ...fields) store.Budget {
	l.t.Helper()
	return answer[store.Budget](l, l.send("POST", "/v1/budgets", "", fields{"currency": "ZMW", "amounts": amounts}), http.StatusOK)
}

func (l *ledger) category(name, group string) string {
	l.t.Helper()
	return l.id(l.send("POST", "/v1/categories", "", fields{"name": name, "categoryGroup": group}), http.StatusCreated)
}

func (l *ledger) spend(account, category, day string, amount, fee int64) string {
	l.t.Helper()
	entry := spending(account, amount, fee)
	entry["transactionDate"] = day
	if category != "" {
		entry["categoryId"] = category
	}
	return l.id(l.send("POST", "/v1/transactions", "", entry), http.StatusCreated)
}

func TestABudgetCountsWhatWasSpentThisMonth(t *testing.T) {
	l := newLedger(t)
	l.on("2027-01-18")
	wallet, savings := l.account("Wallet", "mobile_money", 10000000), l.account("Pocket", "savings", 0)
	food, gifts := l.category("Budget food", "expense"), l.category("Budget gifts", "expense")
	l.spend(wallet, food, "2026-12-31", 70000, 0)
	l.spend(wallet, food, "2027-01-01", 10000, 250)
	gone := l.spend(wallet, food, "2027-01-02", 5000, 0)
	l.spend(wallet, gifts, "2027-01-31", 300, 0)
	moved := transfer("saving_transfer", wallet, savings, 50000, 0)
	moved["transactionDate"] = "2027-01-05"
	l.id(l.send("POST", "/v1/transactions", "", moved), http.StatusCreated)
	if response := l.send("DELETE", "/v1/transactions/"+gone, "", nil); response.Code != http.StatusNoContent {
		t.Fatal(response.Code, response.Body)
	}

	budget := l.setBudget(fields{"categoryId": food, "amountMinor": 60000, "essential": true})
	if budget.Month != "2027-01" || len(budget.Categories) != 1 || budget.Categories[0].SpentMinor != 10000 || !budget.Categories[0].Essential {
		t.Errorf("budget: %+v", budget)
	}
	// The gift and the fee. Putting money aside is not spending it.
	if budget.OtherSpentMinor != 550 {
		t.Errorf("other spending = %d, want 550", budget.OtherSpentMinor)
	}
	for _, choice := range budget.Choices {
		if choice.CategoryID == food && choice.UsualMinor != 70000 {
			t.Errorf("one month of records makes %d usual, want 70000", choice.UsualMinor)
		}
	}
}

func TestChangingABudgetLeavesEarlierMonthsAlone(t *testing.T) {
	l := newLedger(t)
	l.on("2026-12-10")
	food := l.category("Budget food", "expense")
	l.setBudget(fields{"categoryId": food, "amountMinor": 60000, "essential": true})
	l.on("2027-02-10")
	// Not sent, whether it is essential stays as it was.
	if budget := l.setBudget(fields{"categoryId": food, "amountMinor": 80000}); budget.BudgetedMinor != 80000 || !budget.Categories[0].Essential {
		t.Errorf("February: %+v", budget)
	}
	for month, want := range map[string]int64{"2026-11": 0, "2026-12": 60000, "2027-01": 60000} {
		if got := l.budget(month).BudgetedMinor; got != want {
			t.Errorf("%s = %d, want %d", month, got, want)
		}
	}
	if budget := l.setBudget(fields{"categoryId": food, "amountMinor": 0}); len(budget.Categories) != 0 {
		t.Errorf("removed, it is still there: %+v", budget.Categories)
	}
	if got := l.budget("2027-01").BudgetedMinor; got != 60000 {
		t.Errorf("removing it changed January to %d", got)
	}
}

func TestABudgetSetsMoneyAsideForBillsStillToPay(t *testing.T) {
	l := newLedger(t)
	l.on("2027-01-18")
	wallet, home := l.account("Wallet", "mobile_money", 10000000), l.category("Budget home", "expense")
	due := func(name, day string, category string) string {
		bill := rent(wallet)
		bill["name"], bill["nextDue"], bill["categoryId"] = name, day, category
		return l.plan("bills", bill)
	}
	id := due("Rent", "2027-01-28", home)
	due("Later", "2027-02-01", home)
	due("No category", "2027-01-20", "")
	budget := l.setBudget(fields{"categoryId": home, "amountMinor": 400000})
	if bills := budget.Categories[0].Bills; budget.BillsMinor != 350000 || budget.OtherBillsMinor != 350000 || len(bills) != 1 || bills[0].Day != "2027-01-28" {
		t.Errorf("before paying: %+v", budget)
	}
	payment := paying(wallet, id, "2027-01-28", 350000, 0)
	payment["transactionDate"], payment["categoryId"] = "2027-01-18", home
	l.id(l.send("POST", "/v1/transactions", "", payment), http.StatusCreated)
	if budget = l.budget("2027-01"); budget.BillsMinor != 0 || budget.SpentMinor != 350000 {
		t.Errorf("after paying: %+v", budget)
	}
}

func TestMoneyInAnotherCurrencyIsNotAddedToABudget(t *testing.T) {
	l := newLedger(t)
	l.on("2027-01-18")
	dollars := l.id(l.send("POST", "/v1/accounts", "", fields{"name": "Dollars", "accountType": "bank", "accountClass": "asset", "currency": "USD", "openingBalanceMinor": 100000}), http.StatusCreated)
	food := l.category("Budget food", "expense")
	l.setBudget(fields{"categoryId": food, "amountMinor": 60000})
	entry := spending(dollars, 2000, 0)
	entry["currency"], entry["categoryId"], entry["transactionDate"] = "USD", food, "2027-01-03"
	l.id(l.send("POST", "/v1/transactions", "", entry), http.StatusCreated)
	budget := l.budget("2027-01")
	if budget.SpentMinor != 0 || budget.OtherSpentMinor != 0 || len(budget.OtherCurrencies) != 1 || budget.OtherCurrencies[0] != (store.CurrencySpent{Currency: "USD", SpentMinor: 2000}) {
		t.Errorf("budget: %+v", budget)
	}
}

func TestABudgetBelongsToOnePersonAndIsSavedWholeOrNotAtAll(t *testing.T) {
	l, other := newLedger(t), newLedger(t)
	l.on("2027-01-18")
	other.on("2027-01-18")
	food, pay, theirs := l.category("Budget food", "expense"), l.category("Budget pay", "income"), other.category("Budget food", "expense")
	good := fields{"categoryId": food, "amountMinor": 60000}
	for name, bad := range map[string]fields{
		"someone else's": {"categoryId": theirs, "amountMinor": 1}, "income": {"categoryId": pay, "amountMinor": 1},
		"below zero": {"categoryId": food, "amountMinor": -1}, "not one": {"categoryId": "food", "amountMinor": 1},
	} {
		if response := l.send("POST", "/v1/budgets", "", fields{"currency": "ZMW", "amounts": []fields{good, bad}}); response.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", name, response.Code, response.Body)
		}
	}
	if budget := l.budget("2027-01"); len(budget.Categories) != 0 {
		t.Errorf("part of a refused budget was saved: %+v", budget.Categories)
	}
	l.setBudget(good)
	if budget := other.budget("2027-01"); len(budget.Categories) != 0 {
		t.Errorf("seen by someone else: %+v", budget.Categories)
	}
	for _, month := range []string{"2027-02", "2027-13", "soon"} {
		if response := l.send("GET", "/v1/budgets?month="+month, "", nil); response.Code != http.StatusBadRequest {
			t.Errorf("%s: %d", month, response.Code)
		}
	}
	// A category in the budget can still be deleted.
	if response := l.send("DELETE", "/v1/categories/"+food, "", nil); response.Code >= 300 {
		t.Errorf("deleting the category: %d %s", response.Code, response.Body)
	}
	if budget := l.budget("2027-01"); len(budget.Categories) != 0 {
		t.Errorf("its budget is still there: %+v", budget.Categories)
	}
}
