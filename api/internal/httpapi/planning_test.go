package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/auth"
	"github.com/dalitsokasonde/expense-tracker/api/internal/config"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
	"github.com/jackc/pgx/v5"
)

type fields = map[string]any

func answer[T any](l *ledger, response *httptest.ResponseRecorder, want int) T {
	l.t.Helper()
	var result T
	if response.Code != want {
		l.t.Fatalf("status = %d, want %d: %s", response.Code, want, response.Body)
	}
	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
		l.t.Fatalf("%v: %s", err, response.Body)
	}
	return result
}

func (l *ledger) plan(kind string, body fields) string {
	l.t.Helper()
	return l.id(l.send("POST", "/v1/"+kind, "", body), http.StatusCreated)
}

func (l *ledger) taskTitles(query string) string {
	l.t.Helper()
	var titles []string
	for _, task := range answer[struct{ Tasks []store.Task }](l, l.send("GET", "/v1/tasks?"+query, "", nil), http.StatusOK).Tasks {
		titles = append(titles, task.Title)
	}
	return strings.Join(titles, " ")
}

func TestPlanningBelongsToOnePerson(t *testing.T) {
	owner, other := newLedger(t), newLedger(t)
	project := owner.plan("projects", fields{"name": "House"})
	task := owner.plan("tasks", fields{"title": "Buy cement", "projectId": project, "focusDate": dashboardAsOf(time.Now()).Format(time.DateOnly)})
	note := owner.plan("notes", fields{"title": "Quotes", "body": "K185 a pocket"})

	for _, request := range []struct {
		method, path string
		body         fields
		want         int
	}{
		{"GET", "/v1/projects/" + project, nil, 404},
		{"PATCH", "/v1/projects/" + project, fields{"name": "Mine"}, 404},
		{"DELETE", "/v1/projects/" + project, nil, 404},
		{"GET", "/v1/tasks/" + task, nil, 404},
		{"PATCH", "/v1/tasks/" + task, fields{"title": "Mine"}, 404},
		{"POST", "/v1/tasks/" + task + "/move", fields{"status": "done"}, 404},
		{"DELETE", "/v1/tasks/" + task, nil, 404},
		{"GET", "/v1/notes/" + note, nil, 404},
		{"PATCH", "/v1/notes/" + note, fields{"title": "Mine", "version": 1}, 404},
		{"DELETE", "/v1/notes/" + note, nil, 404},
		{"POST", "/v1/tasks", fields{"title": "Into theirs", "projectId": project}, 400},
		{"POST", "/v1/tasks", fields{"title": "Under theirs", "parentId": task}, 400},
		{"POST", "/v1/notes", fields{"title": "Into theirs", "projectId": project}, 400},
	} {
		if response := other.send(request.method, request.path, "", request.body); response.Code != request.want {
			t.Errorf("%s %s = %d, want %d: %s", request.method, request.path, response.Code, request.want, response.Body)
		}
	}
	// Moving their own things into somebody else's project.
	for kind, body := range map[string]fields{"tasks": {"title": "Own"}, "notes": {"title": "Own"}} {
		if response := other.send("PATCH", "/v1/"+kind+"/"+other.plan(kind, body), "", fields{"projectId": project}); response.Code != 400 {
			t.Errorf("moved %s into another person's project: %d", kind, response.Code)
		}
	}
	for _, path := range []string{"/v1/projects", "/v1/tasks", "/v1/tasks?projectId=" + project, "/v1/notes", "/v1/notes?q=cement", "/v1/today"} {
		if body := other.send("GET", path, "", nil).Body.String(); strings.Contains(body, "House") || strings.Contains(body, "cement") || strings.Contains(body, "Quotes") {
			t.Errorf("%s shows another person's plans: %s", path, body)
		}
	}
	if today := answer[store.Today](owner, owner.send("GET", "/v1/today", "", nil), 200); len(today.Focus) != 1 || len(today.Projects) != 1 || len(today.Notes) != 1 {
		t.Errorf("the owner's own day is incomplete: %+v", today)
	}
}

func TestPlanningNeedsAMemberSignedIn(t *testing.T) {
	l := newLedger(t)
	if _, err := l.db.Exec(context.Background(), `update users set role = 'system_admin' where id = $1`, l.userID); err != nil {
		t.Fatal(err)
	}
	admin, err := auth.IssueToken("test-only", l.userID, "system_admin")
	if err != nil {
		t.Fatal(err)
	}
	for token, want := range map[string]int{admin: http.StatusForbidden, "": http.StatusUnauthorized} {
		l.token = token
		for _, path := range []string{"/v1/today", "/v1/projects", "/v1/tasks", "/v1/notes"} {
			if response := l.send("GET", path, "", nil); response.Code != want {
				t.Errorf("%s = %d, want %d", path, response.Code, want)
			}
		}
	}
}

