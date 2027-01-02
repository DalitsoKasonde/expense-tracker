package store

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// PlanningStore keeps projects, tasks, notes, goals, habits and weeks. Nothing here touches money.
type PlanningStore struct {
	db *pgxpool.Pool
}

func NewPlanningStore(db *pgxpool.Pool) *PlanningStore {
	return &PlanningStore{db: db}
}

type Project struct {
	ID          string  `json:"id"`
	Name        string  `json:"name"`
	Area        string  `json:"area"`
	Description string  `json:"description"`
	Status      string  `json:"status"`
	DueDate     *string `json:"dueDate"`
	// The open task due soonest, or the first on its board when none has a date.
	NextTask      *string `json:"nextTask"`
	OpenTaskCount int     `json:"openTaskCount"`
	DoneTaskCount int     `json:"doneTaskCount"`
	// What the whole project may cost, if that was decided.
	BudgetMinor    *int64  `json:"budgetMinor"`
	BudgetCurrency *string `json:"budgetCurrency"`
	// By currency, and never added up: there is no rate to do it at.
	Spent     []CurrencySpent `json:"spent"`
	CreatedAt time.Time       `json:"createdAt"`
	UpdatedAt time.Time       `json:"updatedAt"`
}

type Task struct {
	ID               string     `json:"id"`
	ProjectID        *string    `json:"projectId"`
	ProjectName      *string    `json:"projectName"`
	ProjectArea      *string    `json:"projectArea"`
	ParentID         *string    `json:"parentId"`
	ParentTitle      *string    `json:"parentTitle"`
	Title            string     `json:"title"`
	Details          string     `json:"details"`
	Status           string     `json:"status"`
	DueDate          *string    `json:"dueDate"`
	FocusDate        *string    `json:"focusDate"`
	CompletedAt      *time.Time `json:"completedAt"`
	SubtaskCount     int        `json:"subtaskCount"`
	DoneSubtaskCount int        `json:"doneSubtaskCount"`
	CreatedAt        time.Time  `json:"createdAt"`
	UpdatedAt        time.Time  `json:"updatedAt"`
	Repeats          *string    `json:"repeats"`
	// The date its schedule is counted from.
	RepeatsFrom *string `json:"repeatsFrom"`
	// How many days before it is due to send an email.
	RemindDays *int `json:"remindDays"`
	// When the one that follows this is due, once this is finished.
	NextDue *string `json:"nextDue"`
	// "work" or "personal": its project's, or its own when it is in none.
	Area string `json:"area"`
}

// TaskDetail answers everything asked of one task, so what a client keeps of it
// never loses the subtasks after a change.
type TaskDetail struct {
	Task
	Subtasks []Task `json:"subtasks"`
}

type Note struct {
	ID          string  `json:"id"`
	ProjectID   *string `json:"projectId"`
	ProjectName *string `json:"projectName"`
	Title       string  `json:"title"`
	Body        string  `json:"body"`
	Pinned      bool    `json:"pinned"`
	// Goes up with every edit of the words. An edit names the one it started from.
	Version   int32     `json:"version"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
	Area      string    `json:"area"`
}

// NoteSummary is a note in a list. It has no body and no version, so that the
// start of a note cannot be saved back in place of all of it.
type NoteSummary struct {
	ID          string    `json:"id"`
	ProjectID   *string   `json:"projectId"`
	ProjectName *string   `json:"projectName"`
	Title       string    `json:"title"`
	Preview     string    `json:"preview"`
	Shortened   bool      `json:"shortened"`
	Pinned      bool      `json:"pinned"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
	Area        string    `json:"area"`
}

// Clearable is a field that can be left alone, set, or cleared. An empty value
// and null both clear it: answers use null for "none", so clients send it back.
type Clearable struct{ value *string }

func (c *Clearable) UnmarshalJSON(data []byte) error {
	var value *string
	if err := json.Unmarshal(data, &value); err != nil {
		return err
	}
	if value == nil {
		value = new(string)
	}
	c.value = value
	return nil
}

func (c Clearable) MarshalJSON() ([]byte, error) { return json.Marshal(c.value) }

func (c Clearable) set() bool { return c.value != nil && *c.value != "" }

// In the inputs below, a field that was not sent is left as it is.

type ProjectInput struct {
	Name        *string   `json:"name,omitempty"`
	Area        *string   `json:"area,omitempty"`
	Description *string   `json:"description,omitempty"`
	Status      *string   `json:"status,omitempty"`
	DueDate     Clearable `json:"dueDate,omitzero"`
	// Zero for no budget.
	BudgetMinor    *int64  `json:"budgetMinor,omitempty"`
	BudgetCurrency *string `json:"budgetCurrency,omitempty"`
}

