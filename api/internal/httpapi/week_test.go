package httpapi

import (
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/config"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

// on makes it noon in Lusaka on the given day.
func (l *ledger) on(day string) {
	l.t.Helper()
	noon, err := time.ParseInLocation(time.DateOnly, day, lusakaLocation)
	if err != nil {
		l.t.Fatal(err)
	}
	server := NewServer(config.Config{JWTSecret: "test-only", MaxBodyBytes: 1 << 20}, l.db)
	server.now = func() time.Time { return noon.Add(12 * time.Hour) }
	l.handler = server.Handler()
}

func (l *ledger) keep(habit, day string, kept bool) store.Habit {
	l.t.Helper()
	return answer[store.Habit](l, l.send("POST", "/v1/habits/"+habit+"/days", "", fields{"date": day, "kept": kept}), 200)
}

func (l *ledger) week() store.Week {
	l.t.Helper()
	return answer[store.Week](l, l.send("GET", "/v1/week", "", nil), 200)
}

func (l *ledger) day(date string) store.PlannedDay {
	l.t.Helper()
	for _, day := range l.week().Days {
		if day.Date == date {
			return day
		}
	}
	l.t.Fatalf("%s is not in the week", date)
	return store.PlannedDay{}
}

func circles(habit store.Habit) string {
	marks := ""
	for _, kept := range habit.Days {
		if kept {
			marks += "x"
		} else {
			marks += "."
		}
	}
	return fmt.Sprint(marks, " ", habit.Streak)
}

func TestAStreakIsDaysInARowUpToNow(t *testing.T) {
	l := newLedger(t)
	l.on("2026-12-01")
	walk := l.plan("habits", fields{"name": "  Walk  "})
	for _, step := range []struct {
		today, day string
		kept       bool
		want       string
	}{
		{"2026-12-01", "2026-12-01", true, "......x 1"},
		{"2026-12-02", "2026-12-02", true, ".....xx 2"},
		{"2026-12-02", "2026-12-02", true, ".....xx 2"},
		// The day is not over, so a streak up to yesterday still stands.
		{"2026-12-03", "2026-12-03", false, "....xx. 2"},
		{"2026-12-04", "2026-12-04", true, "...xx.x 1"},
		{"2026-12-04", "2026-12-03", true, "...xxxx 4"},
		{"2026-12-06", "2026-12-06", false, ".xxxx.. 0"},
		// Before the habit was taken up, but the person knows best.
		{"2026-12-06", "2026-11-30", true, "xxxxx.. 0"},
	} {
		l.on(step.today)
		if got := circles(l.keep(walk, step.day, step.kept)); got != step.want {
			t.Errorf("on %s, %s = %v: %s, want %s", step.today, step.day, step.kept, got, step.want)
		}
	}
	for i := range 9 {
		l.keep(walk, time.Date(2026, 11, 28+i, 0, 0, 0, 0, time.UTC).Format(time.DateOnly), true)
	}
	list := answer[store.Habits](l, l.send("GET", "/v1/habits", "", nil), 200)
	if list.Date != "2026-12-06" || len(list.Habits) != 1 || list.Habits[0].Name != "Walk" || circles(list.Habits[0]) != "xxxxxxx 9" {
		t.Errorf("a streak longer than the days shown: %+v", list)
	}
}

func TestAHabitCountsFromTheDayItWasTakenUp(t *testing.T) {
	l := newLedger(t)
	l.on("2026-12-03")
	read := l.plan("habits", fields{"name": "Read"})
	l.on("2026-12-05")
	l.keep(read, "2026-12-04", true)
	l.keep(read, "2026-12-01", true)
	for date, want := range map[string]string{"2026-12-01": "1/1", "2026-12-02": "0/0", "2026-12-03": "0/1", "2026-12-04": "1/1", "2026-12-05": "0/1"} {
		if day := l.day(date); fmt.Sprintf("%d/%d", day.HabitsKept, day.HabitsDue) != want {
			t.Errorf("%s: %+v, want %s", date, day, want)
		}
	}
	if days := l.week().Days; len(days) != 14 || days[0].Date != "2026-11-22" || days[13].Date != "2026-12-05" {
		t.Errorf("days = %+v", days)
	}
}

func TestAMissedDayStaysMissedWhenTheTaskIsMovedOn(t *testing.T) {
	l := newLedger(t)
	l.on("2026-12-01")
	task := l.plan("tasks", fields{"title": "Paint", "focusDate": "2026-12-01"})
	move := func(body fields) {
		t.Helper()
		answer[store.TaskDetail](l, l.send("PATCH", "/v1/tasks/"+task, "", body), 200)
	}
	check := func(when string, want map[string]string) {
		t.Helper()
		for date, count := range want {
			if day := l.day(date); fmt.Sprintf("%d/%d", day.TasksDone, day.TasksPlanned) != count {
				t.Errorf("%s: %s = %+v, want %s", when, date, day, count)
			}
		}
	}
	// Changing the plan before the day is over is planning, not missing it.
	move(fields{"focusDate": "2026-12-02"})
	l.on("2026-12-03")
	check("missed", map[string]string{"2026-12-01": "0/0", "2026-12-02": "0/1", "2026-12-03": "0/0"})
	// Neither a change that is refused nor one about something else is a move.
	if code := l.send("PATCH", "/v1/tasks/"+task, "", fields{"title": "New", "focusDate": "2026-12-03", "typedOver": fields{"title": "Old"}}).Code; code != 409 {
		t.Errorf("typed over a changed title: %d", code)
	}
	move(fields{"title": "Paint the gate", "focusDate": "2026-12-02"})
	check("not moved", map[string]string{"2026-12-02": "0/1", "2026-12-03": "0/0"})
	move(fields{"focusDate": "2026-12-03"})
	move(fields{"status": "done"})
	check("moved and done", map[string]string{"2026-12-02": "0/1", "2026-12-03": "1/1"})
	move(fields{"status": "todo", "focusDate": "2026-12-02"})
	check("moved back", map[string]string{"2026-12-02": "0/1", "2026-12-03": "0/0"})
	move(fields{"focusDate": nil})
	check("given up", map[string]string{"2026-12-02": "0/1", "2026-12-03": "0/0"})
	l.send("DELETE", "/v1/tasks/"+task, "", nil)
	check("deleted", map[string]string{"2026-12-02": "0/0"})
}

func TestWorkPutAwayIsNotMissed(t *testing.T) {
	l := newLedger(t)
	l.on("2026-12-01")
	trip := l.plan("projects", fields{"name": "Trip"})
	parent := l.plan("tasks", fields{"title": "Pack"})
	l.plan("tasks", fields{"title": "Bags", "parentId": parent, "focusDate": "2026-12-01"})
	l.plan("tasks", fields{"title": "Book", "projectId": trip, "focusDate": "2026-12-01"})
	l.plan("tasks", fields{"title": "Pay", "projectId": trip, "focusDate": "2026-12-01", "status": "done"})
	l.on("2026-12-02")
	if day := l.day("2026-12-01"); day.TasksDone != 1 || day.TasksPlanned != 3 {
		t.Errorf("while it was wanted: %+v", day)
	}
	l.send("PATCH", "/v1/projects/"+trip, "", fields{"status": "on_hold"})
	l.send("PATCH", "/v1/tasks/"+parent, "", fields{"status": "done"})
	if day := l.day("2026-12-01"); day.TasksDone != 1 || day.TasksPlanned != 1 {
		t.Errorf("after it was put away: %+v", day)
	}
}

func TestTheWeekAheadPutsEachTaskOnOneDay(t *testing.T) {
	l := newLedger(t)
	l.on("2026-12-28")
	held, home := l.plan("projects", fields{"name": "Later", "status": "on_hold"}), l.plan("projects", fields{"name": "Home"})
	for title, body := range map[string]fields{
		"chosen":      {"focusDate": "2026-12-30", "dueDate": "2026-12-28", "projectId": home},
		"due":         {"dueDate": "2027-01-03"},
		"overdue":     {"dueDate": "2026-12-01"},
		"today":       {"focusDate": "2026-12-28"},
		"missed":      {"focusDate": "2026-12-27"},
		"missed-due":  {"focusDate": "2026-12-27", "dueDate": "2026-12-29"},
		"missed-far":  {"focusDate": "2026-12-27", "dueDate": "2027-02-01"},
		"next-week":   {"focusDate": "2027-01-04", "dueDate": "2026-12-29"},
		"due-later":   {"dueDate": "2027-01-04"},
		"whenever":    {},
		"finished":    {"focusDate": "2026-12-28", "status": "done"},
		"put-away":    {"focusDate": "2026-12-28", "projectId": held},
		"put-away-15": {"dueDate": "2026-12-28", "projectId": held},
	} {
		body["title"] = title
		l.plan("tasks", body)
	}
	week := l.week()
	got := map[string]string{}
	add := func(place string, tasks []store.Task) {
		for _, task := range tasks {
			if got[task.Title] != "" {
				t.Errorf("%s is in two places", task.Title)
			}
			got[task.Title] = place
		}
	}
	add("earlier", week.Earlier)
	for _, day := range week.Ahead {
		add(day.Date, day.Tasks)
	}
	want := map[string]string{
		"chosen": "2026-12-30", "due": "2027-01-03", "overdue": "2026-12-28", "today": "2026-12-28",
		"missed": "earlier", "missed-due": "2026-12-29", "missed-far": "earlier",
	}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Errorf("got  %v\nwant %v", got, want)
	}
	if len(week.Ahead) != 7 || week.Ahead[0].Date != "2026-12-28" || week.Ahead[6].Date != "2027-01-03" {
		t.Errorf("days ahead = %+v", week.Ahead)
	}
	// What Today shows as chosen is what it says was planned.
	today := answer[store.Today](l, l.send("GET", "/v1/today", "", nil), 200)
	if last := today.Days[13]; last.TasksPlanned != len(today.Focus) || last.TasksPlanned != 2 || last.TasksDone != 1 {
		t.Errorf("today = %+v, focus = %d", last, len(today.Focus))
	}
}

