package httpapi

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

type spendingList struct {
	Entries []store.ProjectEntry
	HasMore bool
}

func (l *ledger) project(id string) store.Project {
	l.t.Helper()
	return answer[store.Project](l, l.send("GET", "/v1/projects/"+id, "", nil), http.StatusOK)
}

func (l *ledger) wantSpent(id string, want int64) {
	l.t.Helper()
	var got int64
	for _, spent := range l.project(id).Spent {
		got += spent.SpentMinor
	}
	if got != want {
		l.t.Errorf("spent = %d, want %d", got, want)
	}
}

func (l *ledger) spendingOf(path string) spendingList {
	l.t.Helper()
	return answer[spendingList](l, l.send("GET", path, "", nil), http.StatusOK)
}

func (l *ledger) wantRefused(method, path string, body any, status int, words string) {
	l.t.Helper()
	if response := l.send(method, path, "", body); response.Code != status || !strings.Contains(response.Body.String(), words) {
		l.t.Errorf("%s %s = %d %q, want %d %q", method, path, response.Code, response.Body, status, words)
	}
}

func forProject(account, project string, amount, fee int64) fields {
	entry := spending(account, amount, fee)
	entry["projectId"] = project
	return entry
}

func TestAProjectBudgetCanBeSetChangedAndRemoved(t *testing.T) {
	l := newLedger(t)
	id := l.plan("projects", fields{"name": "Paint", "budgetMinor": 800000, "budgetCurrency": "zmw"})
	if project := l.project(id); *project.BudgetMinor != 800000 || *project.BudgetCurrency != "ZMW" || project.Spent == nil {
		t.Errorf("new: %+v", project)
	}
	change := func(body fields) store.Project {
		return answer[store.Project](l, l.send("PATCH", "/v1/projects/"+id, "", body), http.StatusOK)
	}
	if project := change(fields{"name": "Paint the house"}); *project.BudgetMinor != 800000 {
		t.Errorf("renaming it changed the budget: %+v", project)
	}
	if project := change(fields{"budgetMinor": 0, "budgetCurrency": "ZMW"}); project.BudgetMinor != nil || project.BudgetCurrency != nil {
		t.Errorf("removed: %+v", project)
	}
	l.wantRefused("PATCH", "/v1/projects/"+id, fields{"budgetMinor": -1, "budgetCurrency": "ZMW"}, http.StatusBadRequest, "zero or more")
	l.wantRefused("PATCH", "/v1/projects/"+id, fields{"budgetMinor": 5}, http.StatusBadRequest, "budgetCurrency")
}

func TestAFeeCountsTowardTheProjectOfItsPayment(t *testing.T) {
	l := newLedger(t)
	wallet := l.account("Wallet", "mobile_money", 1000000)
	paint, trip := l.plan("projects", fields{"name": "Paint"}), l.plan("projects", fields{"name": "Trip"})
	id := l.id(l.send("POST", "/v1/transactions", "", forProject(wallet, paint, 80000, 2000)), http.StatusCreated)
	l.wantSpent(paint, 82000)
	list := l.spendingOf("/v1/projects/" + paint + "/spending")
	if len(list.Entries) != 2 || list.Entries[0].IsFee || !list.Entries[1].IsFee {
		t.Errorf("spending: %+v", list.Entries)
	}

	edit := spending(wallet, 90000, 0)
	// An older copy of the form does not know about projects.
	answer[store.Transaction](l, l.send("PATCH", "/v1/transactions/"+id, "", edit), http.StatusOK)
	l.wantSpent(paint, 92000)
	edit["projectId"] = trip
	answer[store.Transaction](l, l.send("PATCH", "/v1/transactions/"+id, "", edit), http.StatusOK)
	l.wantSpent(paint, 0)
	l.wantSpent(trip, 92000)
	edit["projectId"] = ""
	if entry := answer[store.Transaction](l, l.send("PATCH", "/v1/transactions/"+id, "", edit), http.StatusOK); entry.ProjectID != nil {
		t.Errorf("cleared, it is still in %s", *entry.ProjectID)
	}
	l.wantSpent(trip, 0)
	l.wantBalance(wallet, 1000000-92000)
}

func TestOnlySpendingGoesInAProject(t *testing.T) {
	l := newLedger(t)
	wallet, savings := l.account("Wallet", "mobile_money", 1000000), l.account("Pocket", "savings", 0)
	id := l.plan("projects", fields{"name": "Paint"})
	moved := transfer("saving_transfer", wallet, savings, 50000, 300)
	moved["projectId"] = id
	l.id(l.send("POST", "/v1/transactions", "", moved), http.StatusCreated)
	l.wantSpent(id, 0)
	// The fee on it was spent all the same, and can be chosen by itself.
	list := l.spendingOf("/v1/spending-without-project")
	if len(list.Entries) != 1 || list.Entries[0].AmountMinor != 300 || list.Entries[0].IsFee {
		t.Errorf("without a project: %+v", list.Entries)
	}
}

