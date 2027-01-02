package httpapi

import (
	"strings"
	"testing"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

func (l *ledger) todayIn(query string) store.Today {
	l.t.Helper()
	return answer[store.Today](l, l.send("GET", "/v1/today"+query, "", nil), 200)
}

func (l *ledger) noteTitles(query string) string {
	l.t.Helper()
	var titles []string
	for _, note := range answer[struct{ Notes []store.NoteSummary }](l, l.send("GET", "/v1/notes"+query, "", nil), 200).Notes {
		titles = append(titles, note.Title)
	}
	return strings.Join(titles, " ")
}

func focusTitles(today store.Today) string {
	var titles []string
	for _, task := range today.Focus {
		titles = append(titles, task.Title)
	}
	return strings.Join(titles, " ")
}

func TestTodayCanShowOnlyWorkOrOnlyPersonal(t *testing.T) {
	l := newLedger(t)
	now := dashboardAsOf(time.Now()).Format(time.DateOnly)
	l.plan("tasks", fields{"title": "passport", "focusDate": now})
	l.plan("notes", fields{"title": "recipe"})
	if l.todayIn("").HasWork {
		t.Error("two spaces offered to someone with nothing for work")
	}
	l.plan("tasks", fields{"title": "report", "focusDate": now, "area": "work"})
	l.plan("notes", fields{"title": "minutes", "area": "work"})
	clinic := l.plan("projects", fields{"name": "Clinic", "area": "work"})
	l.plan("projects", fields{"name": "House"})
	// The project's area counts, whatever the task or note itself says.
	invoice := l.plan("tasks", fields{"title": "invoice", "focusDate": now, "projectId": clinic, "area": "personal"})
	l.plan("tasks", fields{"title": "stamp", "focusDate": now, "parentId": invoice})
	l.plan("notes", fields{"title": "quotes", "projectId": clinic})

	for query, want := range map[string]struct {
		tasks, notes string
		projects     int
	}{
		"":               {"passport report invoice stamp", "quotes minutes recipe", 2},
		"?area=work":     {"report invoice stamp", "quotes minutes", 1},
		"?area=personal": {"passport", "recipe", 1},
	} {
		today := l.todayIn(query)
		if got := focusTitles(today); got != want.tasks {
			t.Errorf("today%s: tasks %q, want %q", query, got, want.tasks)
		}
		if len(today.Projects) != want.projects || !today.HasWork {
			t.Errorf("today%s: %d projects, hasWork %v", query, len(today.Projects), today.HasWork)
		}
		if got := l.noteTitles(query); got != want.notes {
			t.Errorf("notes%s: %q, want %q", query, got, want.notes)
		}
	}
	for _, path := range []string{"/v1/today?area=home", "/v1/notes?area=home"} {
		if response := l.send("GET", path, "", nil); response.Code != 400 {
			t.Errorf("%s = %d", path, response.Code)
		}
	}
	if response := l.send("POST", "/v1/tasks", "", fields{"title": "x", "area": "home"}); response.Code != 400 {
		t.Errorf("a task in an unknown area = %d", response.Code)
	}
}

// Losing its project must not move something from work to personal.
func TestLeavingAProjectStaysInItsSpace(t *testing.T) {
	l := newLedger(t)
	for _, deleted := range []bool{false, true} {
		clinic := l.plan("projects", fields{"name": "Clinic", "area": "work"})
		task, note := l.plan("tasks", fields{"title": "invoice", "projectId": clinic}), l.plan("notes", fields{"title": "quotes", "projectId": clinic})
		if deleted {
			if response := l.send("DELETE", "/v1/projects/"+clinic, "", nil); response.Code != 204 {
				t.Fatal(response.Code, response.Body)
			}
		} else {
			l.changeTask(task, fields{"projectId": ""})
			answer[store.Note](l, l.send("PATCH", "/v1/notes/"+note, "", fields{"projectId": ""}), 200)
		}
		if got := l.task(task); got.ProjectID != nil || got.Area != "work" {
			t.Errorf("deleted %v: task is in %v, %s", deleted, got.ProjectID, got.Area)
		}
		if got := answer[store.Note](l, l.send("GET", "/v1/notes/"+note, "", nil), 200); got.ProjectID != nil || got.Area != "work" {
			t.Errorf("deleted %v: note is in %v, %s", deleted, got.ProjectID, got.Area)
		}
		if got := l.changeTask(task, fields{"area": "personal"}); got.Area != "personal" {
			t.Errorf("moved to personal by hand, it is %s", got.Area)
		}
	}
}

func TestTheNextRepeatIsInTheSameSpace(t *testing.T) {
	l := newLedger(t)
	id := l.plan("tasks", fields{"title": "timesheet", "area": "work", "dueDate": "2027-01-08", "repeats": "weekly"})
	l.changeTask(id, fields{"status": "done"})
	open := l.openTasks()
	if len(open) != 1 || open[0].Area != "work" {
		t.Errorf("%+v", open)
	}
}

// The first three are the main ones, so the order is the person's: neither a
// due date nor finishing one may move another up.
func TestTodayKeepsTheOrderTasksWereChosenIn(t *testing.T) {
	l := newLedger(t)
	now := dashboardAsOf(time.Now()).Format(time.DateOnly)
	dated := l.plan("tasks", fields{"title": "dated", "dueDate": now})
	first := l.plan("tasks", fields{"title": "first", "focusDate": now})
	l.plan("tasks", fields{"title": "second", "focusDate": now})
	l.changeTask(dated, fields{"focusDate": now})
	l.changeTask(first, fields{"status": "done"})
	if got := focusTitles(l.todayIn("")); got != "first second dated" {
		t.Errorf("order = %q", got)
	}
	l.changeTask(dated, fields{"first": true})
	if got := focusTitles(l.todayIn("")); got != "dated first second" {
		t.Errorf("after putting one first = %q", got)
	}
}
