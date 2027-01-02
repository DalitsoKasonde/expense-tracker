package store

import (
	"testing"
	"time"
)

func TestTheNextDateFollowsTheSchedule(t *testing.T) {
	for _, tc := range []struct{ from, repeats, after, want string }{
		{"2027-01-08", "weekly", "2027-01-08", "2027-01-15"},
		{"2027-01-08", "weekly", "2027-01-11", "2027-01-15"}, // Finished on the Monday after.
		{"2027-01-08", "weekly", "2027-02-20", "2027-02-26"}, // Missed ones are not made up for.
		{"2027-01-08", "fortnightly", "2027-01-15", "2027-01-22"},
		{"2027-01-31", "monthly", "2027-02-28", "2027-03-31"},
		{"2027-01-31", "monthly", "2027-01-31", "2027-02-28"},
		{"2026-11-30", "quarterly", "2026-11-30", "2027-02-28"},
		{"2027-03-01", "half_yearly", "2027-03-05", "2027-09-01"},
		{"2028-02-29", "yearly", "2031-03-01", "2032-02-29"},
	} {
		from, _ := time.Parse(time.DateOnly, tc.from)
		after, _ := time.Parse(time.DateOnly, tc.after)
		if got := repeatAfter(from, tc.repeats, after).Format(time.DateOnly); got != tc.want {
			t.Errorf("%s from %s, after %s: %s, want %s", tc.repeats, tc.from, tc.after, got, tc.want)
		}
	}
}