func TestASubtaskFollowsItsTask(t *testing.T) {
	l := newLedger(t)
	house, work := l.plan("projects", fields{"name": "House"}), l.plan("projects", fields{"name": "Work", "area": "work"})
	task := l.plan("tasks", fields{"title": "Roof", "projectId": house})
	step := l.plan("tasks", fields{"title": "Measure", "parentId": task, "status": "done"})
	l.plan("tasks", fields{"title": "Order sheets", "parentId": task})

	for name, body := range map[string]fields{
		"a step of a step":     {"title": "x", "parentId": step},
		"a project of its own": {"title": "x", "parentId": task, "projectId": work},
		"a task that is gone":  {"title": "x", "parentId": "00000000-0000-0000-0000-000000000000"},
	} {
		if response := l.send("POST", "/v1/tasks", "", body); response.Code != 400 {
			t.Errorf("%s: %d %s", name, response.Code, response.Body)
		}
	}
	if changed := answer[store.TaskDetail](l, l.send("PATCH", "/v1/tasks/"+task, "", fields{"projectId": work}), 200); len(changed.Subtasks) != 2 {
		t.Errorf("a change answered without the steps: %+v", changed)
	}
	moved := answer[store.Task](l, l.send("GET", "/v1/tasks/"+step, "", nil), 200)
	if moved.ProjectName == nil || *moved.ProjectName != "Work" || moved.ParentTitle == nil || *moved.ParentTitle != "Roof" {
		t.Errorf("the step did not follow its task: %+v", moved)
	}
	whole := answer[store.TaskDetail](l, l.send("GET", "/v1/tasks/"+task, "", nil), 200)
	if whole.SubtaskCount != 2 || whole.DoneSubtaskCount != 1 || len(whole.Subtasks) != 2 {
		t.Errorf("steps = %+v", whole)
	}
	if titles := l.taskTitles(""); titles != "Roof" {
		t.Errorf("steps are listed as tasks: %s", titles)
	}
	if project := answer[store.Project](l, l.send("GET", "/v1/projects/"+work, "", nil), 200); project.OpenTaskCount != 1 || project.DoneTaskCount != 0 {
		t.Errorf("steps are counted as tasks: %+v", project)
	}
	if response := l.send("DELETE", "/v1/tasks/"+task, "", nil); response.Code != 204 {
		t.Fatal(response.Code)
	}
	if response := l.send("GET", "/v1/tasks/"+step, "", nil); response.Code != 404 {
		t.Errorf("a step outlived its task: %d", response.Code)
	}
}

func TestDeletingAProjectKeepsWhatWasInIt(t *testing.T) {
	l := newLedger(t)
	project := l.plan("projects", fields{"name": "House"})
	task, note := l.plan("tasks", fields{"title": "Roof", "projectId": project}), l.plan("notes", fields{"body": "Blue sheets", "projectId": project})
	if response := l.send("DELETE", "/v1/projects/"+project, "", nil); response.Code != 204 {
		t.Fatal(response.Code, response.Body)
	}
	if got := answer[store.Task](l, l.send("GET", "/v1/tasks/"+task, "", nil), 200); got.ProjectID != nil {
		t.Errorf("task: %+v", got)
	}
	if got := answer[store.Note](l, l.send("GET", "/v1/notes/"+note, "", nil), 200); got.ProjectID != nil || got.Body != "Blue sheets" {
		t.Errorf("note: %+v", got)
	}
	if titles := l.taskTitles("projectId=none"); titles != "Roof" {
		t.Errorf("tasks without a project = %q", titles)
	}
}

