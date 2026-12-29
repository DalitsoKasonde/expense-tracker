package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

func (l *ledger) savingsGoal(name, currency string, target int) store.SavingsGroup {
	l.t.Helper()
	return answer[store.SavingsGroup](l, l.send("POST", "/v1/savings-groups", "", fields{"name": name, "currency": currency, "targetMinor": target, "isShareoutGroup": false}), 201)
}

func (l *ledger) attach(body fields, want int) store.GoalDetail {
	l.t.Helper()
	response := l.send("POST", "/v1/goal-savings", "", body)
	if want != 201 {
		if response.Code != want {
			l.t.Errorf("%v: %d %s, want %d", body, response.Code, response.Body, want)
		}
		return store.GoalDetail{}
	}
	return answer[store.GoalDetail](l, response, want)
}

func money(goal store.Goal) string {
	var parts []string
	for _, one := range goal.Savings {
		target := "-"
		if one.TargetMinor != nil {
			target = fmt.Sprint(*one.TargetMinor)
		}
		parts = append(parts, fmt.Sprintf("%s %s %d/%s", one.Name, one.Currency, one.SavedMinor, target))
	}
	return strings.Join(parts, ", ")
}

func TestAGoalShowsWhatIsSavedForIt(t *testing.T) {
	l := newLedger(t)
	cash := l.account("Airtel Money", "mobile_money", 500_000)
	ocean := l.plan("goals", fields{"name": "Ocean"})
	if goal := l.goal(ocean); goal.Savings == nil || len(goal.Savings) != 0 {
		t.Errorf("without money: %+v", goal.Savings)
	}
	made := l.attach(fields{"goalId": ocean, "name": " Flights ", "targetMinor": 100_000, "alreadySavedMinor": 20_000, "currency": "ZMW"}, 201)
	if got := money(made.Goal); got != "Flights ZMW 20000/100000" {
		t.Errorf("started: %s", got)
	}
	hotel := l.savingsGoal("Hotel", "USD", 50_000)
	l.attach(fields{"goalId": ocean, "savingsId": hotel.ID}, 201)
	l.attach(fields{"goalId": ocean, "savingsId": hotel.ID}, 201)

	entry := l.id(l.send("POST", "/v1/transactions", "", fields{
		"transactionDate": "2026-12-01", "entryKind": "saving_transfer", "amount": 30_000, "currency": "ZMW", "accountId": cash, "destinationAccountId": made.Savings[0].AccountID,
	}), http.StatusCreated)
	want := "Flights ZMW 50000/100000, Hotel USD 0/50000"
	if got := money(l.goal(ocean).Goal); got != want {
		t.Errorf("after putting money in: %s, want %s", got, want)
	}
	for _, path := range []string{"/v1/goals", "/v1/today"} {
		list := answer[struct{ Goals []store.Goal }](l, l.send("GET", path, "", nil), 200)
		if len(list.Goals) != 1 || money(list.Goals[0]) != want {
			t.Errorf("%s: %+v", path, list.Goals)
		}
	}
	// The same figure as the page in Money.
	for _, group := range answer[[]store.SavingsGroup](l, l.send("GET", "/v1/savings-groups", "", nil), 200) {
		if group.GoalID == nil || *group.GoalID != ocean || (group.Name == "Flights" && group.CurrentBalance != 50_000) {
			t.Errorf("in Money: %+v", group)
		}
	}
	l.send("DELETE", "/v1/transactions/"+entry, "", nil)
	flights := made.Savings[0].ID
	changed := answer[store.GoalDetail](l, l.send("PATCH", "/v1/goal-savings/"+flights, "", fields{"goalId": ocean, "targetMinor": 80_000}), 200)
	if got := money(changed.Goal); got != "Flights ZMW 20000/80000, Hotel USD 0/50000" {
		t.Errorf("after changing the target: %s", got)
	}
}

