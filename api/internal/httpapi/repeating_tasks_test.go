package httpapi

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/dalitsokasonde/expense-tracker/api/internal/config"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

func (l *ledger) openTasks() []store.Task {
	l.t.Helper()
	return answer[struct{ Tasks []store.Task }](l, l.send("GET", "/v1/tasks?status=open", "", nil), http.StatusOK).Tasks
}

func (l *ledger) task(id string) store.TaskDetail {
	l.t.Helper()
	return answer[store.TaskDetail](l, l.send("GET", "/v1/tasks/"+id, "", nil), http.StatusOK)
}

func (l *ledger) changeTask(id string, body fields) store.TaskDetail {
	l.t.Helper()
	return answer[store.TaskDetail](l, l.send("PATCH", "/v1/tasks/"+id, "", body), http.StatusOK)
}

var report = fields{"title": "Report", "details": "To Mary", "dueDate": "2027-01-08", "repeats": "weekly", "remindDays": 1}

func TestFinishingARepeatingTaskAddsTheNextOneOnce(t *testing.T) {
	l := newLedger(t)
	l.on("2027-01-11")
	project := l.plan("projects", fields{"name": "Work", "area": "work"})
	body := fields{"projectId": project}
	for name, value := range report {
		body[name] = value
	}
	id := l.plan("tasks", body)
	for _, title := range []string{"first", "second", "third"} {
		l.changeTask(l.plan("tasks", fields{"title": title, "parentId": id}), fields{"status": "done"})
	}

	done := l.changeTask(id, fields{"status": "done"})
	if done.NextDue == nil || *done.NextDue != "2027-01-15" {
		t.Fatalf("finished on the Monday after, the next is due %v", done.NextDue)
	}
	// Ticked on another device too, and then corrected.
	l.changeTask(id, fields{"status": "done"})
	l.changeTask(id, fields{"details": "To Mary and John"})
	open := l.openTasks()
	if len(open) != 1 {
		t.Fatalf("%d open tasks, want 1", len(open))
	}
	next := l.task(open[0].ID)
	if next.Title != "Report" || next.Details != "To Mary" || *next.ProjectID != project || *next.Repeats != "weekly" || *next.RemindDays != 1 || next.FocusDate != nil {
		t.Errorf("the next one: %+v", next.Task)
	}
	var steps []string
	for _, step := range next.Subtasks {
		steps = append(steps, step.Title+" "+step.Status)
	}
	if got := strings.Join(steps, ", "); got != "first todo, second todo, third todo" {
		t.Errorf("its subtasks: %s", got)
	}
}

func TestUntickingARepeatingTaskTakesTheNextOneBack(t *testing.T) {
	l := newLedger(t)
	l.on("2027-01-08")
	id := l.plan("tasks", report)
	l.plan("tasks", fields{"title": "step", "parentId": id})
	// On the board, finishing it is a move.
	for range 2 {
		if moved := answer[store.TaskDetail](l, l.send("POST", "/v1/tasks/"+id+"/move", "", fields{"status": "done"}), http.StatusOK); moved.NextDue == nil {
			t.Fatal("moved to Done, no next one was added")
		}
		if back := l.changeTask(id, fields{"status": "todo"}); back.NextDue != nil || back.Repeats == nil {
			t.Errorf("taken back: %+v", back.Task)
		}
		if open := l.openTasks(); len(open) != 1 || open[0].ID != id {
			t.Errorf("open: %+v", open)
		}
	}

	// Once the next one has been worked on it is kept, and only it repeats.
	l.changeTask(id, fields{"status": "done"})
	next := l.openTasks()[0].ID
	l.changeTask(l.task(next).Subtasks[0].ID, fields{"status": "done"})
	if back := l.changeTask(id, fields{"status": "todo"}); back.Repeats != nil {
		t.Errorf("both repeat: %+v", back.Task)
	}
	l.changeTask(id, fields{"status": "done"})
	if open := l.openTasks(); len(open) != 1 || open[0].ID != next {
		t.Errorf("open: %+v", open)
	}
}

func TestDeletingTheNextOneEndsTheSchedule(t *testing.T) {
	l := newLedger(t)
	l.on("2027-01-08")
	id := l.plan("tasks", report)
	l.changeTask(id, fields{"status": "done"})
	if response := l.send("DELETE", "/v1/tasks/"+l.openTasks()[0].ID, "", nil); response.Code != http.StatusNoContent {
		t.Fatal(response.Code, response.Body)
	}
	l.changeTask(id, fields{"title": "Weekly report"})
	if open := l.openTasks(); len(open) != 0 {
		t.Errorf("it came back: %+v", open)
	}
}