// A lost reply makes the app send the same thing again.
func TestAPlanSentAgainIsSavedOnce(t *testing.T) {
	l := newLedger(t)
	many := int(l.db.Config().MaxConns) * 3
	for kind, field := range map[string]string{"projects": "name", "tasks": "title", "notes": "title"} {
		key, body := "key-"+kind, fields{field: " House "}
		answers := make(chan string, many)
		for range many {
			go func() {
				var saved struct{ ID string }
				response := l.send("POST", "/v1/"+kind, key, body)
				_ = json.Unmarshal(response.Body.Bytes(), &saved)
				answers <- fmt.Sprint(response.Code, " ", saved.ID)
			}()
		}
		different := map[string]bool{}
		for range many {
			select {
			case got := <-answers:
				different[got] = true
			case <-time.After(10 * time.Second):
				t.Fatal("repeats are waiting for one another")
			}
		}
		if len(different) != 1 {
			t.Fatalf("%s: saved as %v", kind, different)
		}
		var id string
		for got := range different {
			if id = strings.TrimPrefix(got, "201 "); len(id) != 36 {
				t.Fatalf("%s: %s", kind, got)
			}
		}
		if response := l.send("POST", "/v1/"+kind, key, fields{field: "Another"}); response.Code != http.StatusConflict {
			t.Errorf("%s: a different one under the same key = %d", kind, response.Code)
		}
		// Deleted, it is neither brought back nor described.
		if response := l.send("DELETE", "/v1/"+kind+"/"+id, "", nil); response.Code != 204 {
			t.Fatal(response.Code)
		}
		if response := l.send("POST", "/v1/"+kind, key, body); response.Code != http.StatusNotFound {
			t.Errorf("%s: repeated after deleting it = %d %s", kind, response.Code, response.Body)
		}
	}
	var kept int
	if err := l.db.QueryRow(context.Background(), `select count(*) from idempotency_keys where user_id = $1 and response_json::text like '%House%'`, l.userID).Scan(&kept); err != nil || kept != 0 {
		t.Errorf("%d deleted things can still be read from their keys (%v)", kept, err)
	}
	l.id(l.send("POST", "/v1/tasks", "shared", fields{"title": "Same"}), 201)
	if response := l.send("POST", "/v1/notes", "shared", fields{"title": "Same"}); response.Code != http.StatusConflict {
		t.Errorf("a note was answered with a task: %d %s", response.Code, response.Body)
	}
}

func TestTheBoardKeepsTheOrderItWasGiven(t *testing.T) {
	l := newLedger(t)
	project := l.plan("projects", fields{"name": "House"})
	ids := map[string]string{}
	for _, title := range []string{"a", "b", "c", "d"} {
		ids[title] = l.plan("tasks", fields{"title": title, "projectId": project})
	}
	other := l.plan("projects", fields{"name": "Work"})
	elsewhere := l.plan("tasks", fields{"title": "elsewhere", "projectId": other})
	move := func(title, status, before string) store.Task {
		t.Helper()
		return answer[store.Task](l, l.send("POST", "/v1/tasks/"+ids[title]+"/move", "", fields{"status": status, "beforeId": before}), 200)
	}
	check := func(status, want string) {
		t.Helper()
		if got := l.taskTitles("projectId=" + project + "&status=" + status); got != want {
			t.Errorf("%s = %q, want %q", status, got, want)
		}
	}
	check("todo", "a b c d")
	move("a", "todo", ids["a"])
	check("todo", "a b c d")
	move("d", "todo", ids["b"])
	check("todo", "a d b c")
	move("a", "todo", "")
	check("todo", "d b c a")
	move("b", "doing", "")
	move("c", "doing", ids["b"])
	check("todo", "d a")
	check("doing", "c b")
	// Named, but no longer in that column.
	move("d", "doing", ids["a"])
	check("doing", "c b d")

	if done := move("b", "done", ""); done.CompletedAt == nil {
		t.Error("done without a time")
	}
	move("c", "done", ids["b"])
	check("done", "c b")
	finished := answer[store.Task](l, l.send("GET", "/v1/tasks/"+ids["b"], "", nil), 200)
	if again := move("b", "done", ""); !again.CompletedAt.Equal(*finished.CompletedAt) {
		t.Error("dropped where it was, it was finished again")
	}
	if back := move("b", "todo", ""); back.CompletedAt != nil {
		t.Error("reopened but still finished")
	}
	check("todo", "a b")
	check("open", "d a b")
	// Changed from its own page, it joins the end.
	answer[store.Task](l, l.send("PATCH", "/v1/tasks/"+ids["d"], "", fields{"status": "todo"}), 200)
	check("todo", "a b d")

	// Even one that was first where it came from.
	answer[store.Task](l, l.send("POST", "/v1/tasks/"+elsewhere+"/move", "", fields{"status": "todo", "beforeId": ids["a"]}), 200)
	answer[store.Task](l, l.send("PATCH", "/v1/tasks/"+elsewhere, "", fields{"projectId": project}), 200)
	check("todo", "a b d elsewhere")
	// Saved without changing either, it stays put.
	answer[store.Task](l, l.send("PATCH", "/v1/tasks/"+ids["a"], "", fields{"projectId": project, "status": "todo"}), 200)
	check("todo", "a b d elsewhere")

	step := l.plan("tasks", fields{"title": "step", "parentId": ids["a"]})
	if response := l.send("POST", "/v1/tasks/"+step+"/move", "", fields{"status": "done"}); response.Code != 400 {
		t.Errorf("a step was put on the board: %d", response.Code)
	}
}

