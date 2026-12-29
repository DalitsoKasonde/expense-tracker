package store

import (
	"bytes"
	"context"
	"errors"
	"image/jpeg"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	maxGoals     = 50
	maxGoalSteps = 100
	// The app makes a photo smaller than this before sending it. With one for
	// each goal it also bounds what one person can put in the backups.
	maxPhotoBytes = 1 << 20
	maxPhotoSide  = 4096
)

type Goal struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	Reason string `json:"reason"`
	// The photo's id changes with the picture, so a copy of it never goes stale.
	PhotoID       *string    `json:"photoId"`
	ReachedAt     *time.Time `json:"reachedAt"`
	NextStepID    *string    `json:"nextStepId"`
	NextStep      *string    `json:"nextStep"`
	StepCount     int        `json:"stepCount"`
	DoneStepCount int        `json:"doneStepCount"`
	CreatedAt     time.Time  `json:"createdAt"`
	UpdatedAt     time.Time  `json:"updatedAt"`
	// What pays for it. Found separately, and never null.
	Savings []GoalSaving `json:"savings" db:"-"`
}

type GoalStep struct {
	ID    string `json:"id"`
	Title string `json:"title"`
	Done  bool   `json:"done"`
}

// GoalDetail answers everything asked of one goal or of a step in it, so what
// is on screen never loses the steps after a change.
type GoalDetail struct {
	Goal
	Steps []GoalStep `json:"steps"`
}

type Photo struct {
	ID string `json:"id"`
	// A JPEG, which JSON carries as base64.
	Data []byte `json:"data"`
}

// In the inputs below, a field that was not sent is left as it is.

type GoalInput struct {
	Name    *string `json:"name,omitempty"`
	Reason  *string `json:"reason,omitempty"`
	Reached *bool   `json:"reached,omitempty"`
	// Only when creating.
	FirstStep *string `json:"firstStep,omitempty"`
	// Only when changing: as in TaskInput.
	TypedOver struct {
		Name   *string `json:"name,omitempty"`
		Reason *string `json:"reason,omitempty"`
	} `json:"typedOver,omitzero"`
}

type GoalStepInput struct {
	// Only when creating.
	GoalID *string `json:"goalId,omitempty"`
	Title  *string `json:"title,omitempty"`
	Done   *bool   `json:"done,omitempty"`
}

func (input *GoalInput) check() error {
	return errors.Join(
		checkTyped("goal", input.Name, 200),
		checkText("why it matters", input.Reason, 2000, false),
		checkText("first step", input.FirstStep, 300, false),
	)
}

func (input *GoalStepInput) check() error { return checkText("step", input.Title, 300, true) }

const goalSelect = `
	select g.id::text, g.name, g.reason, photo.id::text, g.reached_at, next.id::text, next.title,
	       steps.total, steps.done, g.created_at, g.updated_at
	from goals g
	left join photos photo on photo.goal_id = g.id
	left join lateral (
	  select s.id, s.title from goal_steps s where s.goal_id = g.id and s.done_at is null order by s.position limit 1
	) next on true
	cross join lateral (
	  select count(*)::int as total, count(s.done_at)::int as done from goal_steps s where s.goal_id = g.id
	) steps
`

// Goals lists what is still to reach, oldest first, then what has been reached,
// latest first.
func (s *PlanningStore) Goals(ctx context.Context, userID string, reachedToo bool) ([]Goal, error) {
	goals, err := collect[Goal](ctx, s.db, goalSelect+`
		where g.user_id = $1 and ($2 or g.reached_at is null)
		order by g.reached_at desc nulls first, g.created_at, g.id
	`, userID, reachedToo)
	if err != nil {
		return nil, err
	}
	savings, err := s.goalSavings(ctx, userID, "")
	for i := range goals {
		goals[i].Savings = append([]GoalSaving{}, savings[goals[i].ID]...)
	}
	return goals, err
}