type TaskInput struct {
	Title     *string   `json:"title,omitempty"`
	Details   *string   `json:"details,omitempty"`
	ProjectID Clearable `json:"projectId,omitzero"`
	// Only when creating: a subtask stays with its task.
	ParentID  Clearable `json:"parentId,omitzero"`
	Status    *string   `json:"status,omitempty"`
	DueDate   Clearable `json:"dueDate,omitzero"`
	FocusDate Clearable `json:"focusDate,omitzero"`
	// Empty for a task that does not repeat.
	Repeats *string `json:"repeats,omitempty"`
	// Minus one for no email.
	RemindDays *int `json:"remindDays,omitempty"`
	// Counts only while it is in no project.
	Area *string `json:"area,omitempty"`
	// Only when changing: puts it at the head of its day's list.
	First bool `json:"first,omitempty"`
	// Only when changing: the words as they were when the person began typing
	// over them. It stops one device from silently replacing another's.
	TypedOver struct {
		Title   *string `json:"title,omitempty"`
		Details *string `json:"details,omitempty"`
	} `json:"typedOver,omitzero"`
}

type NoteInput struct {
	Title     *string   `json:"title,omitempty"`
	Body      *string   `json:"body,omitempty"`
	ProjectID Clearable `json:"projectId,omitzero"`
	Pinned    *bool     `json:"pinned,omitempty"`
	// Counts only while it is in no project.
	Area *string `json:"area,omitempty"`
	// The version the person was looking at, needed to change the words. It stops
	// one device from silently replacing what was written on another.
	Version *int32 `json:"version,omitempty"`
}

var errEmptyNote = invalid("write a title or some text first")

// ErrNoteChanged means a note was edited elsewhere since it was opened.
var ErrNoteChanged = errors.New("note was changed elsewhere")

// ErrTaskChanged means a task's words were edited elsewhere since typing began.
var ErrTaskChanged = errors.New("task was changed elsewhere")

// ErrGoalChanged is the same for a goal.
var ErrGoalChanged = errors.New("goal was changed elsewhere")

// visible is false for text that would look empty, including characters that
// take no space.
func visible(text string) bool {
	return strings.ContainsFunc(text, func(r rune) bool { return unicode.IsGraphic(r) && !unicode.IsSpace(r) })
}

func checkText(label string, value *string, limit int, required bool) error {
	if value == nil {
		return nil
	}
	if required {
		*value = strings.TrimSpace(*value)
		if !visible(*value) {
			return invalid("%s is required", label)
		}
	}
	// PostgreSQL text cannot hold a zero byte.
	if !utf8.ValidString(*value) || strings.ContainsRune(*value, 0) {
		return invalid("%s contains a character that cannot be saved", label)
	}
	if utf8.RuneCountInString(*value) > limit {
		return invalid("%s must be %d characters or fewer", label, limit)
	}
	return nil
}

// checkTyped is for a name that is saved while it is being typed. It has to say
// something, but the space just typed after a word is kept: taken away, the next
// word would join on to the last.
func checkTyped(label string, value *string, limit int) error {
	if value == nil {
		return nil
	}
	if !visible(*value) {
		return invalid("%s is required", label)
	}
	return checkText(label, value, limit, false)
}

func checkDate(label string, field Clearable) error {
	if !field.set() {
		return nil
	}
	// PostgreSQL has no year 0, which Go accepts.
	if date, err := time.Parse(time.DateOnly, *field.value); err != nil || date.Year() < 1 {
		return invalid("%s must be a date written as YYYY-MM-DD", label)
	}
	return nil
}

var uuidPattern = regexp.MustCompile(`^(?i)[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$`)

// IsID reports whether text could be the id of anything.
func IsID(text string) bool { return uuidPattern.MatchString(text) }

func checkLink(label string, field Clearable) error {
	if field.set() && !IsID(*field.value) {
		return invalid("that %s no longer exists", label)
	}
	return nil
}

func checkChoice(label string, value *string, choices ...string) error {
	if value == nil {
		return nil
	}
	for _, choice := range choices {
		if *value == choice {
			return nil
		}
	}
	return invalid("%s must be one of: %s", label, strings.Join(choices, ", "))
}

func (input *ProjectInput) check() error {
	return errors.Join(
		checkText("name", input.Name, 200, true),
		checkText("description", input.Description, 10_000, false),
		checkChoice("area", input.Area, "personal", "work"),
		checkChoice("status", input.Status, "active", "on_hold", "done", "archived"),
		checkDate("dueDate", input.DueDate),
		input.checkBudget(),
	)
}

