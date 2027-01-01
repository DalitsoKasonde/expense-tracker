package store

import (
	"strings"
	"testing"
	"time"
)

func schedule(start, frequency string, settled ...string) billSchedule {
	startsOn, _ := time.Parse(time.DateOnly, start)
	bill := billSchedule{Bill: Bill{Frequency: frequency}, startsOn: startsOn, settled: map[string]billPayment{}}
	for _, day := range settled {
		bill.settled[day] = billPayment{DueDate: day}
	}
	return bill
}

func TestDueDatesAreCountedFromTheFirst(t *testing.T) {
	for _, tc := range []struct{ start, frequency, last, want string }{
		{"2027-01-31", "monthly", "2027-05-01", "2027-01-31 2027-02-28 2027-03-31 2027-04-30"},
		{"2028-02-29", "yearly", "2032-12-31", "2028-02-29 2029-02-28 2030-02-28 2031-02-28 2032-02-29"},
		{"2026-12-30", "weekly", "2027-01-13", "2026-12-30 2027-01-06 2027-01-13"},
		{"2026-11-30", "quarterly", "2027-05-31", "2026-11-30 2027-02-28 2027-05-30"},
		{"2027-01-11", "termly", "2027-09-30", "2027-01-11 2027-05-11 2027-09-11"},
		{"2027-01-11", "monthly", "2027-01-10", ""},
	} {
		if got := strings.Join(schedule(tc.start, tc.frequency).dueUntil(tc.last), " "); got != tc.want {
			t.Errorf("%s from %s: %s, want %s", tc.frequency, tc.start, got, tc.want)
		}
	}
}

func TestABillIsNextDueOnTheEarliestDateNotDealtWith(t *testing.T) {
	bill := schedule("2026-10-05", "monthly", "2026-10-05", "2026-12-05").on("2026-12-30")
	if bill.NextDue != "2026-11-05" || bill.OverdueCount != 1 {
		t.Errorf("due %s with %d late", bill.NextDue, bill.OverdueCount)
	}
	bill = schedule("2026-12-30", "weekly").on("2026-12-30")
	if bill.NextDue != "2026-12-30" || bill.OverdueCount != 0 {
		t.Errorf("a bill due today is not late yet: %+v", bill)
	}
}

func TestADayThatIsNotADateIsNeverADueDate(t *testing.T) {
	for _, day := range []string{"", "soon", "9999-12-31", "2026-12-31"} {
		if schedule("2026-12-30", "weekly").falls(day) {
			t.Errorf("%q is a due date", day)
		}
	}
}

func TestABillIsMailedAboutBeforeOnTheDayAndThenWeekly(t *testing.T) {
	remindedOn := func(bill billSchedule, from, to string) string {
		day, _ := time.Parse(time.DateOnly, from)
		var days []string
		for ; day.Format(time.DateOnly) <= to; day = day.AddDate(0, 0, 1) {
			if bill.remindOn(day) {
				days = append(days, day.Format("01-02"))
			}
		}
		return strings.Join(days, " ")
	}
	for name, tc := range map[string]struct {
		bill billSchedule
		want string
	}{
		"never paid":         {schedule("2027-01-10", "monthly"), "01-07 01-10 01-17 01-24 01-31 02-07 02-10"},
		"paid":               {schedule("2027-01-10", "monthly", "2027-01-10"), "02-07 02-10"},
		"paid ahead of time": {schedule("2027-01-10", "monthly", "2027-02-10"), "01-07 01-10 01-17 01-24 01-31 02-07"},
	} {
		if got := remindedOn(tc.bill, "2027-01-01", "2027-02-10"); got != tc.want {
			t.Errorf("%s: %s, want %s", name, got, tc.want)
		}
	}
	if got := remindedOn(schedule("2027-01-10", "weekly"), "2027-01-01", "2027-01-24"); got != "01-07 01-10 01-14 01-17 01-21 01-24" {
		t.Errorf("weekly and never paid: %s", got)
	}
}