func TestLettingGoOfSavingsKeepsTheMoney(t *testing.T) {
	l := newLedger(t)
	goal := l.plan("goals", fields{"name": "Land"})
	for _, name := range []string{"Deposit", "Fees"} {
		l.attach(fields{"goalId": goal, "name": name, "targetMinor": 1_000, "alreadySavedMinor": 400}, 201)
	}
	if code := l.send("DELETE", "/v1/goal-savings/"+l.goal(goal).Savings[0].ID+"?goalId="+goal, "", nil).Code; code != 204 {
		t.Errorf("detach: %d", code)
	}
	if got := money(l.goal(goal).Goal); got != "Fees ZMW 400/1000" {
		t.Errorf("after detaching: %s", got)
	}
	if code := l.send("DELETE", "/v1/goals/"+goal, "", nil).Code; code != 204 {
		t.Errorf("delete the goal: %d", code)
	}
	groups := answer[[]store.SavingsGroup](l, l.send("GET", "/v1/savings-groups", "", nil), 200)
	if len(groups) != 2 || groups[0].CurrentBalance != 400 || groups[1].CurrentBalance != 400 || groups[0].GoalID != nil || groups[1].GoalID != nil {
		t.Errorf("savings = %+v", groups)
	}
}

func TestSavingsThatCannotBeAttachedSayWhy(t *testing.T) {
	l, other := newLedger(t), newLedger(t)
	goal, second := l.plan("goals", fields{"name": "Land"}), l.plan("goals", fields{"name": "Shop"})
	savings := l.savingsGoal("Deposit", "ZMW", 1_000)
	l.attach(fields{"goalId": goal, "savingsId": savings.ID}, 201)
	group := answer[store.SavingsGroup](l, l.send("POST", "/v1/savings-groups", "", fields{"name": "Village", "isShareoutGroup": true}), 201)
	theirs, theirGoal := other.savingsGoal("Theirs", "ZMW", 1_000), other.plan("goals", fields{"name": "Theirs"})
	closed := l.savingsGoal("Closed", "ZMW", 1_000)
	l.closed(context.Background(), closed.AccountID)
	const nobody = "00000000-0000-0000-0000-000000000000"
	for name, body := range map[string]fields{
		"on another goal":        {"goalId": second, "savingsId": savings.ID},
		"a shared group":         {"goalId": goal, "savingsId": group.ID},
		"a closed account":       {"goalId": goal, "savingsId": closed.ID},
		"another person's money": {"goalId": goal, "savingsId": theirs.ID},
		"another person's goal":  {"goalId": theirGoal, "name": "Mine", "targetMinor": 1},
		"their goal, my money":   {"goalId": theirGoal, "savingsId": savings.ID},
		"a goal that is gone":    {"goalId": nobody, "name": "x", "targetMinor": 1},
		"no goal":                {"name": "x", "targetMinor": 1},
		"nothing":                {"goalId": goal},
		"not an id":              {"goalId": goal, "savingsId": "x"},
		"no target":              {"goalId": goal, "name": "x"},
		"a target of nothing":    {"goalId": goal, "name": "x", "targetMinor": 0},
		"less than nothing":      {"goalId": goal, "name": "x", "targetMinor": 1, "alreadySavedMinor": -1},
		"a name in use":          {"goalId": goal, "name": "Deposit", "targetMinor": 1},
		"no such currency":       {"goalId": goal, "name": "x", "targetMinor": 1, "currency": "kwacha"},
	} {
		if code := l.send("POST", "/v1/goal-savings", "", body).Code; code != 400 {
			t.Errorf("%s: %d", name, code)
		}
	}
	for _, request := range []struct {
		method string
		body   any
	}{{"PATCH", fields{"goalId": goal, "targetMinor": 5}}, {"DELETE", nil}} {
		if code := other.send(request.method, "/v1/goal-savings/"+savings.ID+"?goalId="+goal, "", request.body).Code; code != 404 {
			t.Errorf("another person's %s: %d", request.method, code)
		}
	}
	// An old screen names the goal the savings used to be on.
	for _, request := range []struct {
		method string
		body   any
	}{{"PATCH", fields{"goalId": second, "targetMinor": 5}}, {"DELETE", nil}} {
		if code := l.send(request.method, "/v1/goal-savings/"+savings.ID+"?goalId="+second, "", request.body).Code; code != 404 {
			t.Errorf("%s from another goal: %d", request.method, code)
		}
	}
	if code := l.send("PATCH", "/v1/goal-savings/"+savings.ID, "", fields{"goalId": goal, "targetMinor": 0}).Code; code != 400 {
		t.Errorf("a target of nothing: %d", code)
	}
	// Nothing refused left an account behind.
	if groups := answer[[]store.SavingsGroup](l, l.send("GET", "/v1/savings-groups", "", nil), 200); len(groups) != 3 {
		t.Errorf("savings = %+v", groups)
	}
	if got := money(l.goal(goal).Goal); got != "Deposit ZMW 0/1000" {
		t.Errorf("the goal = %s", got)
	}
}