func TestSpentThisWeekMatchesTheDashboard(t *testing.T) {
	l := newLedger(t)
	account := l.account("Airtel Money", "mobile_money", 100_000)
	now := dashboardAsOf(time.Now())
	record := func(kind string, amount, daysAgo int) string {
		t.Helper()
		return l.id(l.send("POST", "/v1/transactions", "", fields{
			"transactionDate": now.AddDate(0, 0, -daysAgo).Format(time.DateOnly), "entryKind": kind, "amount": amount, "currency": "ZMW", "accountId": account,
		}), http.StatusCreated)
	}
	record("expense_living", 1_500, 0)
	record("expense_fee", 50, 6)
	record("expense_living", 7_000, 7)
	record("income_earned", 9_000, 0)
	gone := record("expense_living", 300, 1)
	l.send("DELETE", "/v1/transactions/"+gone, "", nil)
	if week := l.week(); week.Spent != 1_550 || week.Currency != "ZMW" {
		t.Errorf("spent = %d %s, want 1550 ZMW", week.Spent, week.Currency)
	}
	settings := fields{"defaultCurrency": "USD", "theme": "light"}
	answer[store.UserPreferences](l, l.send("PATCH", "/v1/user/preferences", "", settings), 200)
	if week := l.week(); week.Spent != 0 || week.Currency != "USD" {
		t.Errorf("kwacha counted as dollars: %d %s", week.Spent, week.Currency)
	}
}

