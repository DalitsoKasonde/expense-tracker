package store

import (
	"strings"
	"testing"
)

func TestTodayPutsEachTaskInOneList(t *testing.T) {
	day := func(value string) *string {
		if value == "" {
			return nil
		}
		return &value
	}
	for name, test := range map[string]struct{ status, due, focus, want string }{
		"chosen for today":                 {"todo", "", "2026-12-29", "focus"},
		"chosen and overdue":               {"todo", "2026-12-01", "2026-12-29", "focus"},
		"chosen and finished":              {"done", "2026-12-29", "2026-12-29", "focus"},
		"overdue":                          {"doing", "2026-12-28", "", "overdue"},
		"overdue and chosen before":        {"todo", "2026-12-28", "2026-12-27", "overdue"},
		"due today":                        {"todo", "2026-12-29", "", "due"},
		"due today and chosen before":      {"todo", "2026-12-29", "2026-12-28", "due"},
		"chosen before, due later":         {"todo", "2027-01-05", "2026-12-28", "earlier"},
		"finished late":                    {"done", "2026-12-28", "2026-12-28", ""},
		"due later":                        {"todo", "2027-01-05", "", ""},
		"chosen for tomorrow":              {"todo", "", "2026-12-30", ""},
		"chosen for tomorrow, due already": {"todo", "2026-12-28", "2026-12-30", "overdue"},
	} {
		today := arrangeToday("2026-12-29", []Task{{Status: test.status, DueDate: day(test.due), FocusDate: day(test.focus)}})
		var found []string
		for list, tasks := range map[string][]Task{"focus": today.Focus, "overdue": today.Overdue, "due": today.DueToday, "earlier": today.Earlier} {
			if len(tasks) > 0 {
				found = append(found, list)
			}
		}
		if strings.Join(found, "+") != test.want {
			t.Errorf("%s: in %q, want %q", name, found, test.want)
		}
	}
}