func TestSavingsForAGoalAreStartedOnce(t *testing.T) {
	l := newLedger(t)
	goal := l.plan("goals", fields{"name": "Land"})
	var wait sync.WaitGroup
	for range 12 {
		wait.Go(func() {
			if code := l.send("POST", "/v1/goal-savings", "same", fields{"goalId": goal, "name": "Deposit", "targetMinor": 1_000, "alreadySavedMinor": 300}).Code; code != 201 {
				t.Errorf("start: %d", code)
			}
		})
	}
	wait.Wait()
	if got := money(l.goal(goal).Goal); got != "Deposit ZMW 300/1000" {
		t.Errorf("savings = %s", got)
	}
}

func TestDeletingAGoalWhileSavingsAreAttached(t *testing.T) {
	l := newLedger(t)
	savings := l.savingsGoal("Deposit", "ZMW", 1_000)
	for range 12 {
		goal := l.plan("goals", fields{"name": "Land"})
		var wait sync.WaitGroup
		wait.Go(func() {
			if response := l.send("POST", "/v1/goal-savings", "", fields{"goalId": goal, "savingsId": savings.ID}); response.Code >= 500 {
				t.Errorf("attach: %d %s", response.Code, response.Body)
			}
		})
		wait.Go(func() {
			if code := l.send("DELETE", "/v1/goals/"+goal, "", nil).Code; code != 204 {
				t.Errorf("delete: %d", code)
			}
		})
		wait.Wait()
	}
	if groups := answer[[]store.SavingsGroup](l, l.send("GET", "/v1/savings-groups", "", nil), 200); groups[0].GoalID != nil {
		t.Errorf("part of a goal that is gone: %+v", groups[0])
	}
}

func TestReadingSavingsGoalsManyTimesAtOnce(t *testing.T) {
	l := newLedger(t)
	for i := range 3 {
		l.savingsGoal(fmt.Sprint("Savings ", i), "ZMW", 1_000)
	}
	// More readers than there are connections: each must finish with only one.
	done := make(chan struct{})
	go func() {
		defer close(done)
		var wait sync.WaitGroup
		for range 40 {
			wait.Go(func() {
				if code := l.send("GET", "/v1/savings-groups", "", nil).Code; code != 200 {
					t.Errorf("list: %d", code)
				}
			})
		}
		wait.Wait()
	}()
	select {
	case <-done:
	case <-time.After(20 * time.Second):
		t.Fatal("the readers are waiting on each other")
	}
}

func TestSavingsAgreeWithTheAccountForEveryKindOfEntry(t *testing.T) {
	l := newLedger(t)
	cash := l.account("Airtel Money", "mobile_money", 500_000)
	saved := l.savingsGoal("Deposit", "ZMW", 1_000)
	for _, kind := range []string{"saving_transfer", "debt_principal_payment"} {
		if _, err := l.db.Exec(context.Background(), `
			insert into transactions (user_id, transaction_date, entry_kind, amount, currency, account_id, destination_account_id, source)
			select user_id, '2026-12-01', $1, 700, currency, $2, id, 'manual' from accounts where id = $3
		`, kind, cash, saved.AccountID); err != nil {
			t.Fatal(err)
		}
	}
	want := l.balance(saved.AccountID)
	if got := answer[[]store.SavingsGroup](l, l.send("GET", "/v1/savings-groups", "", nil), 200)[0].CurrentBalance; got != want {
		t.Errorf("savings show %d, the account %d", got, want)
	}
}
