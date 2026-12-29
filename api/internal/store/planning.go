package store

import (
	"context"
	"errors"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// PlanningStore keeps projects, tasks and notes. Nothing here touches money.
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
	OpenTasks   int     `json:"openTasks"`
	DoneTasks   int     `json:"doneTasks"`
	CreatedAt   string  `json:"createdAt"`
	UpdatedAt   string  `json:"updatedAt"`
}

type Task struct {
	ID           string  `json:"id"`
	ProjectID    *string `json:"projectId"`
	ProjectName  *string `json:"projectName"`
	ParentID     *string `json:"parentId"`
	ParentTitle  *string `json:"parentTitle"`
	Title        string  `json:"title"`
	Details      string  `json:"details"`
	Status       string  `json:"status"`
	DueDate      *string `json:"dueDate"`
	FocusDate    *string `json:"focusDate"`
	CompletedAt  *string `json:"completedAt"`
	Subtasks     int     `json:"subtaskCount"`
	SubtasksDone int     `json:"subtasksDone"`
	CreatedAt    string  `json:"createdAt"`
	UpdatedAt    string  `json:"updatedAt"`
}

// Note is a whole note. Lists carry only the start of the body.
type Note struct {
	ID          string  `json:"id"`
	ProjectID   *string `json:"projectId"`
	ProjectName *string `json:"projectName"`
	Title       string  `json:"title"`
	Body        string  `json:"body"`
	Shortened   bool    `json:"shortened"`
	Pinned      bool    `json:"pinned"`
	CreatedAt   string  `json:"createdAt"`
	UpdatedAt   string  `json:"updatedAt"`
}

// In the inputs below, a field that was not sent is left as it is, and an empty
// date or project clears it.

type ProjectInput struct {
	Name        *string `json:"name,omitempty"`
	Area        *string `json:"area,omitempty"`
	Description *string `json:"description,omitempty"`
	Status      *string `json:"status,omitempty"`
	DueDate     *string `json:"dueDate,omitempty"`
}

type TaskInput struct {
	Title     *string `json:"title,omitempty"`
	Details   *string `json:"details,omitempty"`
	ProjectID *string `json:"projectId,omitempty"`
	// Only when creating: a subtask stays with its task.
	ParentID  *string `json:"parentId,omitempty"`
	Status    *string `json:"status,omitempty"`
	DueDate   *string `json:"dueDate,omitempty"`
	FocusDate *string `json:"focusDate,omitempty"`
}

type NoteInput struct {
	Title     *string `json:"title,omitempty"`
	Body      *string `json:"body,omitempty"`
	ProjectID *string `json:"projectId,omitempty"`
	Pinned    *bool   `json:"pinned,omitempty"`
	// The updatedAt the person was looking at. Sent with an edit, it stops one
	// device from silently replacing what was written on another.
	SeenAt *string `json:"seenUpdatedAt,omitempty"`
}

// ErrNoteChanged means a note was edited elsewhere since it was opened.
var ErrNoteChanged = errors.New("note was changed elsewhere")

