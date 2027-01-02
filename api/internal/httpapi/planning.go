package httpapi

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/dalitsokasonde/expense-tracker/api/internal/auth"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

const (
	defaultPlanningLimit = 200
	maxPlanningLimit     = 500
)

func writePlanningError(w http.ResponseWriter, r *http.Request, err error) {
	var validation store.ValidationError
	switch {
	case errors.Is(err, store.ErrNotFound):
		http.Error(w, "this no longer exists", http.StatusNotFound)
	case errors.Is(err, store.ErrNoteChanged):
		http.Error(w, "this note was changed somewhere else since you opened it", http.StatusConflict)
	case errors.Is(err, store.ErrTaskChanged):
		http.Error(w, "this task was changed somewhere else since you opened it", http.StatusConflict)
	case errors.Is(err, store.ErrGoalChanged):
		http.Error(w, "this goal was changed somewhere else since you opened it", http.StatusConflict)
	case errors.Is(err, store.ErrReviewChanged):
		http.Error(w, "this was changed somewhere else since you opened it", http.StatusConflict)
	case errors.Is(err, store.ErrIdempotencyKeyReused):
		http.Error(w, "this was already saved, before you changed it", http.StatusConflict)
	case errors.As(err, &validation):
		http.Error(w, err.Error(), http.StatusBadRequest)
	default:
		writeInternalError(w, r, "planning", "something went wrong; please try again", err)
	}
}

// maxPlanningBody has room for the largest photo or note as JSON, and little
// more: a request is held in memory whole while it is read.
const maxPlanningBody = 3 << 19

// planningRoute answers one signed-in request with whatever the handler returns.
func (s *Server) planningRoute(status int, handle func(r *http.Request, userID, id string) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		claims, ok := auth.ClaimsFromContext(r.Context())
		if !ok {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		id := chi.URLParam(r, "id")
		// "/v1/goals//photo" has a goal in it that is missing, which is not the
		// same as a request that is about no goal.
		if id == "" && slices.Contains(chi.RouteContext(r.Context()).URLParams.Keys, "id") {
			writePlanningError(w, r, store.ErrNotFound)
			return
		}
		r.Body = http.MaxBytesReader(w, r.Body, maxPlanningBody)
		result, err := handle(r, claims.UserID, id)
		if err != nil {
			var bad badRequest
			if errors.As(err, &bad) {
				http.Error(w, bad.Error(), http.StatusBadRequest)
				return
			}
			writePlanningError(w, r, err)
			return
		}
		if status == http.StatusNoContent {
			w.WriteHeader(status)
			return
		}
		writeJSON(w, status, result)
	}
}

type badRequest struct{ error }

func readBody[T any](r *http.Request) (T, error) {
	var input T
	if err := decodeJSON(r, &input); err != nil {
		return input, badRequest{err}
	}
	return input, nil
}

func planningPage(r *http.Request) (store.Page, error) {
	page := store.Page{Limit: defaultPlanningLimit}
	for name, field := range map[string]struct {
		into     *int
		min, max int
	}{"limit": {&page.Limit, 1, maxPlanningLimit}, "offset": {&page.Offset, 0, 1_000_000}} {
		text := r.URL.Query().Get(name)
		if text == "" {
			continue
		}
		value, err := strconv.Atoi(text)
		if err != nil || value < field.min || value > field.max {
			return page, badRequest{fmt.Errorf("%s must be between %d and %d", name, field.min, field.max)}
		}
		*field.into = value
	}
	return page, nil
}

// projectFilter is a project's id, "none" for what is in no project, or empty.
func projectFilter(r *http.Request) (string, error) {
	project := r.URL.Query().Get("projectId")
	if project == "" || project == "none" {
		return project, nil
	}
	if !store.IsID(project) {
		return "", badRequest{errors.New("projectId must be a project or none")}
	}
	return project, nil
}

func oneOf(value, label string, choices ...string) error {
	for _, choice := range choices {
		if value == choice {
			return nil
		}
	}
	return badRequest{errors.New(label + " must be one of: " + strings.Join(choices[1:], ", "))}
}