func TestATaskJoinsTheEndOfTheColumnItsStatusPutsItIn(t *testing.T) {
	l := newLedger(t)
	first := l.plan("tasks", fields{"title": "first"})
	for _, title := range []string{"a", "b"} {
		l.plan("tasks", fields{"title": title, "status": "doing"})
	}
	answer[store.Task](l, l.send("PATCH", "/v1/tasks/"+first, "", fields{"status": "doing"}), 200)
	if got := l.taskTitles("status=doing"); got != "a b first" {
		t.Errorf("doing = %q", got)
	}
}

func TestEachProjectHasItsOwnOrder(t *testing.T) {
	l := newLedger(t)
	other, project := l.plan("projects", fields{"name": "Other"}), l.plan("projects", fields{"name": "House"})
	theirs := l.plan("tasks", fields{"title": "theirs", "projectId": other})
	l.plan("tasks", fields{"title": "a", "projectId": project})
	b := l.plan("tasks", fields{"title": "b", "projectId": project})
	answer[store.Task](l, l.send("POST", "/v1/tasks/"+b+"/move", "", fields{"status": "todo", "beforeId": theirs}), 200)
	if got := l.taskTitles("projectId=" + project); got != "a b" {
		t.Errorf("placed before a task in another project: %q", got)
	}
}

// Two moves renumber the same column, each touching the other's rows. Unless they
// take turns, they undo one another or lock each other out.
func TestMovesAtTheSameTimeLoseNothing(t *testing.T) {
	l := newLedger(t)
	const tasks, moves = 30, 200
	var ids []string
	for i := range tasks {
		ids = append(ids, l.plan("tasks", fields{"title": fmt.Sprint(i)}))
	}
	done := make(chan int, moves)
	for i := range moves {
		go func() {
			task := "/v1/tasks/" + ids[i*7%tasks]
			if i%10 == 0 {
				done <- l.send("PATCH", task, "", fields{"status": []string{"todo", "doing"}[i%20/10]}).Code
				return
			}
			done <- l.send("POST", task+"/move", "", fields{"status": "todo", "beforeId": ids[i*11%tasks]}).Code
		}()
	}
	failed := 0
	for range moves {
		if <-done != 200 {
			failed++
		}
	}
	if failed > 0 {
		t.Errorf("%d of %d moves failed", failed, moves)
	}
	if titles := l.taskTitles("status=open"); len(strings.Fields(titles)) != tasks {
		t.Errorf("left with %q", titles)
	}
}

func TestOnlyWhatIsSentChanges(t *testing.T) {
	l := newLedger(t)
	project := l.plan("projects", fields{"name": "House", "area": "work", "description": "Two rooms", "dueDate": "2027-03-01"})
	task := l.plan("tasks", fields{"title": "Roof", "details": "Blue", "projectId": project, "dueDate": "2027-01-10", "focusDate": "2027-01-02"})

	got := answer[store.Task](l, l.send("PATCH", "/v1/tasks/"+task, "", fields{"title": "New roof"}), 200)
	if got.Title != "New roof" || got.Details != "Blue" || got.ProjectID == nil || *got.DueDate != "2027-01-10" || *got.FocusDate != "2027-01-02" || got.Status != "todo" {
		t.Errorf("%+v", got)
	}
	got = answer[store.Task](l, l.send("PATCH", "/v1/tasks/"+task, "", fields{"details": "", "projectId": "", "dueDate": "", "focusDate": ""}), 200)
	if got.Title != "New roof" || got.Details != "" || got.ProjectID != nil || got.DueDate != nil || got.FocusDate != nil {
		t.Errorf("not cleared: %+v", got)
	}
	for _, nothing := range []any{nil, ""} {
		answer[store.Task](l, l.send("PATCH", "/v1/tasks/"+task, "", fields{"projectId": project, "dueDate": "2027-01-10", "focusDate": "2027-01-02"}), 200)
		got = answer[store.Task](l, l.send("PATCH", "/v1/tasks/"+task, "", fields{"projectId": nothing, "dueDate": nothing, "focusDate": nothing}), 200)
		if got.ProjectID != nil || got.DueDate != nil || got.FocusDate != nil {
			t.Errorf("%#v did not clear them: %+v", nothing, got)
		}
	}
	changed := answer[store.Project](l, l.send("PATCH", "/v1/projects/"+project, "", fields{"status": "done"}), 200)
	if changed.Name != "House" || changed.Area != "work" || changed.Description != "Two rooms" || *changed.DueDate != "2027-03-01" || changed.Status != "done" {
		t.Errorf("%+v", changed)
	}
	// Finishing it twice does not move the time it was finished.
	first := answer[store.Task](l, l.send("PATCH", "/v1/tasks/"+task, "", fields{"status": "done"}), 200)
	again := answer[store.Task](l, l.send("PATCH", "/v1/tasks/"+task, "", fields{"status": "done", "title": "Roof"}), 200)
	if first.CompletedAt == nil || again.CompletedAt == nil || !first.CompletedAt.Equal(*again.CompletedAt) {
		t.Errorf("finished at %v, then %v", first.CompletedAt, again.CompletedAt)
	}
}

