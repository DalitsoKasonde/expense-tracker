package httpapi

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"strings"
	"sync"
	"testing"

	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

func picture(t *testing.T, side int, shade uint8) []byte {
	t.Helper()
	img := image.NewGray(image.Rect(0, 0, side, side))
	for i := range img.Pix {
		img.Pix[i] = shade
	}
	var out bytes.Buffer
	if err := jpeg.Encode(&out, img, nil); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func (l *ledger) putPhoto(path string, data []byte) string {
	l.t.Helper()
	return answer[struct{ PhotoID string }](l, l.send("POST", path, "", fields{"data": data}), 200).PhotoID
}

func (l *ledger) goal(id string) store.GoalDetail {
	l.t.Helper()
	return answer[store.GoalDetail](l, l.send("GET", "/v1/goals/"+id, "", nil), 200)
}

func TestAGoalSaysWhatComesNext(t *testing.T) {
	l := newLedger(t)
	id := l.plan("goals", fields{"name": " Take Mum to the ocean ", "reason": "She has never seen it", "firstStep": "Choose the week"})
	made := answer[store.GoalDetail](l, l.send("POST", "/v1/goal-steps", "", fields{"goalId": id, "title": "Book the flights"}), 201)
	if made.Name != "Take Mum to the ocean" || made.StepCount != 2 || *made.NextStep != "Choose the week" || len(made.Steps) != 2 {
		t.Fatalf("after adding a step: %+v", made)
	}
	after := answer[store.GoalDetail](l, l.send("PATCH", "/v1/goal-steps/"+made.Steps[0].ID, "", fields{"done": true}), 200)
	if after.DoneStepCount != 1 || *after.NextStep != "Book the flights" || *after.NextStepID != made.Steps[1].ID || !after.Steps[0].Done {
		t.Errorf("after the first step: %+v", after)
	}
	if undone := answer[store.GoalDetail](l, l.send("PATCH", "/v1/goal-steps/"+made.Steps[0].ID, "", fields{"done": false}), 200); undone.DoneStepCount != 0 {
		t.Errorf("a step could not be taken back: %+v", undone)
	}
	if response := l.send("DELETE", "/v1/goal-steps/"+made.Steps[0].ID, "", nil); response.Code != 204 || l.goal(id).StepCount != 1 {
		t.Errorf("deleting a step: %d", response.Code)
	}
}

func TestAGoalEditedElsewhereIsNotOverwritten(t *testing.T) {
	l := newLedger(t)
	id := l.plan("goals", fields{"name": "Garden", "reason": "Quiet"})
	edit := func(body fields) int { return l.send("PATCH", "/v1/goals/"+id, "", body).Code }

	// Saved while being typed, so the space before the next word has to stay.
	if code := edit(fields{"name": "Garden ", "typedOver": fields{"name": "Garden"}}); code != 200 || l.goal(id).Name != "Garden " {
		t.Errorf("a trailing space: %d %q", code, l.goal(id).Name)
	}
	if code := edit(fields{"name": "Mine", "typedOver": fields{"name": "Garden"}}); code != 409 || l.goal(id).Name != "Garden " {
		t.Errorf("typed over older words: %d %q", code, l.goal(id).Name)
	}
	// Different words are not in each other's way, and neither is reaching it.
	if code := edit(fields{"reason": "Somewhere quiet", "typedOver": fields{"reason": "Quiet"}}); code != 200 {
		t.Errorf("the other field: %d", code)
	}
	if code := edit(fields{"reached": true}); code != 200 {
		t.Errorf("reaching it: %d", code)
	}
	if code := edit(fields{"name": "  "}); code != 400 {
		t.Errorf("an empty name: %d", code)
	}
}

func TestAReachedGoalLeavesToday(t *testing.T) {
	l := newLedger(t)
	first, second := l.plan("goals", fields{"name": "First"}), l.plan("goals", fields{"name": "Second"})
	names := func() string {
		var names []string
		for _, goal := range answer[store.Today](l, l.send("GET", "/v1/today", "", nil), 200).Goals {
			names = append(names, goal.Name)
		}
		return strings.Join(names, " ")
	}
	if got := names(); got != "First Second" {
		t.Fatalf("today shows %q", got)
	}
	reached := answer[store.GoalDetail](l, l.send("PATCH", "/v1/goals/"+first, "", fields{"reached": true}), 200)
	again := answer[store.GoalDetail](l, l.send("PATCH", "/v1/goals/"+first, "", fields{"reached": true, "reason": "Done"}), 200)
	if reached.ReachedAt == nil || !again.ReachedAt.Equal(*reached.ReachedAt) || again.Name != "First" {
		t.Errorf("the day it was reached moved: %v, then %v", reached.ReachedAt, again.ReachedAt)
	}
	if got := names(); got != "Second" {
		t.Errorf("today shows %q", got)
	}
	all := answer[struct{ Goals []store.Goal }](l, l.send("GET", "/v1/goals", "", nil), 200).Goals
	if len(all) != 2 || all[0].ID != second {
		t.Errorf("the goal still to reach is not first: %+v", all)
	}
}

func TestAPhotoIsReplacedAndRemoved(t *testing.T) {
	l := newLedger(t)
	id := l.plan("goals", fields{"name": "Ocean"})
	for _, place := range []struct {
		path string
		now  func() *string
	}{
		{"/v1/goals/" + id + "/photo", func() *string { return l.goal(id).PhotoID }},
		{"/v1/today/photo", func() *string {
			return answer[store.Today](l, l.send("GET", "/v1/today", "", nil), 200).PhotoID
		}},
	} {
		light, dark := picture(t, 40, 200), picture(t, 40, 20)
		first := l.putPhoto(place.path, light)
		if kept := answer[store.Photo](l, l.send("GET", "/v1/photos/"+first, "", nil), 200); !bytes.Equal(kept.Data, light) {
			t.Errorf("%s: the photo came back changed", place.path)
		}
		second := l.putPhoto(place.path, dark)
		if second == first || place.now() == nil || *place.now() != second {
			t.Errorf("%s: a new picture has to have a new id: %s, %s", place.path, first, second)
		}
		if response := l.send("GET", "/v1/photos/"+first, "", nil); response.Code != 404 {
			t.Errorf("%s: the old photo is still there: %d", place.path, response.Code)
		}
		for range 2 {
			if response := l.send("DELETE", place.path, "", nil); response.Code != 204 {
				t.Errorf("%s: removing = %d", place.path, response.Code)
			}
		}
		if place.now() != nil {
			t.Errorf("%s: still shown after removing", place.path)
		}
	}
}

func TestDeletingAGoalDeletesItsPhotoAndNotTodays(t *testing.T) {
	l := newLedger(t)
	id := l.plan("goals", fields{"name": "Ocean", "firstStep": "Choose"})
	l.putPhoto("/v1/goals/"+id+"/photo", picture(t, 20, 100))
	l.putPhoto("/v1/today/photo", picture(t, 20, 100))
	if response := l.send("DELETE", "/v1/goals/"+id, "", nil); response.Code != 204 {
		t.Fatal(response.Code)
	}
	var photos, steps int
	if err := l.db.QueryRow(context.Background(), `select (select count(*) from photos where user_id = $1), (select count(*) from goal_steps where user_id = $1)`, l.userID).Scan(&photos, &steps); err != nil {
		t.Fatal(err)
	}
	if photos != 1 || steps != 0 {
		t.Errorf("left behind: %d photos, %d steps", photos, steps)
	}
}

func TestGoalsAndPhotosBelongToOnePerson(t *testing.T) {
	owner, other := newLedger(t), newLedger(t)
	bare, id := owner.plan("goals", fields{"name": "Bare"}), owner.plan("goals", fields{"name": "Ocean", "firstStep": "Choose"})
	step := owner.goal(id).Steps[0].ID
	path := "/v1/goals/" + id + "/photo"
	photo := owner.putPhoto(path, picture(t, 20, 100))
	banner := owner.putPhoto("/v1/today/photo", picture(t, 20, 90))

	for _, request := range []struct {
		method, path string
		body         fields
		want         int
	}{
		{"GET", "/v1/goals/" + id, nil, 404},
		{"PATCH", "/v1/goals/" + id, fields{"name": "Mine"}, 404},
		{"DELETE", "/v1/goals/" + id, nil, 404},
		{"POST", path, fields{"data": picture(t, 20, 1)}, 404},
		{"POST", "/v1/goals/" + bare + "/photo", fields{"data": picture(t, 20, 1)}, 404},
		{"DELETE", path, nil, 204},
		{"GET", "/v1/photos/" + photo, nil, 404},
		{"GET", "/v1/photos/" + banner, nil, 404},
		{"POST", "/v1/goal-steps", fields{"goalId": id, "title": "Mine"}, 400},
		{"PATCH", "/v1/goal-steps/" + step, fields{"done": true}, 404},
		{"DELETE", "/v1/goal-steps/" + step, nil, 404},
	} {
		if response := other.send(request.method, request.path, "", request.body); response.Code != request.want {
			t.Errorf("%s %s = %d, want %d: %s", request.method, request.path, response.Code, request.want, response.Body)
		}
	}
	if today := answer[store.Today](other, other.send("GET", "/v1/today", "", nil), 200); len(today.Goals) != 0 || today.PhotoID != nil {
		t.Errorf("another person's goals on Today: %+v", today)
	}
	if goal := owner.goal(id); goal.PhotoID == nil || *goal.PhotoID != photo || goal.DoneStepCount != 0 || owner.goal(bare).PhotoID != nil {
		t.Errorf("the owner's goal was changed: %+v", goal)
	}
}

func TestOnlyAPhotoTheAppMadeSmallerIsKept(t *testing.T) {
	l := newLedger(t)
	var transparent bytes.Buffer
	img := image.NewNRGBA(image.Rect(0, 0, 10, 10))
	img.Set(1, 1, color.White)
	if err := png.Encode(&transparent, img); err != nil {
		t.Fatal(err)
	}
	// A header that promises far more than the file holds.
	vast := picture(t, 20, 100)
	at := bytes.Index(vast, []byte{0xff, 0xc0})
	if at < 0 {
		t.Fatal("no frame header in the test picture")
	}
	copy(vast[at+5:], []byte{0xff, 0xff, 0xff, 0xff})
	for name, data := range map[string][]byte{
		"nothing":  nil,
		"words":    []byte("<script>alert(1)</script>"),
		"png":      transparent.Bytes(),
		"too big":  append(picture(t, 20, 100), make([]byte, 1<<20)...),
		"unpacked": vast,
	} {
		if response := l.send("POST", "/v1/today/photo", "", fields{"data": data}); response.Code != 400 {
			t.Errorf("%s = %d: %s", name, response.Code, response.Body)
		}
	}
}

func TestPhotoRequestsAreSmallAndNameTheirGoal(t *testing.T) {
	l := newLedger(t)
	l.putPhoto("/v1/today/photo", picture(t, 20, 100))
	// Read whole, a few of these at once would fill the server's memory.
	if response := l.send("POST", "/v1/today/photo", "", fields{"data": make([]byte, 3<<20)}); response.Code != 400 || !strings.Contains(response.Body.String(), "too large") {
		t.Errorf("a huge request = %d: %s", response.Code, response.Body)
	}
	for _, method := range []string{"POST", "DELETE"} {
		if response := l.send(method, "/v1/goals//photo", "", fields{"data": picture(t, 20, 200)}); response.Code != 404 {
			t.Errorf("%s with no goal = %d", method, response.Code)
		}
	}
	if answer[store.Today](l, l.send("GET", "/v1/today", "", nil), 200).PhotoID == nil {
		t.Error("a request with no goal took away Today's photo")
	}
}

func TestAGoalSentAgainIsSavedOnce(t *testing.T) {
	l := newLedger(t)
	ids := map[string]bool{}
	for range 2 {
		ids[l.id(l.send("POST", "/v1/goals", "same-goal", fields{"name": "Ocean", "firstStep": "Choose"}), 201)] = true
	}
	var id string
	for id = range ids {
	}
	for range 2 {
		l.send("POST", "/v1/goal-steps", "same-step", fields{"goalId": id, "title": "Book"})
	}
	if goal := l.goal(id); len(ids) != 1 || goal.StepCount != 2 {
		t.Errorf("%d goals, %d steps", len(ids), goal.StepCount)
	}
}

func TestGoalChangesAtTheSameTime(t *testing.T) {
	l := newLedger(t)
	id := l.plan("goals", fields{"name": "Ocean"})
	photos := [][]byte{picture(t, 20, 10), picture(t, 20, 240)}
	var wait sync.WaitGroup
	codes := make(chan string, 200)
	for i := range 12 {
		for _, request := range []struct {
			path string
			body fields
		}{
			{"/v1/goals/" + id + "/photo", fields{"data": photos[i%2]}},
			{"/v1/today/photo", fields{"data": photos[i%2]}},
			{"/v1/goal-steps", fields{"goalId": id, "title": fmt.Sprint("Step ", i)}},
			{"/v1/goals", fields{"name": fmt.Sprint("Goal ", i)}},
		} {
			wait.Go(func() {
				if response := l.send("POST", request.path, "", request.body); response.Code >= 300 {
					codes <- fmt.Sprint(request.path, " = ", response.Code, " ", response.Body)
				}
			})
		}
	}
	wait.Wait()
	close(codes)
	for problem := range codes {
		t.Error(problem)
	}
	if goal := l.goal(id); goal.StepCount != 12 || goal.PhotoID == nil {
		t.Errorf("after twelve of each: %d steps, photo %v", goal.StepCount, goal.PhotoID)
	}
}

func TestGoalsAndStepsHaveALimit(t *testing.T) {
	l := newLedger(t)
	id := l.plan("goals", fields{"name": "Ocean"})
	if _, err := l.db.Exec(context.Background(), `
		with g as (insert into goals (user_id, name) select $1, 'Goal ' || n from generate_series(1, 48) n)
		insert into goal_steps (user_id, goal_id, title) select $1, $2, 'Step ' || n from generate_series(1, 99) n
	`, l.userID, id); err != nil {
		t.Fatal(err)
	}
	for path, body := range map[string]fields{"goals": {"name": "One more"}, "goal-steps": {"goalId": id, "title": "One more"}} {
		for _, want := range []int{201, 400} {
			if response := l.send("POST", "/v1/"+path, "", body); response.Code != want {
				t.Errorf("%s = %d, want %d: %s", path, response.Code, want, response.Body)
			}
		}
	}
}