// createPlanned saves something once however often it is sent: with a key, a
// repeat finds what the first one saved, as it is now. Only the id is kept with
// the key, so deleting a note leaves none of its words behind.
func createPlanned[I, O any](s *Server, create func(context.Context, pgx.Tx, string, I) (string, error), find func(context.Context, string, string) (O, error)) http.HandlerFunc {
	return s.planningRoute(http.StatusCreated, func(r *http.Request, userID, _ string) (any, error) {
		input, err := readBody[I](r)
		if err != nil {
			return nil, err
		}
		key := r.Header.Get("X-Idempotency-Key")
		if len(key) > 200 || !utf8.ValidString(key) {
			return nil, badRequest{errors.New("X-Idempotency-Key must be plain text of 200 characters or fewer")}
		}
		id, err := s.createOnce(r.Context(), userID, key, input, func(tx pgx.Tx) (string, error) {
			return create(r.Context(), tx, userID, input)
		})
		if err != nil {
			return nil, err
		}
		// Read after the transaction has given its connection back: repeats
		// waiting for this one hold the others.
		return find(r.Context(), userID, id)
	})
}

func (s *Server) createOnce(ctx context.Context, userID, key string, input any, create func(pgx.Tx) (string, error)) (string, error) {
	// Taken before creating, which trims it, and with its kind, because a task
	// and a note can have the same words.
	body, err := json.Marshal(input)
	if err != nil {
		return "", err
	}
	request := fmt.Sprintf("%T %s", input, body)
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)
	var saved struct {
		ID string `json:"id"`
	}
	if key != "" {
		earlier, err := s.idempotencyKeys.ClaimWithTx(ctx, tx, userID, key, request)
		if err != nil {
			return "", err
		}
		if earlier != nil {
			err := json.Unmarshal(earlier.Response, &saved)
			return saved.ID, err
		}
	}
	if saved.ID, err = create(tx); err != nil {
		return "", err
	}
	if key != "" {
		response, err := json.Marshal(saved)
		if err != nil {
			return "", err
		}
		if err := s.idempotencyKeys.StoreWithTx(ctx, tx, userID, key, request, response); err != nil {
			return "", err
		}
	}
	return saved.ID, tx.Commit(ctx)
}

func updatePlanned[I, O any](s *Server, update func(context.Context, string, string, I) (O, error)) http.HandlerFunc {
	return s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		input, err := readBody[I](r)
		if err != nil {
			return nil, err
		}
		return update(r.Context(), userID, id, input)
	})
}

func (s *Server) deletePlanned(remove func(context.Context, string, string) error) http.HandlerFunc {
	return s.planningRoute(http.StatusNoContent, func(r *http.Request, userID, id string) (any, error) {
		return nil, remove(r.Context(), userID, id)
	})
}