func TestATaskEditedElsewhereIsNotOverwritten(t *testing.T) {
	l := newLedger(t)
	id := l.plan("tasks", fields{"title": " Buy paper ", "details": "A4"})
	path := "/v1/tasks/" + id
	// The space after a word being typed is part of what was typed.
	if got := answer[store.Task](l, l.send("PATCH", path, "", fields{"title": "Buy ", "typedOver": fields{"title": "Buy paper"}}), 200); got.Title != "Buy " {
		t.Errorf("title = %q", got.Title)
	}
	for _, stale := range []fields{
		{"title": "From the bus", "typedOver": fields{"title": "Buy paper"}},
		{"title": "From the bus", "details": "A5", "typedOver": fields{"title": "Buy ", "details": "A3"}},
	} {
		if response := l.send("PATCH", path, "", stale); response.Code != 409 {
			t.Errorf("%v = %d", stale, response.Code)
		}
	}
	if got := answer[store.Task](l, l.send("GET", path, "", nil), 200); got.Title != "Buy " || got.Details != "A4" {
		t.Errorf("a refused edit was saved: %+v", got)
	}
	// Nobody else's words are at stake, or the task is not there to change.
	answer[store.Task](l, l.send("PATCH", path, "", fields{"details": "A5", "typedOver": fields{"details": "A4"}}), 200)
	l.send("DELETE", path, "", nil)
	if response := l.send("PATCH", path, "", fields{"details": "A6", "typedOver": fields{"details": "A5"}}); response.Code != 404 {
		t.Errorf("a deleted task = %d", response.Code)
	}
	if response := l.send("PATCH", "/v1/tasks/"+l.plan("tasks", fields{"title": "x"}), "", fields{"title": "  "}); response.Code != 400 {
		t.Errorf("a blank title = %d", response.Code)
	}
}

func TestANoteEditedElsewhereIsNotOverwritten(t *testing.T) {
	l := newLedger(t)
	id := l.plan("notes", fields{"title": "Quotes", "body": "K185"})
	path := "/v1/notes/" + id
	opened := answer[store.Note](l, l.send("GET", path, "", nil), 200)
	// Pinned from the list meanwhile, which is not an edit.
	answer[store.Note](l, l.send("PATCH", path, "", fields{"pinned": true}), 200)
	phone := answer[store.Note](l, l.send("PATCH", path, "", fields{"body": "K190", "version": opened.Version}), 200)
	if response := l.send("PATCH", path, "", fields{"body": "K170", "version": opened.Version}); response.Code != http.StatusConflict {
		t.Errorf("the older copy replaced it: %d", response.Code)
	}
	saved := answer[store.Note](l, l.send("PATCH", path, "", fields{"body": "K170", "version": phone.Version}), 200)
	if saved.Body != "K170" || !saved.Pinned {
		t.Errorf("%+v", saved)
	}
	if response := l.send("PATCH", path, "", fields{"title": "", "body": " \n", "version": saved.Version}); response.Code != 400 {
		t.Errorf("emptied: %d", response.Code)
	}
	if unpinned := answer[store.Note](l, l.send("PATCH", path, "", fields{"pinned": false, "version": opened.Version}), 200); unpinned.Pinned || unpinned.Version != saved.Version {
		t.Errorf("unpinned from an old copy: %+v", unpinned)
	}
	if response := l.send("PATCH", path, "", fields{"body": "K1", "version": 3_000_000_000}); response.Code != 400 {
		t.Errorf("a version there cannot be: %d", response.Code)
	}
	if response := l.send("PATCH", path, "", fields{"body": "K1"}); response.Code != 400 {
		t.Errorf("changed without saying from which version: %d", response.Code)
	}
}

func TestNotesAreListedShortAndFoundWhole(t *testing.T) {
	l := newLedger(t)
	l.plan("notes", fields{"title": "Long", "body": strings.Repeat("é", 400) + " Mansa 100%_"})
	l.plan("notes", fields{"title": "Kept", "body": "short", "pinned": true})
	l.plan("notes", fields{"title": "Newest", "body": "short"})
	list := func(query string) (titles string, notes []store.NoteSummary) {
		t.Helper()
		notes = answer[struct{ Notes []store.NoteSummary }](l, l.send("GET", "/v1/notes?"+query, "", nil), 200).Notes
		for _, note := range notes {
			titles += note.Title + " "
		}
		return titles, notes
	}
	titles, notes := list("")
	if titles != "Kept Newest Long " || notes[0].Shortened || !notes[2].Shortened || notes[2].Preview != strings.Repeat("é", 280) {
		t.Errorf("%s %+v", titles, notes)
	}
	if raw := l.send("GET", "/v1/notes", "", nil).Body.String(); strings.Contains(raw, `"body"`) || strings.Contains(raw, `"version"`) {
		t.Error("a list row could be saved back over the whole note")
	}
	for query, want := range map[string]string{"mansa": "Long ", "100%_": "Long ", "%": "Long ", "KEPT": "Kept ", "nothing": ""} {
		if got, _ := list("q=" + url.QueryEscape(query)); got != want {
			t.Errorf("%q found %q, want %q", query, got, want)
		}
	}
}

