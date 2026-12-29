package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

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
	case errors.Is(err, store.ErrIdempotencyKeyReused):
		http.Error(w, "this was already saved, before you changed it", http.StatusConflict)
	case errors.As(err, &validation):
		http.Error(w, err.Error(), http.StatusBadRequest)
	default:
		writeInternalError(w, r, "planning", "something went wrong; nothing was changed", err)
	}
}

// planningRoute answers one signed-in request with whatever the handler returns.
func (s *Server) planningRoute(status int, handle func(r *http.Request, userID, id string) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		claims, ok := auth.ClaimsFromContext(r.Context())
		if !ok {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		result, err := handle(r, claims.UserID, chi.URLParam(r, "id"))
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

func planningLimit(r *http.Request) (int, error) {
	text := r.URL.Query().Get("limit")
	if text == "" {
		return defaultPlanningLimit, nil
	}
	limit, err := strconv.Atoi(text)
	if err != nil || limit < 1 || limit > maxPlanningLimit {
		return 0, badRequest{errors.New("limit must be between 1 and " + strconv.Itoa(maxPlanningLimit))}
	}
	return limit, nil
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
// repeat gets the answer to the first. Everything runs on the one connection, so
// waiting repeats cannot starve the request they are waiting for.
func createPlanned[I, O any](s *Server, create func(context.Context, pgx.Tx, string, I) (O, error)) http.HandlerFunc {
	return s.planningRoute(http.StatusCreated, func(r *http.Request, userID, _ string) (any, error) {
		input, err := readBody[I](r)
		if err != nil {
			return nil, err
		}
		ctx, key := r.Context(), r.Header.Get("X-Idempotency-Key")
		// Taken now, because creating trims it, and with its kind, because a task
		// and a note can have the same words.
		body, err := json.Marshal(input)
		if err != nil {
			return nil, err
		}
		request := fmt.Sprintf("%T %s", input, body)
		tx, err := s.db.Begin(ctx)
		if err != nil {
			return nil, err
		}
		defer tx.Rollback(ctx)
		if key != "" {
			saved, err := s.idempotencyKeys.ClaimWithTx(ctx, tx, userID, key, request)
			if err != nil {
				return nil, err
			}
			if saved != nil {
				return saved.Response, nil
			}
		}
		created, err := create(ctx, tx, userID, input)
		if err != nil {
			return nil, err
		}
		if key != "" {
			response, err := json.Marshal(created)
			if err != nil {
				return nil, err
			}
			if err := s.idempotencyKeys.StoreWithTx(ctx, tx, userID, key, request, response); err != nil {
				return nil, err
			}
		}
		return created, tx.Commit(ctx)
	})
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

	router.Get("/v1/today", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		return plan.Today(r.Context(), userID, dashboardAsOf(time.Now()).Format(time.DateOnly))
	}))

	router.Get("/v1/projects", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		status := r.URL.Query().Get("status")
		if err := oneOf(status, "status", "", "active", "done", "archived"); err != nil {
			return nil, err
		}
		return plan.Projects(r.Context(), userID, status)
	}))
	router.Post("/v1/projects", createPlanned(s, plan.CreateProject))
	router.Get("/v1/projects/{id}", s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		return plan.Project(r.Context(), userID, id)
	}))
	router.Patch("/v1/projects/{id}", updatePlanned(s, plan.UpdateProject))
	router.Delete("/v1/projects/{id}", s.deletePlanned(plan.DeleteProject))

	router.Get("/v1/tasks", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		query := r.URL.Query()
		filter := store.TaskFilter{Project: query.Get("projectId"), Status: query.Get("status")}
		if err := oneOf(filter.Status, "status", "", "open", "todo", "doing", "done"); err != nil {
			return nil, err
		}
		var err error
		if filter.Limit, err = planningLimit(r); err != nil {
			return nil, err
		}
		tasks, more, err := plan.Tasks(r.Context(), userID, filter)
		return map[string]any{"tasks": tasks, "hasMore": more}, err
	}))
	router.Post("/v1/tasks", createPlanned(s, plan.CreateTask))
	router.Get("/v1/tasks/{id}", s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		task, err := plan.Task(r.Context(), userID, id)
		if err != nil {
			return nil, err
		}
		subtasks, err := plan.Subtasks(r.Context(), userID, id)
		return struct {
			store.Task
			Subtasks []store.Task `json:"subtasks"`
		}{task, subtasks}, err
	}))
	router.Patch("/v1/tasks/{id}", updatePlanned(s, plan.UpdateTask))
	router.Delete("/v1/tasks/{id}", s.deletePlanned(plan.DeleteTask))
	router.Post("/v1/tasks/{id}/move", s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		to, err := readBody[struct {
			Status   string `json:"status"`
			BeforeID string `json:"beforeId"`
		}](r)
		if err != nil {
			return nil, err
		}
		return plan.MoveTask(r.Context(), userID, id, to.Status, to.BeforeID)
	}))

	router.Get("/v1/notes", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		query := r.URL.Query()
		search := strings.TrimSpace(query.Get("q"))
		if len(search) > 200 || strings.ContainsRune(search, 0) {
			return nil, badRequest{errors.New("search text must be under 200 characters")}
		}
		limit, err := planningLimit(r)
		if err != nil {
			return nil, err
		}
		notes, more, err := plan.Notes(r.Context(), userID, query.Get("projectId"), search, limit)
		return map[string]any{"notes": notes, "hasMore": more}, err
	}))
	router.Post("/v1/notes", createPlanned(s, plan.CreateNote))
	router.Get("/v1/notes/{id}", s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		return plan.Note(r.Context(), userID, id)
	}))
	router.Patch("/v1/notes/{id}", updatePlanned(s, plan.UpdateNote))
	router.Delete("/v1/notes/{id}", s.deletePlanned(plan.DeleteNote))
}