func (input *TaskInput) check() error {
	return errors.Join(
		checkTyped("title", input.Title, 300),
		checkText("details", input.Details, 10_000, false),
		checkChoice("status", input.Status, "todo", "doing", "done"),
		checkDate("dueDate", input.DueDate),
		checkDate("focusDate", input.FocusDate),
		checkLink("project", input.ProjectID),
		checkLink("task", input.ParentID),
		checkChoice("area", input.Area, "personal", "work"),
		input.checkRepeat(),
	)
}

func (input *NoteInput) check() error {
	return errors.Join(
		checkText("title", input.Title, 300, false),
		checkText("body", input.Body, 100_000, false),
		checkLink("project", input.ProjectID),
		checkChoice("area", input.Area, "personal", "work"),
	)
}

// planningError turns what the database refused into something the person can
// act on. An id that is not one names nothing, so it is simply not found.
func planningError(err error) error {
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	var pgErr *pgconn.PgError
	if !errors.As(err, &pgErr) {
		return err
	}
	switch {
	case pgErr.ConstraintName == "tasks_project_fkey" || pgErr.ConstraintName == "notes_project_fkey" || pgErr.ConstraintName == "transactions_project_fkey":
		return invalid("that project no longer exists")
	// Deleted on another device in the same moment.
	case pgErr.ConstraintName == "photos_goal_fkey" || pgErr.ConstraintName == "habit_days_habit_fkey" || pgErr.ConstraintName == "task_slips_task_fkey":
		return ErrNotFound
	case pgErr.ConstraintName == "tasks_repeats_dated":
		return invalid("only a task with a due date can repeat, and a subtask cannot")
	case pgErr.ConstraintName == "tasks_remind_dated":
		return invalid("choose a due date first, so that there is a day to remind you of")
	case pgErr.ConstraintName == "tasks_subtask_project":
		return invalid("a subtask is always in the same project as its task")
	case pgErr.ConstraintName == "notes_not_empty":
		return errEmptyNote
	case pgErr.Code == "22P02" || pgErr.Code == "22021":
		return ErrNotFound
	}
	return err
}

// planningDB is a pool or a transaction.
type planningDB interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

func collect[T any](ctx context.Context, db planningDB, sql string, args ...any) ([]T, error) {
	rows, err := db.Query(ctx, sql, args...)
	if err != nil {
		return nil, planningError(err)
	}
	items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[T])
	if err != nil {
		return nil, planningError(err)
	}
	return items, nil
}

func one[T any](ctx context.Context, db planningDB, sql string, args ...any) (T, error) {
	items, err := collect[T](ctx, db, sql, args...)
	if err != nil {
		var none T
		return none, err
	}
	if len(items) == 0 {
		var none T
		return none, ErrNotFound
	}
	return items[0], nil
}

// Subtasks are left out of a project's counts: they are steps of a task, and
// counting both would make a project look less finished for being planned.
const projectSelect = `
	select p.id::text, p.name, p.area, p.description, p.status, p.due_date::text,
	       (select t.title from tasks t where t.project_id = p.id and t.status <> 'done'
	        order by t.due_date nulls last, t.status, t.position, t.created_at, t.id limit 1),
	       (select count(*) from tasks t where t.project_id = p.id and t.status <> 'done')::int,
	       (select count(*) from tasks t where t.project_id = p.id and t.status = 'done')::int,
	       p.budget_minor, p.budget_currency,
	       coalesce((select jsonb_agg(jsonb_build_object('currency', spent.currency, 'spentMinor', spent.minor) order by spent.currency) from (
	         select t.currency, sum(t.amount)::bigint as minor from transactions t
	         where t.project_id = p.id and t.deleted_at is null group by t.currency
	       ) spent), '[]'),
	       p.created_at, p.updated_at
	from projects p
`

func (s *PlanningStore) Projects(ctx context.Context, userID, status string) ([]Project, error) {
	return collect[Project](ctx, s.db, projectSelect+`
		where p.user_id = $1 and ($2 = '' or p.status = $2)
		order by p.status, p.due_date nulls last, lower(p.name), p.id
	`, userID, status)
}

func (s *PlanningStore) Project(ctx context.Context, userID, id string) (Project, error) {
	return one[Project](ctx, s.db, projectSelect+`where p.user_id = $1 and p.id = $2`, userID, id)
}

func (s *PlanningStore) CreateProject(ctx context.Context, tx pgx.Tx, userID string, input ProjectInput) (string, error) {
	if input.Name == nil {
		return "", invalid("name is required")
	}
	if err := input.check(); err != nil {
		return "", err
	}
	var id string
	if err := tx.QueryRow(ctx, `
		insert into projects (user_id, name, area, description, status, due_date, budget_minor, budget_currency)
		values ($1, $2, coalesce($3, 'personal'), coalesce($4, ''), coalesce($5, 'active'), nullif($6::text, '')::date,
		        nullif($7::bigint, 0), case when $7 > 0 then $8::text end)
		returning id::text
	`, userID, input.Name, input.Area, input.Description, input.Status, input.DueDate.value, input.BudgetMinor, input.BudgetCurrency).Scan(&id); err != nil {
		return "", planningError(err)
	}
	return id, nil
}