func TestAWeekWrittenAboutElsewhereIsNotOverwritten(t *testing.T) {
	l := newLedger(t)
	l.on("2026-12-29")
	const path = "/v1/weeks/2026-12-28"
	if blank := answer[store.WeekReview](l, l.send("GET", path, "", nil), 200); blank.Review != "" || blank.UpdatedAt != nil {
		t.Errorf("an unwritten week: %+v", blank)
	}
	write := func(text, over string, want int) {
		t.Helper()
		if response := l.send("PATCH", path, "", fields{"review": text, "typedOver": fields{"review": over}}); response.Code != want {
			t.Errorf("%q over %q: %d, want %d: %s", text, over, response.Code, want, response.Body)
		}
	}
	write("Slept well", "", 200)
	write("Slept well", "", 200) // Sent twice because the first answer was lost.
	write("From the phone", "", 409)
	write("", "Slept well", 200)
	write("Again", "", 200)
	if saved := answer[store.WeekReview](l, l.send("GET", path, "", nil), 200); saved.Review != "Again" || saved.Week != "2026-12-28" || saved.UpdatedAt == nil {
		t.Errorf("saved = %+v", saved)
	}
	for week, want := range map[string]int{"2026-12-21": 200, "2026-12-29": 400, "2027-01-04": 400, "monday": 400, "1999-12-27": 400} {
		for method, body := range map[string]any{"GET": nil, "PATCH": fields{"review": "x"}} {
			if code := l.send(method, "/v1/weeks/"+week, "", body).Code; code != want {
				t.Errorf("%s %s = %d, want %d", method, week, code, want)
			}
		}
	}
	for name, body := range map[string]fields{"nothing": {}, "too much": {"review": strings.Repeat("a", 5_001)}} {
		if code := l.send("PATCH", path, "", body).Code; code != 400 {
			t.Errorf("%s: %d", name, code)
		}
	}
}