func checkText(label string, value *string, limit int, required bool) error {
	if value == nil {
		return nil
	}
	if required {
		*value = strings.TrimSpace(*value)
		if *value == "" {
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

func checkDate(label string, value *string) error {
	if value == nil || *value == "" {
		return nil
	}
	if _, err := time.Parse(time.DateOnly, *value); err != nil {
		return invalid("%s must be written as YYYY-MM-DD", label)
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
		checkChoice("status", input.Status, "active", "done", "archived"),
		checkDate("dueDate", input.DueDate),
	)
}

func (input *TaskInput) check() error {
	return errors.Join(
		checkText("title", input.Title, 300, true),
		checkText("details", input.Details, 10_000, false),
		checkChoice("status", input.Status, "todo", "doing", "done"),
		checkDate("dueDate", input.DueDate),
		checkDate("focusDate", input.FocusDate),
	)
}

func (input *NoteInput) check() error {
	return errors.Join(
		checkText("title", input.Title, 300, false),
		checkText("body", input.Body, 100_000, false),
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
	case pgErr.ConstraintName == "tasks_project_fkey" || pgErr.ConstraintName == "notes_project_fkey":
		return invalid("that project no longer exists")
	case pgErr.ConstraintName == "tasks_subtask_project":
		return invalid("a subtask is always in the same project as its task")
	case pgErr.ConstraintName == "notes_not_empty":
		return invalid("write a title or some text first")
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
	       (select count(*) from tasks t where t.project_id = p.id and t.status <> 'done')::int,
	       (select count(*) from tasks t where t.project_id = p.id and t.status = 'done')::int,
	       p.created_at::text, p.updated_at::text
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

func (s *PlanningStore) CreateProject(ctx context.Context, tx pgx.Tx, userID string, input ProjectInput) (Project, error) {
	if input.Name == nil {
		return Project{}, invalid("name is required")
	}
	if err := input.check(); err != nil {
		return Project{}, err
	}
	var id string
	if err := tx.QueryRow(ctx, `
		insert into projects (user_id, name, area, description, status, due_date)
		values ($1, $2, coalesce($3, 'personal'), coalesce($4, ''), coalesce($5, 'active'), nullif($6::text, '')::date)
		returning id::text
	`, userID, input.Name, input.Area, input.Description, input.Status, input.DueDate).Scan(&id); err != nil {
		return Project{}, planningError(err)
	}
	return one[Project](ctx, tx, projectSelect+`where p.user_id = $1 and p.id = $2`, userID, id)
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
		    updated_at = now()
		where user_id = $1 and id = $2
	`, userID, id, input.Name, input.Area, input.Description, input.Status, input.DueDate)
	if err != nil {
		return Project{}, planningError(err)
	}
	if tag.RowsAffected() == 0 {
		return Project{}, ErrNotFound
	}
	return s.Project(ctx, userID, id)
}

// DeleteProject keeps the project's tasks and notes, without a project.
func (s *PlanningStore) DeleteProject(ctx context.Context, userID, id string) error {
	return s.remove(ctx, `delete from projects where user_id = $1 and id = $2`, userID, id)
}

func (s *PlanningStore) remove(ctx context.Context, sql, userID, id string) error {
	tag, err := s.db.Exec(ctx, sql, userID, id)
	if err != nil {
		return planningError(err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

const taskSelect = `
	select t.id::text, project.id::text, project.name, parent.id::text, parent.title,
	       t.title, t.details, t.status, t.due_date::text, t.focus_date::text, t.completed_at::text,
	       (select count(*) from tasks c where c.parent_id = t.id)::int,
	       (select count(*) from tasks c where c.parent_id = t.id and c.status = 'done')::int,
	       t.created_at::text, t.updated_at::text
	from tasks t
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
	Limit  int
}

// Tasks lists tasks without their subtasks, and says whether there are more.
func (s *PlanningStore) Tasks(ctx context.Context, userID string, filter TaskFilter) ([]Task, bool, error) {
	items, err := collect[Task](ctx, s.db, taskSelect+`
		where t.user_id = $1 and t.parent_id is null
		  and case $2 when '' then true when 'none' then t.project_id is null else t.project_id::text = lower($2) end
		  and case $3 when '' then true when 'open' then t.status <> 'done' else t.status = $3 end
	`+taskOrder+` limit $4`, userID, filter.Project, filter.Status, filter.Limit+1)
	if err != nil {
		return nil, false, err
	}
	if len(items) > filter.Limit {
		return items[:filter.Limit], true, nil
	}
	return items, false, nil
}

func (s *PlanningStore) Task(ctx context.Context, userID, id string) (Task, error) {
	return one[Task](ctx, s.db, taskSelect+`where t.user_id = $1 and t.id = $2`, userID, id)
}

func (s *PlanningStore) Subtasks(ctx context.Context, userID, id string) ([]Task, error) {
	// Kept in the order they were written, done or not, so a checklist stays put.
	return collect[Task](ctx, s.db, taskSelect+`where t.user_id = $1 and t.parent_id = $2 order by t.created_at, t.id`, userID, id)
}

func (s *PlanningStore) CreateTask(ctx context.Context, tx pgx.Tx, userID string, input TaskInput) (Task, error) {
	if input.Title == nil {
		return Task{}, invalid("title is required")
	}
	if err := input.check(); err != nil {
		return Task{}, err
	}
	if input.ParentID != nil && *input.ParentID != "" {
		var isSubtask bool
		err := tx.QueryRow(ctx, `
			select parent_id is not null from tasks where user_id = $1 and id = $2 for key share
		`, userID, input.ParentID).Scan(&isSubtask)
		if err = planningError(err); errors.Is(err, ErrNotFound) {
			return Task{}, invalid("that task no longer exists")
		}
		if err != nil {
			return Task{}, err
		}
		if isSubtask {
			return Task{}, invalid("a subtask cannot have subtasks of its own")
		}
	}
	var id string
	if err := tx.QueryRow(ctx, `
		insert into tasks (user_id, title, details, project_id, parent_id, status, due_date, focus_date, completed_at, position)
		values ($1, $2, coalesce($3, ''), nullif($4::text, '')::uuid, nullif($5::text, '')::uuid, coalesce($6::text, 'todo'),
		        nullif($7::text, '')::date, nullif($8::text, '')::date,
		        case when $6::text = 'done' then now() end,
		        (select coalesce(max(position), 0) + 1 from tasks where user_id = $1 and status = coalesce($6::text, 'todo')))
		returning id::text
	`, userID, input.Title, input.Details, input.ProjectID, input.ParentID, input.Status, input.DueDate, input.FocusDate).Scan(&id); err != nil {
		if err = planningError(err); errors.Is(err, ErrNotFound) {
			return Task{}, invalid("that project no longer exists")
		}
		return Task{}, err
	}
	return one[Task](ctx, tx, taskSelect+`where t.user_id = $1 and t.id = $2`, userID, id)
}

func (s *PlanningStore) UpdateTask(ctx context.Context, userID, id string, input TaskInput) (Task, error) {
	if input.ParentID != nil {
		return Task{}, invalid("a subtask cannot be moved to another task")
	}
	if err := input.check(); err != nil {
		return Task{}, err
	}
	// A task that changes column joins the end of the new one.
	tag, err := s.db.Exec(ctx, `
		update tasks
		set title = coalesce($3, title), details = coalesce($4, details),
		    project_id = case when $5::text is null then project_id else nullif($5, '')::uuid end,
		    status = coalesce($6, status),
		    due_date = case when $7::text is null then due_date else nullif($7, '')::date end,
		    focus_date = case when $8::text is null then focus_date else nullif($8, '')::date end,
		    completed_at = case when coalesce($6, status) = 'done' then coalesce(completed_at, now()) end,
		    position = case when coalesce($6, status) = status then position
		                    else (select coalesce(max(position), 0) + 1 from tasks where user_id = $1 and status = $6) end,
		    updated_at = now()
		where user_id = $1 and id = $2
	`, userID, id, input.Title, input.Details, input.ProjectID, input.Status, input.DueDate, input.FocusDate)
	if err != nil {
		return Task{}, planningError(err)
	}
	if tag.RowsAffected() == 0 {
		return Task{}, ErrNotFound
	}
	return s.Task(ctx, userID, id)
}

func (s *PlanningStore) DeleteTask(ctx context.Context, userID, id string) error {
	return s.remove(ctx, `delete from tasks where user_id = $1 and id = $2`, userID, id)
}

// MoveTask puts a task in a column of its project's board, before another task
// or, when none is named, at the end.
func (s *PlanningStore) MoveTask(ctx context.Context, userID, id, status, beforeID string) (Task, error) {
	if err := checkChoice("status", &status, "todo", "doing", "done"); err != nil {
		return Task{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Task{}, err
	}
	defer tx.Rollback(ctx)
	// Two moves at once would both renumber the column from what they first read.
	if _, err := tx.Exec(ctx, `select pg_advisory_xact_lock(hashtextextended('board:' || $1::text, 0))`, userID); err != nil {
		return Task{}, err
	}
	task, err := one[Task](ctx, tx, taskSelect+`where t.user_id = $1 and t.id = $2`, userID, id)
	if err != nil {
		return Task{}, err
	}
	if task.ParentID != nil {
		return Task{}, invalid("subtasks are not on the board")
	}
	column, err := collect[struct{ ID string }](ctx, tx, `
		select t.id::text from tasks t
		where t.user_id = $1 and t.parent_id is null and t.project_id is not distinct from $2::uuid and t.status = $3 and t.id <> $4
	`+taskOrder, userID, task.ProjectID, status, task.ID)
	if err != nil {
		return Task{}, err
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
		// The task named may have been moved or deleted on another device. The
		// end of the right column is a better answer than an error.
		order = append(order, task.ID)
	}
	if _, err := tx.Exec(ctx, `
		update tasks
		set status = $3, completed_at = case when $3 = 'done' then coalesce(completed_at, now()) end, updated_at = now()
		where user_id = $1 and id = $2 and status <> $3
	`, userID, task.ID, status); err != nil {
		return Task{}, planningError(err)
	}
	// What is done is shown by when it was finished, so has no order to keep.
	if status != "done" {
		if _, err := tx.Exec(ctx, `
			update tasks t set position = o.position
			from unnest($2::uuid[]) with ordinality as o(id, position)
			where t.user_id = $1 and t.id = o.id and t.position <> o.position
		`, userID, order); err != nil {
			return Task{}, err
		}
	}
	moved, err := one[Task](ctx, tx, taskSelect+`where t.user_id = $1 and t.id = $2`, userID, task.ID)
	if err != nil {
		return Task{}, err
	}
	return moved, tx.Commit(ctx)
}

const notePreview = 280

func noteSelect(body, shortened string) string {
	return `
		select n.id::text, n.project_id::text, p.name, n.title, ` + body + `, ` + shortened + `, n.pinned, n.created_at::text, n.updated_at::text
		from notes n left join projects p on p.id = n.project_id
	`
}

var wholeNote = noteSelect("n.body", "false") + `where n.user_id = $1 and n.id = $2`

func (s *PlanningStore) Notes(ctx context.Context, userID, project, query string, limit int) ([]Note, bool, error) {
	items, err := collect[Note](ctx, s.db, noteSelect("left(n.body, $5)", "length(n.body) > $5")+`
		where n.user_id = $1
		  and case $2 when '' then true when 'none' then n.project_id is null else n.project_id::text = lower($2) end
		  and ($3 = '' or strpos(lower(n.title || ' ' || n.body), lower($3)) > 0)
		order by n.pinned desc, n.updated_at desc, n.id
		limit $4
	`, userID, project, query, limit+1, notePreview)
	if err != nil {
		return nil, false, err
	}
	if len(items) > limit {
		return items[:limit], true, nil
	}
	return items, false, nil
}

func (s *PlanningStore) Note(ctx context.Context, userID, id string) (Note, error) {
	return one[Note](ctx, s.db, wholeNote, userID, id)
}

func (s *PlanningStore) CreateNote(ctx context.Context, tx pgx.Tx, userID string, input NoteInput) (Note, error) {
	if err := input.check(); err != nil {
		return Note{}, err
	}
	var id string
	if err := tx.QueryRow(ctx, `
		insert into notes (user_id, title, body, project_id, pinned)
		values ($1, coalesce($2, ''), coalesce($3, ''), nullif($4::text, '')::uuid, coalesce($5, false))
		returning id::text
	`, userID, input.Title, input.Body, input.ProjectID, input.Pinned).Scan(&id); err != nil {
		if err = planningError(err); errors.Is(err, ErrNotFound) {
			return Note{}, invalid("that project no longer exists")
		}
		return Note{}, err
	}
	return one[Note](ctx, tx, wholeNote, userID, id)
}

func (s *PlanningStore) UpdateNote(ctx context.Context, userID, id string, input NoteInput) (Note, error) {
	if err := input.check(); err != nil {
		return Note{}, err
	}
	// Pinning is not an edit, so it does not make an open note look out of date.
	tag, err := s.db.Exec(ctx, `
		update notes
		set title = coalesce($3, title), body = coalesce($4, body),
		    project_id = case when $5::text is null then project_id else nullif($5, '')::uuid end,
		    pinned = coalesce($6, pinned),
		    updated_at = case when $3::text is null and $4::text is null then updated_at else clock_timestamp() end
		where user_id = $1 and id = $2 and ($7::text is null or updated_at::text = $7)
	`, userID, id, input.Title, input.Body, input.ProjectID, input.Pinned, input.SeenAt)
	if err != nil {
		return Note{}, planningError(err)
	}
	note, err := s.Note(ctx, userID, id)
	if err == nil && tag.RowsAffected() == 0 {
		return Note{}, ErrNoteChanged
	}
	return note, err
}

func (s *PlanningStore) DeleteNote(ctx context.Context, userID, id string) error {
	return s.remove(ctx, `delete from notes where user_id = $1 and id = $2`, userID, id)
}

// Today is what needs attention on one day. A task is in exactly one list.
type Today struct {
	Date string `json:"date"`
	// Chosen for today, including what is already done.
	Focus    []Task `json:"focus"`
	Overdue  []Task `json:"overdue"`
	DueToday []Task `json:"dueToday"`
	// Chosen for an earlier day and still open. Offered, never moved by itself.
	Earlier  []Task    `json:"earlier"`
	Projects []Project `json:"projects"`
	Notes    []Note    `json:"notes"`
}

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
// of a task that is already done.
func (s *PlanningStore) Today(ctx context.Context, userID, date string) (Today, error) {
	tasks, err := collect[Task](ctx, s.db, taskSelect+`
		where t.user_id = $1
		  and (t.focus_date = $2::date or (t.status <> 'done' and (t.due_date <= $2::date or t.focus_date < $2::date)))
		  and coalesce(parent.status, '') <> 'done' and coalesce(project.status, 'active') = 'active'
		order by t.status = 'done', t.due_date nulls last, t.position, t.created_at, t.id
		limit 500
	`, userID, date)
	if err != nil {
		return Today{}, err
	}
	today := arrangeToday(date, tasks)
	if today.Projects, err = s.Projects(ctx, userID, "active"); err != nil {
		return Today{}, err
	}
	today.Notes, _, err = s.Notes(ctx, userID, "", "", 5)
	return today, err
}