func (s *Server) registerPlanningRoutes(router chi.Router) {
	plan := s.planning
	today := func() string { return dashboardAsOf(s.now()).Format(time.DateOnly) }

	router.Get("/v1/today", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		area, err := areaFilter(r)
		if err != nil {
			return nil, err
		}
		return plan.Today(r.Context(), userID, today(), area)
	}))
	router.Get("/v1/readings", s.planningRoute(http.StatusOK, s.dailyReadings))

	router.Get("/v1/projects", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		status := r.URL.Query().Get("status")
		if err := oneOf(status, "status", "", "active", "on_hold", "done", "archived"); err != nil {
			return nil, err
		}
		projects, err := plan.Projects(r.Context(), userID, status)
		return map[string]any{"projects": projects}, err
	}))
	router.Post("/v1/projects", createPlanned(s, func(ctx context.Context, tx pgx.Tx, userID string, input store.ProjectInput) (string, error) {
		if err := normalizeOptionalCurrency(input.BudgetCurrency); err != nil {
			return "", err
		}
		return plan.CreateProject(ctx, tx, userID, input)
	}, plan.Project))
	router.Get("/v1/projects/{id}", s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		return plan.Project(r.Context(), userID, id)
	}))
	router.Patch("/v1/projects/{id}", updatePlanned(s, func(ctx context.Context, userID, id string, input store.ProjectInput) (store.Project, error) {
		if err := normalizeOptionalCurrency(input.BudgetCurrency); err != nil {
			return store.Project{}, err
		}
		return plan.UpdateProject(ctx, userID, id, input)
	}))
	router.Get("/v1/projects/{id}/spending", s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		page, err := planningPage(r)
		if err != nil {
			return nil, err
		}
		entries, more, err := plan.ProjectSpending(r.Context(), userID, id, page)
		return map[string]any{"entries": entries, "hasMore": more}, err
	}))
	router.Post("/v1/projects/{id}/spending", s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		input, err := readBody[struct {
			EntryIDs []string `json:"entryIds"`
		}](r)
		if err != nil {
			return nil, err
		}
		return plan.AddProjectSpending(r.Context(), userID, id, input.EntryIDs)
	}))
	router.Delete("/v1/projects/{id}/spending/{entryId}", s.planningRoute(http.StatusNoContent, func(r *http.Request, userID, id string) (any, error) {
		return nil, plan.RemoveProjectSpending(r.Context(), userID, id, chi.URLParam(r, "entryId"))
	}))
	// Not "/v1/projects/...": that place belongs to a project's id.
	router.Get("/v1/spending-without-project", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		page, err := planningPage(r)
		if err != nil {
			return nil, err
		}
		entries, more, err := plan.SpendingWithoutProject(r.Context(), userID, r.URL.Query().Get("q"), page)
		return map[string]any{"entries": entries, "hasMore": more}, err
	}))
	router.Delete("/v1/projects/{id}", s.deletePlanned(plan.DeleteProject))

	router.Get("/v1/tasks", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		filter := store.TaskFilter{Status: r.URL.Query().Get("status")}
		if err := oneOf(filter.Status, "status", "", "open", "todo", "doing", "done"); err != nil {
			return nil, err
		}
		var err error
		if filter.Project, err = projectFilter(r); err != nil {
			return nil, err
		}
		if filter.Page, err = planningPage(r); err != nil {
			return nil, err
		}
		tasks, more, err := plan.Tasks(r.Context(), userID, filter)
		return map[string]any{"tasks": tasks, "hasMore": more}, err
	}))
	router.Post("/v1/tasks", createPlanned(s, plan.CreateTask, plan.Task))
	router.Get("/v1/tasks/{id}", s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		return plan.Task(r.Context(), userID, id)
	}))
	router.Patch("/v1/tasks/{id}", updatePlanned(s, func(ctx context.Context, userID, id string, input store.TaskInput) (store.TaskDetail, error) {
		return plan.UpdateTask(ctx, userID, id, today(), input)
	}))
	router.Delete("/v1/tasks/{id}", s.deletePlanned(plan.DeleteTask))
	router.Post("/v1/tasks/{id}/move", s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		to, err := readBody[struct {
			Status   string `json:"status"`
			BeforeID string `json:"beforeId"`
		}](r)
		if err != nil {
			return nil, err
		}
		return plan.MoveTask(r.Context(), userID, id, today(), to.Status, to.BeforeID)
	}))

	router.Get("/v1/notes", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		search := strings.TrimSpace(r.URL.Query().Get("q"))
		if utf8.RuneCountInString(search) > 200 || !utf8.ValidString(search) || strings.ContainsRune(search, 0) {
			return nil, badRequest{errors.New("search text must be 200 characters or fewer")}
		}
		project, err := projectFilter(r)
		if err != nil {
			return nil, err
		}
		page, err := planningPage(r)
		if err != nil {
			return nil, err
		}
		area, err := areaFilter(r)
		if err != nil {
			return nil, err
		}
		notes, more, err := plan.Notes(r.Context(), userID, project, area, search, page)
		return map[string]any{"notes": notes, "hasMore": more}, err
	}))
	router.Post("/v1/notes", createPlanned(s, plan.CreateNote, plan.Note))
	router.Get("/v1/notes/{id}", s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		return plan.Note(r.Context(), userID, id)
	}))
	router.Patch("/v1/notes/{id}", updatePlanned(s, plan.UpdateNote))
	router.Delete("/v1/notes/{id}", s.deletePlanned(plan.DeleteNote))

	router.Get("/v1/goals", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		goals, err := plan.Goals(r.Context(), userID, true)
		return map[string]any{"goals": goals}, err
	}))
	router.Post("/v1/goals", createPlanned(s, plan.CreateGoal, plan.Goal))
	router.Get("/v1/goals/{id}", s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		return plan.Goal(r.Context(), userID, id)
	}))
	router.Patch("/v1/goals/{id}", updatePlanned(s, plan.UpdateGoal))
	router.Delete("/v1/goals/{id}", s.deletePlanned(plan.DeleteGoal))
	router.Post("/v1/goals/{id}/photo", s.setPhoto())
	router.Delete("/v1/goals/{id}/photo", s.deletePlanned(plan.RemovePhoto))
	router.Post("/v1/goal-steps", createPlanned(s, plan.CreateGoalStep, plan.GoalOfStep))
	router.Patch("/v1/goal-steps/{id}", updatePlanned(s, plan.UpdateGoalStep))
	router.Delete("/v1/goal-steps/{id}", s.deletePlanned(plan.DeleteGoalStep))

	findHabit := func(ctx context.Context, userID, id string) (store.Habit, error) {
		return plan.Habit(ctx, userID, id, today())
	}
	router.Get("/v1/habits", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		return plan.Habits(r.Context(), userID, today())
	}))
	router.Post("/v1/habits", createPlanned(s, func(ctx context.Context, tx pgx.Tx, userID string, input store.HabitInput) (string, error) {
		return plan.CreateHabit(ctx, tx, userID, today(), input)
	}, findHabit))
	router.Patch("/v1/habits/{id}", updatePlanned(s, func(ctx context.Context, userID, id string, input store.HabitInput) (store.Habit, error) {
		return plan.UpdateHabit(ctx, userID, id, today(), input)
	}))
	router.Delete("/v1/habits/{id}", s.deletePlanned(plan.DeleteHabit))
	router.Post("/v1/habits/{id}/days", s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		day, err := readBody[struct {
			Date string `json:"date"`
			Kept bool   `json:"kept"`
		}](r)
		if err != nil {
			return nil, err
		}
		return plan.KeepHabit(r.Context(), userID, id, today(), day.Date, day.Kept)
	}))

	router.Get("/v1/week", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		return plan.Week(r.Context(), userID, today())
	}))
	router.Get("/v1/calendar", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		date := today()
		return plan.Calendar(r.Context(), userID, cmp.Or(r.URL.Query().Get("month"), date[:len("2006-01")]), date)
	}))
	// Named by the date of its Monday.
	router.Get("/v1/weeks/{id}", s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		return plan.WeekReview(r.Context(), userID, id, today())
	}))
	router.Patch("/v1/weeks/{id}", updatePlanned(s, func(ctx context.Context, userID, id string, input store.WeekReviewInput) (store.WeekReview, error) {
		return plan.UpdateWeekReview(ctx, userID, id, today(), input)
	}))

	findBill := func(ctx context.Context, userID, id string) (store.Bill, error) {
		return plan.Bill(ctx, userID, id, today())
	}
	router.Get("/v1/bills", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		date := today()
		bills, err := plan.Bills(r.Context(), userID, date)
		return map[string]any{"date": date, "bills": bills}, err
	}))
	router.Post("/v1/bills", createPlanned(s, func(ctx context.Context, tx pgx.Tx, userID string, input store.BillInput) (string, error) {
		if err := normalizeOptionalCurrency(input.Currency); err != nil {
			return "", err
		}
		return plan.CreateBill(ctx, tx, userID, today(), input)
	}, findBill))
	router.Patch("/v1/bills/{id}", updatePlanned(s, func(ctx context.Context, userID, id string, input store.BillInput) (store.Bill, error) {
		if err := normalizeOptionalCurrency(input.Currency); err != nil {
			return store.Bill{}, err
		}
		return plan.UpdateBill(ctx, userID, id, today(), input)
	}))
	router.Delete("/v1/bills/{id}", s.deletePlanned(plan.DeleteBill))
	router.Post("/v1/bills/{id}/skip", s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		skip, err := readBody[struct {
			Date    string `json:"date"`
			Skipped bool   `json:"skipped"`
		}](r)
		if err != nil {
			return nil, err
		}
		return plan.SkipBill(r.Context(), userID, id, today(), skip.Date, skip.Skipped)
	}))

	router.Get("/v1/forecast", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		return plan.Forecast(r.Context(), userID, today())
	}))
	router.Post("/v1/forecast/everyday", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		input, err := readBody[struct {
			AmountMinor *int64 `json:"amountMinor"`
		}](r)
		if err != nil {
			return nil, err
		}
		return plan.SetEveryday(r.Context(), userID, today(), input.AmountMinor)
	}))
	router.Post("/v1/forecast/decline", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		input, err := readBody[struct {
			AmountMinor int64 `json:"amountMinor"`
		}](r)
		if err != nil {
			return nil, err
		}
		return plan.DeclineIncome(r.Context(), userID, today(), input.AmountMinor)
	}))
	router.Post("/v1/expected-income", createPlanned(s, func(ctx context.Context, tx pgx.Tx, userID string, input store.ExpectedIncomeInput) (string, error) {
		if err := normalizeOptionalCurrency(input.Currency); err != nil {
			return "", err
		}
		return plan.CreateExpectedIncome(ctx, tx, userID, today(), input)
	}, func(ctx context.Context, userID, id string) (store.ExpectedIncome, error) {
		return plan.ExpectedIncome(ctx, userID, id, today())
	}))
	router.Patch("/v1/expected-income/{id}", updatePlanned(s, func(ctx context.Context, userID, id string, input store.ExpectedIncomeInput) (store.ExpectedIncome, error) {
		if err := normalizeOptionalCurrency(input.Currency); err != nil {
			return store.ExpectedIncome{}, err
		}
		return plan.UpdateExpectedIncome(ctx, userID, id, today(), input)
	}))
	router.Delete("/v1/expected-income/{id}", s.deletePlanned(plan.DeleteExpectedIncome))

	router.Get("/v1/budgets", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		date := today()
		return plan.Budget(r.Context(), userID, cmp.Or(r.URL.Query().Get("month"), date[:len("2006-01")]), date)
	}))
	// Saying the same amounts again changes nothing, so no key is needed.
	router.Post("/v1/budgets", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		input, err := readBody[store.BudgetInput](r)
		if err != nil {
			return nil, err
		}
		if input.Currency, err = normalizeCurrency(input.Currency); err != nil {
			return nil, badRequest{err}
		}
		return plan.SaveBudget(r.Context(), userID, today(), input)
	}))

	router.Post("/v1/goal-savings", createPlanned(s, func(ctx context.Context, tx pgx.Tx, userID string, input store.GoalSavingInput) (string, error) {
		var err error
		if input.Currency, err = normalizeCurrency(input.Currency); err != nil {
			return "", badRequest{err}
		}
		return plan.CreateGoalSaving(ctx, tx, userID, today(), input)
	}, plan.GoalOfSaving))
	router.Patch("/v1/goal-savings/{id}", updatePlanned(s, plan.UpdateGoalSaving))
	router.Delete("/v1/goal-savings/{id}", s.planningRoute(http.StatusNoContent, func(r *http.Request, userID, id string) (any, error) {
		return nil, plan.DetachGoalSaving(r.Context(), userID, id, r.URL.Query().Get("goalId"))
	}))

	// Without a goal in the address, the photo is the one at the top of Today.
	router.Post("/v1/today/photo", s.setPhoto())
	router.Delete("/v1/today/photo", s.deletePlanned(plan.RemovePhoto))
	router.Get("/v1/photos/{id}", s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		return plan.Photo(r.Context(), userID, id)
	}))
}

func areaFilter(r *http.Request) (string, error) {
	area := r.URL.Query().Get("area")
	return area, oneOf(area, "area", "", "personal", "work")
}

// normalizeOptionalCurrency puts a currency that was sent in its usual form.
func normalizeOptionalCurrency(given *string) error {
	if given == nil {
		return nil
	}
	currency, err := normalizeCurrency(*given)
	if err != nil {
		return badRequest{err}
	}
	*given = currency
	return nil
}

// setPhoto takes a photo inside JSON like everything else, so signing in,
// offline copies and signing out treat it like everything else.
func (s *Server) setPhoto() http.HandlerFunc {
	return s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		input, err := readBody[struct {
			Data []byte `json:"data"`
		}](r)
		if err != nil {
			return nil, err
		}
		photoID, err := s.planning.SetPhoto(r.Context(), userID, id, input.Data)
		return map[string]string{"photoId": photoID}, err
	})
}