func (s *PlanningStore) UpdateProject(ctx context.Context, userID, id string, input ProjectInput) (Project, error) {
	if err := input.check(); err != nil {
		return Project{}, err
	}
	tag, err := s.db.Exec(ctx, `
		update projects
		set name = coalesce($3, name), area = coalesce($4, area), description = coalesce($5, description),
		    status = coalesce($6, status),
		    due_date = case when $7::text is null then due_date else nullif($7, '')::date end,
		    budget_minor = case when $8::bigint is null then budget_minor else nullif($8, 0) end,
		    budget_currency = case when $8 is null then budget_currency when $8 > 0 then $9::text end,
		    updated_at = now()
		where user_id = $1 and id = $2
	`, userID, id, input.Name, input.Area, input.Description, input.Status, input.DueDate.value, input.BudgetMinor, input.BudgetCurrency)
	if err != nil {
		return Project{}, planningError(err)
	}
	if tag.RowsAffected() == 0 {
		return Project{}, ErrNotFound
	}
	return s.Project(ctx, userID, id)
}

// lockBoard makes changes to the order of one person's tasks take turns. Each
// touches many rows, so two at once could lock each other out.
func lockBoard(ctx context.Context, tx pgx.Tx, userID string) error {
	_, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtextextended('board:' || $1::text, 0))`, userID)
	return err
}

// DeleteProject keeps the project's tasks and notes, without a project.
func (s *PlanningStore) DeleteProject(ctx context.Context, userID, id string) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if err := lockBoard(ctx, tx, userID); err != nil {
		return err
	}
	// What was in it is kept, and stays in the space it was seen in.
	for _, table := range []string{"tasks", "notes"} {
		if _, err := tx.Exec(ctx, `update `+table+` t set area = p.area from projects p where p.user_id = $1 and p.id = $2 and t.project_id = p.id`, userID, id); err != nil {
			return planningError(err)
		}
	}
	tag, err := tx.Exec(ctx, `delete from projects where user_id = $1 and id = $2`, userID, id)
	if err != nil {
		return planningError(err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return tx.Commit(ctx)
}

// change runs a statement that has to find the row it is about.
func (s *PlanningStore) change(ctx context.Context, sql string, args ...any) error {
	tag, err := s.db.Exec(ctx, sql, args...)
	if err != nil {
		return planningError(err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// A subtask goes with its task. It goes with taskSelect.
const taskArea = `coalesce(project.area, parent.area, t.area)`

const taskSelect = `
	select t.id::text, project.id::text, project.name, project.area, parent.id::text, parent.title,
	       t.title, t.details, t.status, t.due_date::text, t.focus_date::text, t.completed_at,
	       (select count(*) from tasks c where c.parent_id = t.id)::int,
	       (select count(*) from tasks c where c.parent_id = t.id and c.status = 'done')::int,
	       t.created_at, t.updated_at, t.repeats, t.repeats_from::text, t.remind_days, follower.due_date::text,
	       ` + taskArea + `
	from tasks t
	left join tasks follower on follower.id = t.next_id
	left join tasks parent on parent.id = t.parent_id
	left join projects project on project.id = coalesce(parent.project_id, t.project_id)
`

// What is being worked on, then what is to do, each in the order the person
// arranged; then what is done, newest first.
const taskOrder = `
	order by case t.status when 'doing' then 0 when 'todo' then 1 else 2 end, t.completed_at desc nulls first, t.position, t.created_at, t.id