func TestHabitsAndWeeksBelongToOnePerson(t *testing.T) {
	owner, other := newLedger(t), newLedger(t)
	owner.on("2026-12-29")
	other.on("2026-12-29")
	habit := owner.plan("habits", fields{"name": "Pray"})
	owner.keep(habit, "2026-12-29", true)
	task := owner.plan("tasks", fields{"title": "Secret", "focusDate": "2026-12-28"})
	owner.send("PATCH", "/v1/tasks/"+task, "", fields{"focusDate": "2026-12-30"})
	owner.send("PATCH", "/v1/weeks/2026-12-28", "", fields{"review": "Private"})
	for _, request := range []struct {
		method, path string
		body         fields
	}{
		{"PATCH", "/v1/habits/" + habit, fields{"name": "Mine"}},
		{"DELETE", "/v1/habits/" + habit, nil},
		{"POST", "/v1/habits/" + habit + "/days", fields{"date": "2026-12-28", "kept": true}},
		{"POST", "/v1/habits/" + habit + "/days", fields{"date": "2026-12-29", "kept": false}},
		{"POST", "/v1/habits/not-an-id/days", fields{"date": "2026-12-29", "kept": true}},
		{"POST", "/v1/habits//days", fields{"date": "2026-12-29", "kept": true}},
		{"PATCH", "/v1/tasks/" + task, fields{"focusDate": "2026-12-29"}},
	} {
		if code := other.send(request.method, request.path, "", request.body).Code; code != 404 {
			t.Errorf("%s %s = %d", request.method, request.path, code)
		}
	}
	token := other.token
	for _, path := range []string{"/v1/habits", "/v1/week", "/v1/weeks/2026-12-28", "/v1/today"} {
		body := other.send("GET", path, "", nil).Body.String()
		for _, word := range []string{"Pray", "Secret", "Private", `"habitsDue":1`, `"tasksPlanned":1`} {
			if strings.Contains(body, word) {
				t.Errorf("%s shows another person's %s", path, word)
			}
		}
		other.token = ""
		if code := other.send("GET", path, "", nil).Code; code != 401 {
			t.Errorf("%s signed out = %d", path, code)
		}
		other.token = token
	}
	if habits := answer[store.Habits](owner, owner.send("GET", "/v1/habits", "", nil), 200); circles(habits.Habits[0]) != "......x 1" {
		t.Errorf("the owner's habit changed: %+v", habits)
	}
	if day := owner.day("2026-12-28"); day.TasksPlanned != 1 || day.HabitsKept != 0 {
		t.Errorf("the owner's week changed: %+v", day)
	}
}