func (s *PlanningStore) Goal(ctx context.Context, userID, id string) (GoalDetail, error) {
	goal, err := one[Goal](ctx, s.db, goalSelect+`where g.user_id = $1 and g.id = $2`, userID, id)
	if err != nil {
		return GoalDetail{}, err
	}
	savings, err := s.goalSavings(ctx, userID, goal.ID)
	if err != nil {
		return GoalDetail{}, err
	}
	goal.Savings = append([]GoalSaving{}, savings[goal.ID]...)
	steps, err := collect[GoalStep](ctx, s.db, `
		select id::text, title, done_at is not null from goal_steps
		where user_id = $1 and goal_id = $2 order by position
	`, userID, id)
	return GoalDetail{Goal: goal, Steps: steps}, err
}

func (s *PlanningStore) CreateGoal(ctx context.Context, tx pgx.Tx, userID string, input GoalInput) (string, error) {
	if input.Name == nil {
		return "", invalid("goal is required")
	}
	*input.Name = strings.TrimSpace(*input.Name)
	if err := input.check(); err != nil {
		return "", err
	}
	// Counting and adding take turns, or two at once would both find room.
	if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtextextended('goals:' || $1::text, 0))`, userID); err != nil {
		return "", err
	}
	var count int
	if err := tx.QueryRow(ctx, `select count(*) from goals where user_id = $1`, userID).Scan(&count); err != nil {
		return "", err
	}
	if count >= maxGoals {
		return "", invalid("there is room for %d goals; delete one you no longer need first", maxGoals)
	}
	var id string
	if err := tx.QueryRow(ctx, `
		insert into goals (user_id, name, reason, reached_at)
		values ($1, $2, coalesce($3, ''), case when $4::bool then now() end) returning id::text
	`, userID, input.Name, input.Reason, input.Reached).Scan(&id); err != nil {
		return "", planningError(err)
	}
	if input.FirstStep != nil && visible(*input.FirstStep) {
		if _, err := s.CreateGoalStep(ctx, tx, userID, GoalStepInput{GoalID: &id, Title: input.FirstStep}); err != nil {
			return "", err
		}
	}
	return id, nil
}

func (s *PlanningStore) UpdateGoal(ctx context.Context, userID, id string, input GoalInput) (GoalDetail, error) {
	if input.FirstStep != nil {
		return GoalDetail{}, invalid("add a step to a goal that already exists on its own")
	}
	if err := input.check(); err != nil {
		return GoalDetail{}, err
	}
	tag, err := s.db.Exec(ctx, `
		update goals
		set name = coalesce($3, name), reason = coalesce($4, reason),
		    -- Said twice, it keeps the day it was first reached.
		    reached_at = case when $5::bool is null then reached_at when $5 then coalesce(reached_at, now()) end,
		    updated_at = now()
		where user_id = $1 and id = $2 and ($6::text is null or name = $6) and ($7::text is null or reason = $7)
	`, userID, id, input.Name, input.Reason, input.Reached, input.TypedOver.Name, input.TypedOver.Reason)
	if err != nil {
		return GoalDetail{}, planningError(err)
	}
	goal, err := s.Goal(ctx, userID, id)
	if err == nil && tag.RowsAffected() == 0 {
		err = ErrGoalChanged
	}
	return goal, err
}

// DeleteGoal takes its steps and its photo with it, and lets go of its savings.
func (s *PlanningStore) DeleteGoal(ctx context.Context, userID, id string) error {
	return s.change(ctx, `delete from goals where user_id = $1 and id = $2`, userID, id)
}

func (s *PlanningStore) CreateGoalStep(ctx context.Context, tx pgx.Tx, userID string, input GoalStepInput) (string, error) {
	if input.GoalID == nil || !IsID(*input.GoalID) {
		return "", invalid("that goal no longer exists")
	}
	if input.Title == nil {
		return "", invalid("step is required")
	}
	if err := input.check(); err != nil {
		return "", err
	}
	// Locked, so that steps added at once are counted one after the other.
	var goal string
	if err := tx.QueryRow(ctx, `select id::text from goals where user_id = $1 and id = $2 for update`, userID, input.GoalID).Scan(&goal); errors.Is(err, pgx.ErrNoRows) {
		return "", invalid("that goal no longer exists")
	} else if err != nil {
		return "", planningError(err)
	}
	var count int
	if err := tx.QueryRow(ctx, `select count(*) from goal_steps where goal_id = $1`, goal).Scan(&count); err != nil {
		return "", err
	}
	if count >= maxGoalSteps {
		return "", invalid("a goal can have %d steps; a project holds more", maxGoalSteps)
	}
	var id string
	err := tx.QueryRow(ctx, `
		insert into goal_steps (user_id, goal_id, title, done_at)
		values ($1, $2, $3, case when $4::bool then now() end) returning id::text
	`, userID, goal, input.Title, input.Done).Scan(&id)
	return id, planningError(err)
}

// GoalOfStep is the whole goal a step belongs to.
func (s *PlanningStore) GoalOfStep(ctx context.Context, userID, stepID string) (GoalDetail, error) {
	var goal string
	if err := s.db.QueryRow(ctx, `select goal_id::text from goal_steps where user_id = $1 and id = $2`, userID, stepID).Scan(&goal); err != nil {
		return GoalDetail{}, planningError(err)
	}
	return s.Goal(ctx, userID, goal)
}

func (s *PlanningStore) UpdateGoalStep(ctx context.Context, userID, id string, input GoalStepInput) (GoalDetail, error) {
	if input.GoalID != nil {
		return GoalDetail{}, invalid("a step stays with its goal")
	}
	if err := input.check(); err != nil {
		return GoalDetail{}, err
	}
	if err := s.change(ctx, `
		update goal_steps
		set title = coalesce($3, title),
		    done_at = case when $4::bool is null then done_at when $4 then coalesce(done_at, now()) end
		where user_id = $1 and id = $2
	`, userID, id, input.Title, input.Done); err != nil {
		return GoalDetail{}, err
	}
	return s.GoalOfStep(ctx, userID, id)
}

func (s *PlanningStore) DeleteGoalStep(ctx context.Context, userID, id string) error {
	return s.change(ctx, `delete from goal_steps where user_id = $1 and id = $2`, userID, id)
}

// checkPhoto takes only what the app sends: a JPEG it has already made smaller.
// The size is read from the header, so a small file that would unpack into a
// vast picture is turned away without unpacking it.
func checkPhoto(data []byte) error {
	if len(data) > maxPhotoBytes {
		return invalid("that photo is too large")
	}
	size, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || size.Width < 1 || size.Height < 1 || size.Width > maxPhotoSide || size.Height > maxPhotoSide {
		return invalid("that file is not a photo the app can keep")
	}
	return nil
}

// SetPhoto puts a photo on a goal, or at the top of Today when goalID is empty,
// in place of the one there. One statement, so two at once leave one photo.
func (s *PlanningStore) SetPhoto(ctx context.Context, userID, goalID string, data []byte) (string, error) {
	if err := checkPhoto(data); err != nil {
		return "", err
	}
	target := "(user_id) where goal_id is null"
	if goalID != "" {
		target = "(goal_id) where goal_id is not null"
	}
	// The conflict is on the goal alone, so the row found could only be another
	// person's if the goal were: the where clause then matches nothing.
	var id string
	err := s.db.QueryRow(ctx, `
		insert into photos (user_id, goal_id, data) values ($1, nullif($2, '')::uuid, $3)
		on conflict `+target+` do update set id = gen_random_uuid(), data = excluded.data, created_at = now()
		where photos.user_id = excluded.user_id
		returning id::text
	`, userID, goalID, data).Scan(&id)
	return id, planningError(err)
}

// RemovePhoto succeeds when there is none: that is what was asked for.
func (s *PlanningStore) RemovePhoto(ctx context.Context, userID, goalID string) error {
	_, err := s.db.Exec(ctx, `delete from photos where user_id = $1 and goal_id is not distinct from nullif($2, '')::uuid`, userID, goalID)
	return planningError(err)
}

func (s *PlanningStore) Photo(ctx context.Context, userID, id string) (Photo, error) {
	return one[Photo](ctx, s.db, `select id::text, data from photos where user_id = $1 and id = $2`, userID, id)
}