`

type TaskFilter struct {
	// A project's id, "none" for tasks without one, or empty for all of them.
	Project string
	// "open", one status, or empty for all of them.
	Status string
	Page   Page
}

// Page is one part of a list. Things added or finished between two parts can
// repeat an item or pass one over, so clients keep items by id.
type Page struct{ Limit, Offset int }

// cut takes one more than was asked for as the sign that there are more.
func cut[T any](items []T, limit int) ([]T, bool) {
	if len(items) > limit {
		return items[:limit], true
	}
	return items, false
}

// Tasks lists tasks without their subtasks, and says whether there are more.
func (s *PlanningStore) Tasks(ctx context.Context, userID string, filter TaskFilter) ([]Task, bool, error) {
	items, err := collect[Task](ctx, s.db, taskSelect+`
		where t.user_id = $1 and t.parent_id is null
		  and case $2 when '' then true when 'none' then t.project_id is null else t.project_id::text = lower($2) end
		  and case $3 when '' then true when 'open' then t.status <> 'done' else t.status = $3 end
	`+taskOrder+` limit $4 offset $5`, userID, filter.Project, filter.Status, filter.Page.Limit+1, filter.Page.Offset)
	if err != nil {
		return nil, false, err
	}
	items, more := cut(items, filter.Page.Limit)
	return items, more, nil
}

func (s *PlanningStore) Task(ctx context.Context, userID, id string) (TaskDetail, error) {
	task, err := one[Task](ctx, s.db, taskSelect+`where t.user_id = $1 and t.id = $2`, userID, id)
	if err != nil {
		return TaskDetail{}, err
	}
	// Kept in the order they were written, done or not, so a checklist stays put.
	subtasks, err := collect[Task](ctx, s.db, taskSelect+`where t.user_id = $1 and t.parent_id = $2 order by t.created_at, t.id`, userID, id)
	return TaskDetail{task, subtasks}, err
}

func (s *PlanningStore) CreateTask(ctx context.Context, tx pgx.Tx, userID string, input TaskInput) (string, error) {
	if input.Title == nil {
		return "", invalid("title is required")
	}
	if err := input.check(); err != nil {
		return "", err
	}
	// Written in one go, so what surrounds it was not meant.
	*input.Title = strings.TrimSpace(*input.Title)
	if input.ParentID.set() {
		var isSubtask bool
		err := tx.QueryRow(ctx, `
			select parent_id is not null from tasks where user_id = $1 and id = $2 for key share
		`, userID, input.ParentID.value).Scan(&isSubtask)
		if err = planningError(err); errors.Is(err, ErrNotFound) {
			return "", invalid("that task no longer exists")
		}
		if err != nil {
			return "", err
		}
		if isSubtask {
			return "", invalid("a subtask cannot have subtasks of its own")
		}
	}
	var id string
	if err := tx.QueryRow(ctx, `
		insert into tasks (user_id, title, details, project_id, parent_id, status, due_date, focus_date, repeats, repeats_from, remind_days, completed_at, area, position)
		values ($1, $2, coalesce($3, ''), nullif($4::text, '')::uuid, nullif($5::text, '')::uuid, coalesce($6::text, 'todo'),
		        nullif($7::text, '')::date, nullif($8::text, '')::date,
		        nullif($9::text, ''), case when $9::text <> '' then nullif($7::text, '')::date end, nullif($10::integer, -1),
		        case when $6::text = 'done' then now() end, coalesce($11::text, 'personal'),
		        (select coalesce(max(position), 0) + 1 from tasks where user_id = $1 and status = coalesce($6::text, 'todo')))
		returning id::text
	`, userID, input.Title, input.Details, input.ProjectID.value, input.ParentID.value, input.Status, input.DueDate.value, input.FocusDate.value, input.Repeats, input.RemindDays, input.Area).Scan(&id); err != nil {
		return "", planningError(err)
	}
	return id, nil
}

// UpdateTask is told today's date to know which plans have gone by.
func (s *PlanningStore) UpdateTask(ctx context.Context, userID, id, date string, input TaskInput) (TaskDetail, error) {
	if input.ParentID.value != nil {
		return TaskDetail{}, invalid("a subtask cannot be moved to another task")
	}
	if err := input.check(); err != nil {
		return TaskDetail{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return TaskDetail{}, err
	}
	defer tx.Rollback(ctx)
	// Filing a task locks its project, which deleting that project has locked
	// already while it waits for the task.
	if err := lockBoard(ctx, tx, userID); err != nil {
		return TaskDetail{}, err
	}
	before, err := taskStatus(ctx, tx, userID, id)
	if err != nil {
		return TaskDetail{}, err
	}
	// Read before the change, and kept only if the change goes through.
	if input.FocusDate.value != nil {
		if _, err := tx.Exec(ctx, `
			insert into task_slips (task_id, user_id, day)
			select id, user_id, focus_date from tasks
			where user_id = $1 and id = $2 and status <> 'done' and focus_date < $3::date
			  and focus_date is distinct from nullif($4, '')::date
			on conflict do nothing
		`, userID, id, date, input.FocusDate.value); err != nil {
			return TaskDetail{}, planningError(err)
		}
	}
	// A task that changes column or project joins the end of the new one.
	tag, err := tx.Exec(ctx, `
		update tasks
		set title = coalesce($3, title), details = coalesce($4, details),
		    project_id = case when $5::text is null then project_id else nullif($5, '')::uuid end,
		    status = coalesce($6, status),
		    due_date = case when $7::text is null then due_date else nullif($7, '')::date end,
		    focus_date = case when $8::text is null then focus_date else nullif($8, '')::date end,
		    -- Without a due date there is nothing to count from. A new date or a new
		    -- way of repeating starts the schedule again.
		    repeats = case when $7::text = '' then null else nullif(coalesce($11::text, repeats), '') end,
		    repeats_from = case
		      when $7::text = '' or coalesce($11::text, repeats, '') = '' then null
		      when coalesce($11::text, repeats) = repeats and coalesce(nullif($7::text, '')::date, due_date) = due_date then repeats_from
		      else coalesce(nullif($7::text, '')::date, due_date) end,
		    remind_days = case when $7::text = '' then null else nullif(coalesce($12::integer, remind_days), -1) end,
		    completed_at = case when coalesce($6, status) = 'done' then coalesce(completed_at, now()) end,
		    chosen_at = case
		      when $14 then (select min(coalesce(o.chosen_at, o.created_at)) - interval '1 millisecond' from tasks o
		                     where o.user_id = $1 and o.focus_date = coalesce(nullif($8, '')::date, tasks.focus_date))
		      when nullif($8, '')::date is distinct from focus_date and nullif($8, '') is not null then now()
		      else chosen_at end,
		    -- Taken out of a project, it stays in the space it was seen in.
		    area = coalesce($13::text, case when $5::text is not null then (select p.area from projects p where p.id = project_id) end, area),
		    position = case when coalesce($6, status) = status and ($5::text is null or nullif($5, '')::uuid is not distinct from project_id) then position
		                    else (select coalesce(max(o.position), 0) + 1 from tasks o where o.user_id = $1 and o.status = coalesce($6, tasks.status)) end,
		    updated_at = now()
		where user_id = $1 and id = $2 and ($9::text is null or title = $9) and ($10::text is null or details = $10)
	`, userID, id, input.Title, input.Details, input.ProjectID.value, input.Status, input.DueDate.value, input.FocusDate.value,
		input.TypedOver.Title, input.TypedOver.Details, input.Repeats, input.RemindDays, input.Area, input.First)
	if err != nil {
		return TaskDetail{}, planningError(err)
	}
	if tag.RowsAffected() == 0 {
		// Gives the connection back before reading, which needs one too.
		if err := tx.Rollback(ctx); err != nil {
			return TaskDetail{}, err
		}
		task, err := s.Task(ctx, userID, id)
		if err == nil {
			err = ErrTaskChanged
		}
		return task, err
	}
	if err := carryOn(ctx, tx, userID, id, before, date); err != nil {
		return TaskDetail{}, err
	}
	return s.settled(ctx, tx, userID, id)
}

func (s *PlanningStore) DeleteTask(ctx context.Context, userID, id string) error {
	return s.change(ctx, `delete from tasks where user_id = $1 and id = $2`, userID, id)
}

// MoveTask puts a task in a column of its project's board, before another task
// or, when none is named, at the end.
func (s *PlanningStore) MoveTask(ctx context.Context, userID, id, date, status, beforeID string) (TaskDetail, error) {
	if err := checkChoice("status", &status, "todo", "doing", "done"); err != nil {
		return TaskDetail{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return TaskDetail{}, err
	}
	defer tx.Rollback(ctx)
	if err := lockBoard(ctx, tx, userID); err != nil {
		return TaskDetail{}, err
	}
	task, err := one[Task](ctx, tx, taskSelect+`where t.user_id = $1 and t.id = $2`, userID, id)
	if err != nil {
		return TaskDetail{}, err
	}
	if task.ParentID != nil {
		return TaskDetail{}, invalid("subtasks are not on the board")
	}
	// Dropped where it was picked up.
	if strings.EqualFold(task.ID, beforeID) && task.Status == status {
		return s.settled(ctx, tx, userID, task.ID)
	}
	column, err := collect[struct{ ID string }](ctx, tx, `
		select t.id::text from tasks t
		where t.user_id = $1 and t.parent_id is null and t.project_id is not distinct from $2::uuid and t.status = $3 and t.id <> $4
	`+taskOrder, userID, task.ProjectID, status, task.ID)
	if err != nil {
		return TaskDetail{}, err
	}
	order := make([]string, 0, len(column)+1)
	placed := false
	for _, other := range column {
		if strings.EqualFold(other.ID, beforeID) {
			order, placed = append(order, task.ID), true
		}
		order = append(order, other.ID)
	}
	if !placed {
		// The task named may have been moved or deleted on another device, or be
		// in another project, which has an order of its own. The end of the right
		// column is a better answer than an error.
		order = append(order, task.ID)
	}
	if _, err := tx.Exec(ctx, `
		update tasks
		set status = $3, completed_at = case when $3 = 'done' then coalesce(completed_at, now()) end, updated_at = now()
		where user_id = $1 and id = $2 and status <> $3
	`, userID, task.ID, status); err != nil {
		return TaskDetail{}, planningError(err)
	}
	// What is done is shown by when it was finished, so has no order to keep.
	if status != "done" {
		if _, err := tx.Exec(ctx, `
			update tasks t set position = o.position
			from unnest($2::uuid[]) with ordinality as o(id, position)
			where t.user_id = $1 and t.id = o.id and t.position <> o.position
		`, userID, order); err != nil {
			return TaskDetail{}, err
		}
	}
	if err := carryOn(ctx, tx, userID, task.ID, task.Status, date); err != nil {
		return TaskDetail{}, err
	}
	return s.settled(ctx, tx, userID, task.ID)
}

// settled ends the transaction before reading, which needs a connection too.
func (s *PlanningStore) settled(ctx context.Context, tx pgx.Tx, userID, id string) (TaskDetail, error) {
	if err := tx.Commit(ctx); err != nil {
		return TaskDetail{}, err
	}
	return s.Task(ctx, userID, id)
}

const notePreview = 280

func (s *PlanningStore) Notes(ctx context.Context, userID, project, area, query string, page Page) ([]NoteSummary, bool, error) {
	items, err := collect[NoteSummary](ctx, s.db, `
		select n.id::text, n.project_id::text, p.name, n.title, left(n.body, $5), length(n.body) > $5, n.pinned, n.created_at, n.updated_at, coalesce(p.area, n.area)
		from notes n left join projects p on p.id = n.project_id
		where n.user_id = $1
		  and case $2 when '' then true when 'none' then n.project_id is null else n.project_id::text = lower($2) end
		  and ($3 = '' or strpos(lower(n.title || ' ' || n.body), lower($3)) > 0)
		  and ($7 = '' or coalesce(p.area, n.area) = $7)
		order by n.pinned desc, n.updated_at desc, n.id
		limit $4 offset $6
	`, userID, project, query, page.Limit+1, notePreview, page.Offset, area)
	if err != nil {
		return nil, false, err
	}
	items, more := cut(items, page.Limit)
	return items, more, nil
}

const noteColumns = `n.id::text, n.project_id::text, p.name, n.title, n.body, n.pinned, n.version, n.created_at, n.updated_at, coalesce(p.area, n.area)`

func (s *PlanningStore) Note(ctx context.Context, userID, id string) (Note, error) {
	return one[Note](ctx, s.db, `
		select `+noteColumns+`
		from notes n left join projects p on p.id = n.project_id
		where n.user_id = $1 and n.id = $2
	`, userID, id)
}

func (s *PlanningStore) CreateNote(ctx context.Context, tx pgx.Tx, userID string, input NoteInput) (string, error) {
	if err := input.check(); err != nil {
		return "", err
	}
	if !(input.Title != nil && visible(*input.Title)) && !(input.Body != nil && visible(*input.Body)) {
		return "", errEmptyNote
	}
	var id string
	if err := tx.QueryRow(ctx, `
		insert into notes (user_id, title, body, project_id, pinned, area)
		values ($1, coalesce($2, ''), coalesce($3, ''), nullif($4::text, '')::uuid, coalesce($5, false), coalesce($6::text, 'personal'))
		returning id::text
	`, userID, input.Title, input.Body, input.ProjectID.value, input.Pinned, input.Area).Scan(&id); err != nil {
		return "", planningError(err)
	}
	return id, nil
}

func (s *PlanningStore) UpdateNote(ctx context.Context, userID, id string, input NoteInput) (Note, error) {
	if err := input.check(); err != nil {
		return Note{}, err
	}
	edits := input.Title != nil || input.Body != nil
	if edits && input.Version == nil {
		return Note{}, invalid("open the note again before changing it")
	}
	// Pinning or filing a note is not an edit: it does not make one that is open
	// look out of date, and can be done from an old copy.
	if !edits {
		input.Version = nil
	}
	// Answered by the statement that saved it. Read afterwards, it could be what
	// another device wrote since, with a version that lets this one replace it.
	note, err := one[Note](ctx, s.db, `
		with n as (update notes
		set title = coalesce($3, title), body = coalesce($4, body),
		    project_id = case when $5::text is null then project_id else nullif($5, '')::uuid end,
		    pinned = coalesce($6, pinned),
		    area = coalesce($9::text, case when $5::text is not null then (select p.area from projects p where p.id = project_id) end, area),
		    version = case when $8 then version + 1 else version end,
		    updated_at = case when $8 then now() else updated_at end
		where user_id = $1 and id = $2 and ($7::int is null or version = $7)
		returning *)
		select `+noteColumns+` from n left join projects p on p.id = n.project_id
	`, userID, id, input.Title, input.Body, input.ProjectID.value, input.Pinned, input.Version, edits, input.Area)
	if errors.Is(err, ErrNotFound) {
		if _, err = s.Note(ctx, userID, id); err == nil {
			err = ErrNoteChanged
		}
	}
	return note, err
}

func (s *PlanningStore) DeleteNote(ctx context.Context, userID, id string) error {
	return s.change(ctx, `delete from notes where user_id = $1 and id = $2`, userID, id)
}

// Today is what needs attention on one day. A task is in exactly one list.
type Today struct {
	Date string `json:"date"`
	// Chosen for today, including what is already done.
	Focus    []Task `json:"focus"`
	Overdue  []Task `json:"overdue"`
	DueToday []Task `json:"dueToday"`
	// Chosen for an earlier day and still open. Offered, never moved by itself.
	Earlier []Task `json:"earlier"`
	// There were too many to show all of them. What was chosen for today is kept.
	HasMoreTasks bool          `json:"hasMoreTasks"`
	Projects     []Project     `json:"projects"`
	Notes        []NoteSummary `json:"notes"`
	// What is still to reach.
	Goals []Goal `json:"goals"`
	// The person's own photo for the top of the page.
	PhotoID *string `json:"photoId"`
	Habits  []Habit `json:"habits"`
	// As in Week.
	Days []PlannedDay `json:"days"`
	// Late, or due within days.
	Bills []Bill `json:"bills"`
	// When the money may run out, for someone who has said what they expect.
	Short *RunningShort `json:"short"`
	// Whether there is anything for work, and so two spaces to choose between.
	HasWork bool `json:"hasWork"`
}

const todayLimit = 500

func arrangeToday(date string, tasks []Task) Today {
	today := Today{Date: date, Focus: []Task{}, Overdue: []Task{}, DueToday: []Task{}, Earlier: []Task{}}
	for _, task := range tasks {
		switch {
		case task.FocusDate != nil && *task.FocusDate == date:
			today.Focus = append(today.Focus, task)
		case task.Status == "done":
		case task.DueDate != nil && *task.DueDate < date:
			today.Overdue = append(today.Overdue, task)
		case task.DueDate != nil && *task.DueDate == date:
			today.DueToday = append(today.DueToday, task)
		case task.FocusDate != nil && *task.FocusDate < date:
			today.Earlier = append(today.Earlier, task)
		}
	}
	return today
}

// Today leaves out work in projects that are finished or put away, and subtasks
// of a task that is already done. Given an area, it has only that one's tasks,
// projects and notes.
func (s *PlanningStore) Today(ctx context.Context, userID, date, area string) (Today, error) {
	tasks, err := collect[Task](ctx, s.db, taskSelect+`
		where t.user_id = $1
		  and (t.focus_date = $2::date or (t.status <> 'done' and (t.due_date <= $2::date or t.focus_date < $2::date)))
		  and `+stillWanted+` and ($4 = '' or `+taskArea+` = $4)
		order by t.focus_date is distinct from $2::date,
		         -- A task that is done keeps its place, or the next would move up
		         -- and a day of three things would never end.
		         case when t.focus_date = $2::date then coalesce(t.chosen_at, t.created_at) end,
		         t.due_date nulls last, t.position, t.created_at, t.id
		limit $3
	`, userID, date, todayLimit+1, area)
	if err != nil {
		return Today{}, err
	}
	tasks, more := cut(tasks, todayLimit)
	today := arrangeToday(date, tasks)
	today.HasMoreTasks = more
	if today.Projects, err = s.Projects(ctx, userID, "active"); err != nil {
		return Today{}, err
	}
	if area != "" {
		today.Projects = slices.DeleteFunc(today.Projects, func(project Project) bool { return project.Area != area })
	}
	if today.Notes, _, err = s.Notes(ctx, userID, "", area, "", Page{Limit: 5}); err != nil {
		return Today{}, err
	}
	if today.Goals, err = s.Goals(ctx, userID, false); err != nil {
		return Today{}, err
	}
	habits, err := s.Habits(ctx, userID, date)
	if err != nil {
		return Today{}, err
	}
	today.Habits = habits.Habits
	if today.Days, err = s.plannedDays(ctx, userID, date); err != nil {
		return Today{}, err
	}
	if today.Bills, err = s.billsSoon(ctx, userID, date); err != nil {
		return Today{}, err
	}
	if today.Short, err = s.runningShort(ctx, userID, date); err != nil {
		return Today{}, err
	}
	err = s.db.QueryRow(ctx, `
		select (select id::text from photos where user_id = $1 and goal_id is null),
		       exists (select 1 from projects where user_id = $1 and area = 'work' and status in ('active', 'on_hold'))
		       or exists (select 1 from tasks where user_id = $1 and area = 'work' and project_id is null)
		       or exists (select 1 from notes where user_id = $1 and area = 'work' and project_id is null)
	`, userID).Scan(&today.PhotoID, &today.HasWork)
	return today, err
}
