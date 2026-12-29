package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

func (l *ledger) calendar(month string) store.Calendar {
	l.t.Helper()
	return answer[store.Calendar](l, l.send("GET", "/v1/calendar?month="+month, "", nil), http.StatusOK)
}

func TestTheCalendarHasTheMonthsTasksAndProjects(t *testing.T) {
	l := newLedger(t)
	l.on("2026-12-29")
	l.plan("tasks", fields{"title": "planned", "focusDate": "2026-12-30", "dueDate": "2027-02-20"})
	l.plan("tasks", fields{"title": "due", "dueDate": "2026-12-10"})
	l.plan("tasks", fields{"title": "finished", "focusDate": "2026-12-02", "status": "done"})
	l.plan("tasks", fields{"title": "undated"})
	l.plan("tasks", fields{"title": "neighbour", "dueDate": "2027-01-03"})
	l.plan("tasks", fields{"title": "beyond", "dueDate": "2027-01-04"})
	active := l.plan("projects", fields{"name": "Roof", "area": "personal", "dueDate": "2026-12-31"})
	shelved := l.plan("projects", fields{"name": "Shelved", "area": "personal", "dueDate": "2026-12-31"})
	l.plan("tasks", fields{"title": "shelved", "projectId": shelved, "dueDate": "2026-12-15"})
	if response := l.send("PATCH", "/v1/projects/"+shelved, "", fields{"status": "archived"}); response.Code != http.StatusOK {
		t.Fatal(response.Code, response.Body)
	}

	december := l.calendar("2026-12")
	var got []string
	for _, task := range december.Tasks {
		got = append(got, task.Title+" "+task.Day)
	}
	want := "due 2026-12-10, neighbour 2027-01-03, planned 2026-12-30, finished 2026-12-02"
	if strings.Join(got, ", ") != want {
		t.Errorf("tasks are %v, want %s", got, want)
	}
	if len(december.Projects) != 1 || december.Projects[0].ID != active || december.Projects[0].Day != "2026-12-31" {
		t.Errorf("projects are %+v", december.Projects)
	}
	if december.Date != "2026-12-29" || december.Month != "2026-12" {
		t.Errorf("answered for %s on %s", december.Month, december.Date)
	}
	// Chosen for December, it is not in February as well.
	if february := l.calendar("2027-02"); len(february.Tasks) != 0 {
		t.Errorf("February has %+v", february.Tasks)
	}
	if now := l.calendar(""); now.Month != "2026-12" {
		t.Errorf("no month means %s", now.Month)
	}
	if response := l.send("GET", "/v1/calendar?month=2026-13", "", nil); response.Code != http.StatusBadRequest {
		t.Errorf("a thirteenth month answers %d", response.Code)
	}
}

func TestBondMoneyIsExpectedUntilItIsConfirmed(t *testing.T) {
	l := newLedger(t)
	l.on("2026-12-29")
	bond := l.emptyAsset(context.Background(), "Bond 2030", "ZMW")
	if _, err := l.db.Exec(context.Background(), `
		insert into bond_cashflows (asset_id, event_type, disposition, scheduled_date, payment_date, gross_amount_minor, net_amount_minor, status) values
		  ($1, 'coupon', 'cash_balance', '2026-12-01', '2026-12-03', 1000, 850, 'posted'),
		  ($1, 'coupon', 'cash_balance', '2026-12-31', null, 1000, 900, 'projected'),
		  ($1, 'principal_redemption', 'cash_balance', '2026-12-31', null, 5000, 5000, 'cancelled')
	`, bond); err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, one := range l.calendar("2026-12").Money {
		got = append(got, fmt.Sprint(one.Name, " ", one.Kind, " ", one.Day, " ", one.AmountMinor, " ", one.Currency, " ", one.Received))
	}
	want := "Bond 2030 coupon 2026-12-03 850 ZMW true, Bond 2030 coupon 2026-12-31 900 ZMW false"
	if strings.Join(got, ", ") != want {
		t.Errorf("money is %v, want %s", got, want)
	}

	// Someone else's calendar has none of it.
	if other := newLedger(t).calendar("2026-12"); len(other.Money) != 0 {
		t.Errorf("another person sees %+v", other.Money)
	}
}
