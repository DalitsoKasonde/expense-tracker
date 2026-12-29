package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	maxHabits = 20
	// How far back a day can still be corrected.
	habitDaysBack = 30
)

// ErrReviewChanged is ErrNoteChanged for what was written about a week.
var ErrReviewChanged = errors.New("review was changed elsewhere")

type Habit struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Days in a row up to today, or up to yesterday while today is still open.
	Streak int `json:"streak"`
	// The last seven days, oldest first, ending today.
	Days []bool `json:"days"`
}

type Habits struct {
	Date   string  `json:"date"`
	Habits []Habit `json:"habits"`
}

type HabitInput struct {
	Name *string `json:"name,omitempty"`
}

func (input *HabitInput) check() error { return checkText("habit", input.Name, 100, true) }

// PlannedDay is how much of one day's plan was done.
type PlannedDay struct {
	Date         string `json:"date"`
	TasksDone    int    `json:"tasksDone"`
	TasksPlanned int    `json:"tasksPlanned"`
	HabitsKept   int    `json:"habitsKept"`
	HabitsDue    int    `json:"habitsDue"`
}

type DayAhead struct {
	Date  string `json:"date"`
	Tasks []Task `json:"tasks"`
}

type Week struct {
	Date string `json:"date"`
	// Fourteen days, oldest first, ending today: this week and the one it is
	// compared with.
	Days []PlannedDay `json:"days"`
	// Today and the six days after it.
	Ahead []DayAhead `json:"ahead"`
	// Chosen for a day that has passed, and still open.
	Earlier      []Task `json:"earlier"`
	HasMoreTasks bool   `json:"hasMoreTasks"`
	// Spent in the last seven days, in the person's own currency.
	Spent    int64  `json:"spent"`
	Currency string `json:"currency"`
}

type WeekReview struct {
	Week      string     `json:"week"`
	Review    string     `json:"review"`
	UpdatedAt *time.Time `json:"updatedAt"`
}

type WeekReviewInput struct {
	Review *string `json:"review,omitempty"`
	// As in TaskInput.
	TypedOver struct {
		Review *string `json:"review,omitempty"`
	} `json:"typedOver,omitzero"`
}

// $2 is today in all of these.
const habitSelect = `
	select h.id::text, h.name,
	       (select count(*) from (
	          select d.day, max(d.day) over () as latest, row_number() over (order by d.day desc) as place
	          from habit_days d where d.habit_id = h.id and d.day <= $2::date
	        ) kept where latest >= $2::date - 1 and day = latest - (place - 1)::int)::int,
	       (select array_agg(exists (select 1 from habit_days d where d.habit_id = h.id and d.day = $2::date - ago) order by ago desc)
	        from generate_series(0, 6) ago)
	from habits h
`

func (s *PlanningStore) Habits(ctx context.Context, userID, date string) (Habits, error) {
	habits, err := collect[Habit](ctx, s.db, habitSelect+`where h.user_id = $1 order by h.created_at, h.id`, userID, date)
	return Habits{Date: date, Habits: habits}, err
}

func (s *PlanningStore) Habit(ctx context.Context, userID, id, date string) (Habit, error) {
	return one[Habit](ctx, s.db, habitSelect+`where h.user_id = $1 and h.id = $3`, userID, date, id)
}