func TestTodayShowsWhatNeedsAttention(t *testing.T) {
	l := newLedger(t)
	now := dashboardAsOf(time.Now())
	day := func(offset int) string { return now.AddDate(0, 0, offset).Format(time.DateOnly) }
	away := l.plan("projects", fields{"name": "Put away", "status": "archived"})
	l.plan("tasks", fields{"title": "hidden", "projectId": away, "dueDate": day(0)})
	finished := l.plan("tasks", fields{"title": "finished", "status": "done", "dueDate": day(0)})
	l.plan("tasks", fields{"title": "step of finished", "parentId": finished, "dueDate": day(-1)})
	l.plan("tasks", fields{"title": "later", "dueDate": day(3)})
	trip := l.plan("tasks", fields{"title": "trip", "focusDate": day(-2)})
	l.plan("tasks", fields{"title": "book bus", "parentId": trip, "dueDate": day(0)})
	l.plan("tasks", fields{"title": "rent", "dueDate": day(-1)})
	l.plan("tasks", fields{"title": "write", "focusDate": day(0)})
	l.plan("tasks", fields{"title": "called", "focusDate": day(0), "status": "done"})

	today := answer[store.Today](l, l.send("GET", "/v1/today", "", nil), 200)
	for list, want := range map[string]struct {
		tasks []store.Task
		want  string
	}{
		"focus": {today.Focus, "write called"}, "overdue": {today.Overdue, "rent"}, "due": {today.DueToday, "book bus"}, "earlier": {today.Earlier, "trip"},
	} {
		var titles []string
		for _, task := range want.tasks {
			titles = append(titles, task.Title)
		}
		if strings.Join(titles, " ") != want.want {
			t.Errorf("%s = %q, want %q", list, titles, want.want)
		}
	}
	if today.Date != day(0) || len(today.Projects) != 0 {
		t.Errorf("%s %+v", today.Date, today.Projects)
	}
}

func TestPlansThatCannotBeSavedSayWhy(t *testing.T) {
	l := newLedger(t)
	task := l.plan("tasks", fields{"title": "Roof"})
	for name, request := range map[string]struct {
		method, path string
		body         fields
		want         int
	}{
		"no name":           {"POST", "/v1/projects", fields{}, 400},
		"blank title":       {"POST", "/v1/tasks", fields{"title": "  "}, 400},
		"empty note":        {"POST", "/v1/notes", fields{"title": " "}, 400},
		"long title":        {"POST", "/v1/tasks", fields{"title": strings.Repeat("x", 301)}, 400},
		"zero byte":         {"POST", "/v1/notes", fields{"body": "a\x00b"}, 400},
		"no such day":       {"POST", "/v1/tasks", fields{"title": "x", "dueDate": "2026-02-30"}, 400},
		"no such status":    {"PATCH", "/v1/tasks/" + task, fields{"status": "maybe"}, 400},
		"year nought":       {"POST", "/v1/tasks", fields{"title": "x", "dueDate": "0000-01-01"}, 400},
		"nothing to see":    {"POST", "/v1/tasks", fields{"title": "\u200b\u2060"}, 400},
		"nowhere to go":     {"PATCH", "/v1/tasks/" + task, fields{"projectId": "house"}, 400},
		"bad search":        {"GET", "/v1/notes?q=%ff", nil, 400},
		"bad project":       {"GET", "/v1/notes?projectId=%ff", nil, 400},
		"bad offset":        {"GET", "/v1/tasks?offset=-1", nil, 400},
		"no such area":      {"POST", "/v1/projects", fields{"name": "x", "area": "secret"}, 400},
		"not a project":     {"POST", "/v1/tasks", fields{"title": "x", "projectId": "house"}, 400},
		"another parent":    {"PATCH", "/v1/tasks/" + task, fields{"parentId": task}, 400},
		"unknown field":     {"PATCH", "/v1/tasks/" + task, fields{"userId": "x"}, 400},
		"not an id":         {"GET", "/v1/tasks/nonsense", nil, 404},
		"zero byte id":      {"GET", "/v1/notes/%00", nil, 404},
		"no such filter":    {"GET", "/v1/tasks?status=maybe", nil, 400},
		"no such limit":     {"GET", "/v1/tasks?limit=0", nil, 400},
		"filter by nothing": {"GET", "/v1/tasks?projectId=nonsense", nil, 400},
	} {
		if response := l.send(request.method, request.path, "", request.body); response.Code != request.want {
			t.Errorf("%s = %d, want %d: %s", name, response.Code, request.want, response.Body)
		}
	}
	if response := l.send("POST", "/v1/tasks", "\xff", fields{"title": "x"}); response.Code != 400 {
		t.Errorf("a key that is not text = %d", response.Code)
	}
}