func TestHabitsThatCannotBeSavedSayWhy(t *testing.T) {
	l := newLedger(t)
	l.on("2026-12-29")
	habit := l.plan("habits", fields{"name": "Stretch"})
	for name, request := range map[string]struct {
		method, path string
		body         fields
	}{
		"no name":      {"POST", "/v1/habits", fields{}},
		"blank":        {"POST", "/v1/habits", fields{"name": " "}},
		"long":         {"POST", "/v1/habits", fields{"name": strings.Repeat("a", 101)}},
		"renamed away": {"PATCH", "/v1/habits/" + habit, fields{"name": ""}},
		"tomorrow":     {"POST", "/v1/habits/" + habit + "/days", fields{"date": "2026-12-30", "kept": true}},
		"long ago":     {"POST", "/v1/habits/" + habit + "/days", fields{"date": "2026-11-28", "kept": true}},
		"no day":       {"POST", "/v1/habits/" + habit + "/days", fields{"kept": true}},
	} {
		if response := l.send(request.method, request.path, "", request.body); response.Code != 400 {
			t.Errorf("%s: %d %s", name, response.Code, response.Body)
		}
	}
	renamed := answer[store.Habit](l, l.send("PATCH", "/v1/habits/"+habit, "", fields{"name": "Stretch well"}), 200)
	if renamed.Name != "Stretch well" || len(renamed.Days) != 7 {
		t.Errorf("renamed = %+v", renamed)
	}
	if code := l.send("DELETE", "/v1/habits/"+habit, "", nil).Code; code != 204 {
		t.Errorf("remove: %d", code)
	}
	if code := l.send("POST", "/v1/habits/"+habit+"/days", "", fields{"date": "2026-12-29", "kept": true}).Code; code != 404 {
		t.Errorf("kept after it was removed: %d", code)
	}
}

func TestHabitChangesAtTheSameTime(t *testing.T) {
	l := newLedger(t)
	l.on("2026-12-29")
	var wait sync.WaitGroup
	for i := range 24 {
		wait.Go(func() { l.send("POST", "/v1/habits", "", fields{"name": fmt.Sprint("habit ", i)}) })
	}
	wait.Wait()
	habits := answer[store.Habits](l, l.send("GET", "/v1/habits", "", nil), 200).Habits
	if len(habits) != 20 {
		t.Fatalf("%d habits, want 20", len(habits))
	}
	task := l.plan("tasks", fields{"title": "Pay", "focusDate": "2026-12-28"})
	for i := range 12 {
		wait.Go(func() {
			if code := l.send("POST", "/v1/habits/"+habits[0].ID+"/days", "", fields{"date": "2026-12-29", "kept": true}).Code; code != 200 {
				t.Errorf("kept: %d", code)
			}
		})
		wait.Go(func() {
			if code := l.send("POST", "/v1/habits/"+habits[1].ID+"/days", "", fields{"date": "2026-12-28", "kept": i%2 == 0}).Code; code != 200 && code != 404 {
				t.Errorf("kept while removed: %d", code)
			}
		})
		wait.Go(func() {
			if code := l.send("PATCH", "/v1/tasks/"+task, "", fields{"focusDate": fmt.Sprintf("2026-12-%d", 29+i%3)}).Code; code != 200 && code != 404 {
				t.Errorf("moved while deleted: %d", code)
			}
		})
		if i == 6 {
			wait.Go(func() { l.send("DELETE", "/v1/habits/"+habits[1].ID, "", nil) })
			wait.Go(func() { l.send("DELETE", "/v1/tasks/"+task, "", nil) })
		}
	}
	wait.Wait()
	if day := l.day("2026-12-29"); day.HabitsKept != 1 || day.HabitsDue != 19 || day.TasksPlanned != 0 {
		t.Errorf("after everything: %+v", day)
	}
}

func TestAHabitSentAgainIsSavedOnce(t *testing.T) {
	l := newLedger(t)
	first := l.id(l.send("POST", "/v1/habits", "habit-1", fields{"name": "Water"}), 201)
	if again := l.id(l.send("POST", "/v1/habits", "habit-1", fields{"name": "Water"}), 201); again != first {
		t.Errorf("saved twice: %s and %s", first, again)
	}
}