func TestEntriesAlreadyRecordedCanBeAddedAndTakenOut(t *testing.T) {
	l := newLedger(t)
	wallet := l.account("Wallet", "mobile_money", 1000000)
	paint, trip := l.plan("projects", fields{"name": "Paint"}), l.plan("projects", fields{"name": "Trip"})
	painter := l.spend(wallet, "", "2026-12-06", 80000, 2000)
	lunch := l.spend(wallet, l.category("Eating out", "expense"), "2026-12-05", 500, 0)
	gone := l.spend(wallet, "", "2026-12-04", 700, 0)
	l.send("DELETE", "/v1/transactions/"+gone, "", nil)

	if list := l.spendingOf("/v1/spending-without-project"); len(list.Entries) != 2 || list.Entries[0].ID != painter {
		t.Errorf("to choose from: %+v", list.Entries)
	}
	if list := l.spendingOf("/v1/spending-without-project?q=shoprite+eating"); len(list.Entries) != 1 || list.Entries[0].ID != lunch {
		t.Errorf("searched: %+v", list.Entries)
	}
	if list := l.spendingOf("/v1/spending-without-project?limit=1"); len(list.Entries) != 1 || !list.HasMore {
		t.Errorf("one at a time: %+v", list)
	}
	path := "/v1/projects/" + paint + "/spending"
	l.wantRefused("POST", path, fields{"entryIds": []string{painter, gone}}, http.StatusBadRequest, "choose again")
	l.wantSpent(paint, 0)
	// A reply that was lost means it is sent twice.
	for range 2 {
		answer[store.Project](l, l.send("POST", path, "", fields{"entryIds": []string{painter, painter}}), http.StatusOK)
	}
	l.wantSpent(paint, 82000)
	l.wantRefused("POST", "/v1/projects/"+trip+"/spending", fields{"entryIds": []string{painter}}, http.StatusBadRequest, "choose again")
	if list := l.spendingOf("/v1/spending-without-project"); len(list.Entries) != 1 {
		t.Errorf("still offered: %+v", list.Entries)
	}
	if response := l.send("DELETE", path+"/"+painter, "", nil); response.Code != http.StatusNoContent {
		t.Fatal(response.Code, response.Body)
	}
	l.wantSpent(paint, 0)
	l.wantRefused("DELETE", path+"/"+painter, nil, http.StatusNotFound, "")
	l.wantBalance(wallet, 1000000-82500)
}

func TestProjectSpendingStillCountsInTheMonthlyBudget(t *testing.T) {
	l := newLedger(t)
	l.on("2027-01-18")
	wallet, home := l.account("Wallet", "mobile_money", 1000000), l.category("Budget home", "expense")
	id := l.plan("projects", fields{"name": "Paint"})
	entry := forProject(wallet, id, 30000, 0)
	entry["transactionDate"], entry["categoryId"] = "2027-01-05", home
	l.id(l.send("POST", "/v1/transactions", "", entry), http.StatusCreated)
	if budget := l.setBudget(fields{"categoryId": home, "amountMinor": 100000}); budget.SpentMinor != 30000 {
		t.Errorf("January's budget: %+v", budget)
	}
	l.wantSpent(id, 30000)
}

func TestDeletingAProjectOrItsSpending(t *testing.T) {
	l := newLedger(t)
	wallet := l.account("Wallet", "mobile_money", 1000000)
	id := l.plan("projects", fields{"name": "Paint"})
	first := l.id(l.send("POST", "/v1/transactions", "", forProject(wallet, id, 1000, 50)), http.StatusCreated)
	l.id(l.send("POST", "/v1/transactions", "", forProject(wallet, id, 2000, 0)), http.StatusCreated)
	l.send("DELETE", "/v1/transactions/"+first, "", nil)
	l.wantSpent(id, 2000)
	if response := l.send("DELETE", "/v1/projects/"+id, "", nil); response.Code != http.StatusNoContent {
		t.Fatal(response.Code, response.Body)
	}
	l.wantBalance(wallet, 998000)
	// Recorded offline for a project that was deleted meanwhile.
	l.wantRefused("POST", "/v1/transactions", forProject(wallet, id, 100, 0), http.StatusBadRequest, "that project no longer exists")
	l.wantRefused("POST", "/v1/transactions", forProject(wallet, "nonsense", 100, 0), http.StatusBadRequest, "")
	l.wantBalance(wallet, 998000)
}

func TestProjectSpendingBelongsToOnePerson(t *testing.T) {
	mine, other := newLedger(t), newLedger(t)
	theirs := other.plan("projects", fields{"name": "Theirs"})
	wallet := mine.account("Wallet", "mobile_money", 1000000)
	entry := mine.spend(wallet, "", "2027-01-06", 1000, 0)
	mine.wantRefused("POST", "/v1/transactions", forProject(wallet, theirs, 100, 0), http.StatusBadRequest, "no longer exists")
	for _, call := range [][2]string{{"GET", ""}, {"POST", ""}, {"DELETE", "/" + entry}} {
		mine.wantRefused(call[0], fmt.Sprintf("/v1/projects/%s/spending%s", theirs, call[1]), fields{"entryIds": []string{entry}}, http.StatusNotFound, "")
	}
	project := other.plan("projects", fields{"name": "Another"})
	other.wantRefused("POST", "/v1/projects/"+project+"/spending", fields{"entryIds": []string{entry}}, http.StatusBadRequest, "choose again")
}

func TestSpendingInAnotherCurrencyIsKeptApart(t *testing.T) {
	l := newLedger(t)
	wallet := l.account("Wallet", "mobile_money", 1000000)
	dollars := l.id(l.send("POST", "/v1/accounts", "", fields{"name": "Dollars", "accountType": "bank", "accountClass": "asset", "currency": "USD", "openingBalanceMinor": 50000}), http.StatusCreated)
	id := l.plan("projects", fields{"name": "Paint", "budgetMinor": 800000, "budgetCurrency": "ZMW"})
	l.id(l.send("POST", "/v1/transactions", "", forProject(wallet, id, 1000, 0)), http.StatusCreated)
	entry := forProject(dollars, id, 2000, 0)
	entry["currency"] = "USD"
	l.id(l.send("POST", "/v1/transactions", "", entry), http.StatusCreated)
	if got := fmt.Sprint(l.project(id).Spent); got != "[{USD 2000} {ZMW 1000}]" {
		t.Errorf("spent = %s", got)
	}
}