func TestAScheduleNeedsADueDateAndStartsAgainFromANewOne(t *testing.T) {
	l := newLedger(t)
	l.on("2027-01-08")
	plain := l.plan("tasks", fields{"title": "Plain"})
	parent := l.plan("tasks", fields{"title": "Parent", "dueDate": "2027-01-31", "repeats": "monthly", "remindDays": 0})
	step := l.plan("tasks", fields{"title": "Step", "parentId": parent, "dueDate": "2027-01-31"})
	for name, refused := range map[string]struct {
		id   string
		body fields
	}{
		"no date": {plain, fields{"repeats": "weekly"}}, "no date to remind of": {plain, fields{"remindDays": 1}},
		"a subtask": {step, fields{"repeats": "weekly"}}, "unknown": {parent, fields{"repeats": "hourly"}}, "other days": {parent, fields{"remindDays": 2}},
	} {
		if response := l.send("PATCH", "/v1/tasks/"+refused.id, "", refused.body); response.Code != http.StatusBadRequest {
			t.Errorf("%s: %d %s", name, response.Code, response.Body)
		}
	}
	// An older copy of the app says nothing of repeating, which changes nothing.
	if task := l.changeTask(parent, fields{"dueDate": "2027-01-31", "title": "Rent"}); *task.Repeats != "monthly" || *task.RepeatsFrom != "2027-01-31" || *task.RemindDays != 0 {
		t.Errorf("renamed: %+v", task.Task)
	}
	if task := l.changeTask(parent, fields{"dueDate": "2027-01-20"}); *task.RepeatsFrom != "2027-01-20" {
		t.Errorf("a new date: %+v", task.Task)
	}
	if task := l.changeTask(parent, fields{"repeats": "", "remindDays": -1}); task.Repeats != nil || task.RepeatsFrom != nil || task.RemindDays != nil {
		t.Errorf("stopped: %+v", task.Task)
	}
	l.changeTask(parent, fields{"repeats": "monthly", "remindDays": 7})
	if task := l.changeTask(parent, fields{"dueDate": ""}); task.Repeats != nil || task.RemindDays != nil {
		t.Errorf("without a date: %+v", task.Task)
	}
}

func TestTaskRemindersAreOneEmailOnTheDaysChosen(t *testing.T) {
	l := newLedger(t)
	l.on("2027-01-04")
	ctx := context.Background()
	if _, err := l.db.Exec(ctx, `update tasks set remind_days = null`); err != nil {
		t.Fatal(err)
	}
	server := NewServer(config.Config{AppPublicURL: "https://app.example.test"}, l.db)
	post := &failingOnce{}
	server.mailer.sender = post
	at := func(day string, hour, want int) {
		t.Helper()
		server.runTaskReminderPass(ctx, lusakaHour(day, hour))
		if len(post.sent) != want {
			t.Fatalf("%s at %d: %d emails, want %d", day, hour, len(post.sent), want)
		}
	}
	id := l.plan("tasks", report)
	l.plan("tasks", fields{"title": "Not asked about", "dueDate": "2027-01-07"})
	l.plan("tasks", fields{"title": "Papers", "dueDate": "2027-01-07", "remindDays": 3})
	waiting := l.plan("projects", fields{"name": "Later", "area": "work", "status": "on_hold"})
	l.plan("tasks", fields{"title": "On hold", "dueDate": "2027-01-07", "remindDays": 0, "projectId": waiting})

	at("2027-01-04", 6, 0)
	at("2027-01-04", 7, 0) // The mail server is down, so it is tried again.
	at("2027-01-04", 8, 1)
	at("2027-01-05", 8, 1)
	at("2027-01-07", 7, 2)
	at("2027-01-07", 9, 2)
	if got := post.sent[0].Subject; got != "Papers is due Thursday 7 January" {
		t.Errorf("subject: %q", got)
	}
	text := post.sent[1].Text
	for _, want := range []string{"2 tasks to do", "Report", "Due tomorrow, Friday 8 January", "Papers", "Due today", "https://app.example.test/tasks"} {
		if !strings.Contains(text, want) {
			t.Errorf("the email does not contain %q:\n%s", want, text)
		}
	}
	if strings.Contains(text, "On hold") || strings.Contains(text, "Not asked") {
		t.Errorf("the email has a task nobody asked about:\n%s", text)
	}
	// Finished, it is the next one's turn.
	l.changeTask(id, fields{"status": "done"})
	at("2027-01-08", 7, 2)
	at("2027-01-14", 7, 3)
}

func TestALongTitleFitsASubject(t *testing.T) {
	if got := shortTitle(strings.Repeat("word\n", 40)); strings.Contains(got, "\n") || len([]rune(got)) > 80 {
		t.Errorf("%q", got)
	}
}