func TestListsCanBeReadToTheEnd(t *testing.T) {
	l := newLedger(t)
	for i := range 5 {
		l.plan("tasks", fields{"title": fmt.Sprint(i)})
		l.plan("notes", fields{"title": fmt.Sprint(i)})
	}
	for _, kind := range []string{"tasks", "notes"} {
		seen := map[string]bool{}
		for offset, more := 0, true; more; offset += 2 {
			page := answer[map[string]any](l, l.send("GET", fmt.Sprintf("/v1/%s?limit=2&offset=%d", kind, offset), "", nil), 200)
			for _, item := range page[kind].([]any) {
				seen[item.(map[string]any)["title"].(string)] = true
			}
			if more = page["hasMore"].(bool); more != (offset < 4) {
				t.Fatalf("%s: more after %d = %v", kind, offset, more)
			}
		}
		if len(seen) != 5 {
			t.Errorf("%s: saw %v", kind, seen)
		}
	}
}

// What went wrong inside is for the log, never for the screen.
func TestAFailureInsideIsNotDescribed(t *testing.T) {
	response := httptest.NewRecorder()
	writePlanningError(response, httptest.NewRequest("GET", "/", nil), errors.New(`relation "tasks" does not exist`))
	if response.Code != 500 || strings.Contains(response.Body.String(), "tasks") {
		t.Errorf("%d %s", response.Code, response.Body)
	}
}

// In Lusaka the day changes two hours before it does in UTC.
func TestTodayIsTheDayInLusaka(t *testing.T) {
	l := newLedger(t)
	server := NewServer(config.Config{JWTSecret: "test-only", MaxBodyBytes: 1 << 20}, l.db)
	server.now = func() time.Time { return time.Date(2026, 12, 29, 22, 30, 0, 0, time.UTC) }
	l.handler = server.Handler()
	if today := answer[store.Today](l, l.send("GET", "/v1/today", "", nil), 200); today.Date != "2026-12-30" {
		t.Errorf("half past midnight on the 30th is still %s", today.Date)
	}
}

func TestTodayKeepsWhatWasChosenHoweverMuchIsOverdue(t *testing.T) {
	l := newLedger(t)
	l.plan("tasks", fields{"title": "chosen", "focusDate": dashboardAsOf(time.Now()).Format(time.DateOnly)})
	if _, err := l.db.Exec(context.Background(), `insert into tasks (user_id, title, due_date) select $1, 'old', '2020-01-01' from generate_series(1, 500)`, l.userID); err != nil {
		t.Fatal(err)
	}
	today := answer[store.Today](l, l.send("GET", "/v1/today", "", nil), 200)
	if len(today.Focus) != 1 || len(today.Overdue) != 499 || !today.HasMoreTasks {
		t.Errorf("%d chosen, %d overdue, more = %v", len(today.Focus), len(today.Overdue), today.HasMoreTasks)
	}
}

// Both change every task in the project, in orders of their own.
func TestDeletingAProjectWhileItsTasksMove(t *testing.T) {
	l := newLedger(t)
	for range 6 {
		project := l.plan("projects", fields{"name": "Big"})
		rows, err := l.db.Query(context.Background(), `
			insert into tasks (user_id, project_id, title, position) select $1, $2, 'x', 1000 - n from generate_series(1, 400) n returning id::text
		`, l.userID, project)
		if err != nil {
			t.Fatal(err)
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			t.Fatal(err)
		}
		codes := make(chan int, 9)
		for i := range 4 {
			go func() {
				codes <- l.send("POST", "/v1/tasks/"+ids[i]+"/move", "", fields{"status": "todo", "beforeId": ids[200+i]}).Code - 200
			}()
		}
		for i := range 4 {
			go func() {
				// Refused once the project has gone, but never by a deadlock.
				code := l.send("PATCH", "/v1/tasks/"+ids[300+i], "", fields{"projectId": project, "status": "doing"}).Code
				if code == 400 {
					code = 200
				}
				codes <- code - 200
			}()
		}
		go func() { codes <- l.send("DELETE", "/v1/projects/"+project, "", nil).Code - 204 }()
		for range 9 {
			if off := <-codes; off != 0 {
				t.Errorf("one of them failed, by %d", off)
			}
		}
	}
}