func (s *PlanningStore) CreateHabit(ctx context.Context, tx pgx.Tx, userID, date string, input HabitInput) (string, error) {
	if input.Name == nil {
		return "", invalid("habit is required")
	}
	if err := input.check(); err != nil {
		return "", err
	}
	// Counting and adding take turns, or two at once would both find room.
	if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtextextended('habits:' || $1::text, 0))`, userID); err != nil {
		return "", err
	}
	var count int
	if err := tx.QueryRow(ctx, `select count(*) from habits where user_id = $1`, userID).Scan(&count); err != nil {
		return "", err
	}
	if count >= maxHabits {
		return "", invalid("there is room for %d habits; remove one first", maxHabits)
	}
	var id string
	err := tx.QueryRow(ctx, `insert into habits (user_id, name, started_on) values ($1, $2, $3::date) returning id::text`, userID, input.Name, date).Scan(&id)
	return id, planningError(err)
}

func (s *PlanningStore) UpdateHabit(ctx context.Context, userID, id, date string, input HabitInput) (Habit, error) {
	if err := input.check(); err != nil {
		return Habit{}, err
	}
	if err := s.change(ctx, `update habits set name = coalesce($3, name) where user_id = $1 and id = $2`, userID, id, input.Name); err != nil {
		return Habit{}, err
	}
	return s.Habit(ctx, userID, id, date)
}

// DeleteHabit takes the days it was kept with it.
func (s *PlanningStore) DeleteHabit(ctx context.Context, userID, id string) error {
	return s.change(ctx, `delete from habits where user_id = $1 and id = $2`, userID, id)
}

// KeepHabit says whether a habit was kept on a day. It says which, instead of
// switching, so a request that is sent twice does no harm.
func (s *PlanningStore) KeepHabit(ctx context.Context, userID, id, date, day string, kept bool) (Habit, error) {
	today, err := time.Parse(time.DateOnly, date)
	if err != nil {
		return Habit{}, err
	}
	on, err := time.Parse(time.DateOnly, day)
	if err != nil {
		return Habit{}, invalid("date must be a date written as YYYY-MM-DD")
	}
	if on.After(today) {
		return Habit{}, invalid("that day has not come yet")
	}
	if on.Before(today.AddDate(0, 0, -habitDaysBack)) {
		return Habit{}, invalid("that day is too long ago to change")
	}
	statement := `delete from habit_days where user_id = $1 and habit_id = $2 and day = $3::date`
	if kept {
		statement = `
			insert into habit_days (habit_id, user_id, day)
			select id, user_id, $3::date from habits where user_id = $1 and id = $2
			on conflict do nothing`
	}
	if _, err := s.db.Exec(ctx, statement, userID, id, day); err != nil {
		return Habit{}, planningError(err)
	}
	// Finds nothing when the habit is gone or somebody else's.
	return s.Habit(ctx, userID, id, date)
}

// stillWanted leaves out work in projects that are finished or put away, and
// subtasks of a task that is already done. It goes with taskSelect.
const stillWanted = `coalesce(parent.status, '') <> 'done' and coalesce(project.status, 'active') = 'active'`

// plannedDays counts the fourteen days up to today. Work that was put away
// before it was finished was not missed, but what was finished still counts.
// Today's count is of what Today shows.
func (s *PlanningStore) plannedDays(ctx context.Context, userID, date string) ([]PlannedDay, error) {
	return collect[PlannedDay](ctx, s.db, `
		with days as (
		  select $2::date - ago as day from generate_series(0, 13) ago
		), planned as (
		  select t.focus_date as day, t.status = 'done' as done
		  from tasks t
		  left join tasks parent on parent.id = t.parent_id
		  left join projects project on project.id = coalesce(parent.project_id, t.project_id)
		  where t.user_id = $1 and t.focus_date between $2::date - 13 and $2::date
		    and ((t.focus_date < $2::date and t.status = 'done') or (`+stillWanted+`))
		  union all
		  select slip.day, false
		  from task_slips slip join tasks t on t.id = slip.task_id
		  -- Moved back to the day it was missed on, it is counted above.
		  where slip.user_id = $1 and slip.day between $2::date - 13 and $2::date and t.focus_date is distinct from slip.day
		)
		select days.day::text,
		       (select count(*) from planned p where p.day = days.day and p.done)::int,
		       (select count(*) from planned p where p.day = days.day)::int,
		       kept.count, kept.count + (
		         select count(*) from habits h
		         where h.user_id = $1 and h.started_on <= days.day
		           and not exists (select 1 from habit_days d where d.habit_id = h.id and d.day = days.day)
		       )::int
		from days
		cross join lateral (select count(*)::int from habit_days d where d.user_id = $1 and d.day = days.day) kept
		order by days.day
	`, userID, date)
}

// dayAhead is the day an open task belongs to: the one chosen for it, or else
// the one it is due. What is overdue belongs to today. Empty means it was
// chosen for a day that has passed and nothing else says when.
func dayAhead(today string, task Task) string {
	if task.FocusDate != nil && *task.FocusDate >= today {
		return *task.FocusDate
	}
	if task.DueDate != nil {
		return max(*task.DueDate, today)
	}
	return ""
}

func (s *PlanningStore) Week(ctx context.Context, userID, date string) (Week, error) {
	today, err := time.Parse(time.DateOnly, date)
	if err != nil {
		return Week{}, err
	}
	week := Week{Date: date, Earlier: []Task{}, Ahead: make([]DayAhead, 7)}
	places := map[string]*DayAhead{}
	for i := range week.Ahead {
		week.Ahead[i] = DayAhead{Date: today.AddDate(0, 0, i).Format(time.DateOnly), Tasks: []Task{}}
		places[week.Ahead[i].Date] = &week.Ahead[i]
	}
	if week.Days, err = s.plannedDays(ctx, userID, date); err != nil {
		return Week{}, err
	}
	tasks, err := collect[Task](ctx, s.db, taskSelect+`
		where t.user_id = $1 and t.status <> 'done' and `+stillWanted+`
		  and case when t.focus_date >= $2::date then t.focus_date <= $2::date + 6
		           else t.focus_date is not null or t.due_date <= $2::date + 6 end
		order by t.focus_date < $2::date nulls last, t.due_date nulls last, t.position, t.created_at, t.id
		limit $3
	`, userID, date, todayLimit+1)
	if err != nil {
		return Week{}, err
	}
	tasks, week.HasMoreTasks = cut(tasks, todayLimit)
	for _, task := range tasks {
		if place := places[dayAhead(date, task)]; place != nil {
			place.Tasks = append(place.Tasks, task)
		} else {
			week.Earlier = append(week.Earlier, task)
		}
	}
	// The same entries the dashboard counts as spent.
	err = s.db.QueryRow(ctx, `
		select coalesce(sum(t.amount), 0)::bigint, mine.currency
		from (select coalesce((select default_currency from user_preferences where user_id = $1), 'ZMW') as currency) mine
		left join transactions t on t.user_id = $1 and t.currency = mine.currency and t.deleted_at is null
		  and t.entry_kind in ('expense_living', 'expense_interest', 'expense_fee')
		  and t.transaction_date between $2::date - 6 and $2::date
		group by mine.currency
	`, userID, date).Scan(&week.Spent, &week.Currency)
	return week, err
}

// checkWeek takes the Monday of this week or an earlier one.
func checkWeek(date, week string) error {
	monday, err := time.Parse(time.DateOnly, week)
	if err != nil || monday.Weekday() != time.Monday || monday.Year() < 2000 {
		return invalid("a week is named by the date of its Monday")
	}
	if week > date {
		return invalid("that week has not come yet")
	}
	return nil
}

func (s *PlanningStore) WeekReview(ctx context.Context, userID, week, date string) (WeekReview, error) {
	if err := checkWeek(date, week); err != nil {
		return WeekReview{}, err
	}
	review, err := one[WeekReview](ctx, s.db, `select week::text, review, updated_at from week_reviews where user_id = $1 and week = $2::date`, userID, week)
	if errors.Is(err, ErrNotFound) {
		// Every week can be written about, so one without a word is not missing.
		return WeekReview{Week: week}, nil
	}
	return review, err
}

func (s *PlanningStore) UpdateWeekReview(ctx context.Context, userID, week, date string, input WeekReviewInput) (WeekReview, error) {
	if err := errors.Join(checkWeek(date, week), checkText("review", input.Review, 5_000, false)); err != nil {
		return WeekReview{}, err
	}
	if input.Review == nil {
		return WeekReview{}, invalid("review is required")
	}
	tag, err := s.db.Exec(ctx, `
		insert into week_reviews as saved (user_id, week, review) values ($1, $2::date, $3)
		on conflict (user_id, week) do update set review = excluded.review, updated_at = now()
		where $4::text is null or saved.review = $4 or saved.review = excluded.review
	`, userID, week, input.Review, input.TypedOver.Review)
	if err != nil {
		return WeekReview{}, planningError(err)
	}
	review, err := s.WeekReview(ctx, userID, week, date)
	if err == nil && tag.RowsAffected() == 0 {
		err = ErrReviewChanged
	}
	return review, err
}
