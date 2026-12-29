package store

import "testing"

func TestAMonthIsShownInWholeWeeks(t *testing.T) {
	for month, want := range map[string][2]string{
		"2026-12": {"2026-11-30", "2027-01-03"},
		"2027-02": {"2027-02-01", "2027-02-28"}, // starts on a Monday and ends on a Sunday
		"2026-11": {"2026-10-26", "2026-12-06"}, // starts on a Sunday, so it needs six weeks
	} {
		from, to, err := monthDays(month)
		if err != nil || from != want[0] || to != want[1] {
			t.Errorf("%s runs from %s to %s (%v), want %v", month, from, to, err, want)
		}
	}
	for _, month := range []string{"", "2026-13", "2026-1", "2026-12-01", "1999-12", "2100-01", "soon"} {
		if _, _, err := monthDays(month); err == nil {
			t.Errorf("%q was taken for a month", month)
		}
	}
}

func TestATaskIsOnTheDayThatStillSaysWhen(t *testing.T) {
	const today = "2026-12-29"
	past, soon, later := "2026-12-20", "2026-12-30", "2027-01-05"
	for _, tc := range []struct {
		name       string
		status     string
		focus, due *string
		want       string
	}{
		{"chosen for a day to come", "todo", &soon, &later, soon},
		{"only due", "todo", nil, &later, later},
		{"overdue, on the day it was due", "todo", nil, &past, past},
		{"chosen day gone by, still to be finished", "todo", &past, &later, later},
		{"chosen day gone by and nothing else to go on", "todo", &past, nil, past},
		{"done on the day it was planned", "done", &past, &later, past},
		{"no dates", "todo", nil, nil, ""},
	} {
		if got := calendarDay(today, Task{Status: tc.status, FocusDate: tc.focus, DueDate: tc.due}); got != tc.want {
			t.Errorf("%s: on %q, want %q", tc.name, got, tc.want)
		}
	}
}