func TestAProjectSaysWhatComesNext(t *testing.T) {
	l := newLedger(t)
	trip := l.plan("projects", fields{"name": "Trip"})
	next := func() string {
		t.Helper()
		project := answer[store.Project](l, l.send("GET", "/v1/projects/"+trip, "", nil), 200)
		if project.NextTask == nil {
			return ""
		}
		return *project.NextTask
	}
	if got := next(); got != "" {
		t.Errorf("an empty project comes next with %q", got)
	}
	l.plan("tasks", fields{"title": "pack", "projectId": trip})
	l.plan("tasks", fields{"title": "pay", "projectId": trip, "dueDate": "2027-01-04"})
	visa := l.plan("tasks", fields{"title": "visa", "projectId": trip, "dueDate": "2027-01-02"})
	l.plan("tasks", fields{"title": "photo", "parentId": visa, "dueDate": "2026-01-01"})
	for _, want := range []string{"visa", "pay", "pack", ""} {
		if got := next(); got != want {
			t.Fatalf("next = %q, want %q", got, want)
		}
		if want != "" {
			for _, task := range answer[struct{ Tasks []store.Task }](l, l.send("GET", "/v1/tasks?projectId="+trip, "", nil), 200).Tasks {
				if task.Title == want {
					l.send("PATCH", "/v1/tasks/"+task.ID, "", fields{"status": "done"})
				}
			}
		}
	}
}

func TestAProjectOnHoldKeepsOutOfTheDay(t *testing.T) {
	l := newLedger(t)
	kitchen := l.plan("projects", fields{"name": "Kitchen", "area": "work"})
	l.plan("tasks", fields{"title": "tiler", "projectId": kitchen, "dueDate": "2020-01-01"})
	before := answer[store.Today](l, l.send("GET", "/v1/today", "", nil), 200)
	if len(before.Overdue) != 1 || before.Overdue[0].ProjectArea == nil || *before.Overdue[0].ProjectArea != "work" {
		t.Fatalf("overdue = %+v", before.Overdue)
	}
	answer[store.Project](l, l.send("PATCH", "/v1/projects/"+kitchen, "", fields{"status": "on_hold"}), 200)
	after := answer[store.Today](l, l.send("GET", "/v1/today", "", nil), 200)
	if len(after.Overdue) != 0 || len(after.Projects) != 0 {
		t.Errorf("still shown: %+v %+v", after.Overdue, after.Projects)
	}
	held := answer[struct{ Projects []store.Project }](l, l.send("GET", "/v1/projects?status=on_hold", "", nil), 200)
	if len(held.Projects) != 1 {
		t.Errorf("on hold = %+v", held.Projects)
	}
}

func TestTheFirstScreenIsKept(t *testing.T) {
	l := newLedger(t)
	settings := fields{"defaultCurrency": "ZMW", "theme": "light"}
	screen := func(method string, body any) string {
		t.Helper()
		return answer[store.UserPreferences](l, l.send(method, "/v1/user/preferences", "", body), 200).StartScreen
	}
	if got := screen("GET", nil); got != "today" {
		t.Errorf("at first %q", got)
	}
	settings["startScreen"] = "finance"
	if got := screen("PATCH", settings); got != "finance" {
		t.Errorf("chosen %q", got)
	}
	// An app from before this existed sends every other setting without it.
	delete(settings, "startScreen")
	if got := screen("PATCH", settings); got != "finance" {
		t.Errorf("after an older app saved: %q", got)
	}
	settings["startScreen"] = "elsewhere"
	if code := l.send("PATCH", "/v1/user/preferences", "", settings).Code; code != 400 {
		t.Errorf("a screen that does not exist: %d", code)
	}
}

func TestSpentTodayIsOnlyToday(t *testing.T) {
	l := newLedger(t)
	account := l.account("Airtel Money", "mobile_money", 100_000)
	now := dashboardAsOf(time.Now())
	record := func(kind string, amount, daysAgo int) {
		t.Helper()
		l.id(l.send("POST", "/v1/transactions", "", fields{
			"transactionDate": now.AddDate(0, 0, -daysAgo).Format(time.DateOnly), "entryKind": kind, "amount": amount, "currency": "ZMW", "accountId": account,
		}), http.StatusCreated)
	}
	record("expense_living", 1_500, 0)
	record("expense_fee", 50, 0)
	record("expense_living", 7_000, 1)
	record("income_earned", 9_000, 0)
	home := answer[store.UnifiedDashboard](l, l.send("GET", "/v1/dashboard/unified?currency=ZMW", "", nil), 200)
	if home.ExpenseToday != 1_550 {
		t.Errorf("spent today = %d, want 1550", home.ExpenseToday)
	}
}
