package httpapi

import (
	"context"
	"net/http"

	"github.com/dalitsokasonde/expense-tracker/api/internal/news"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
	"github.com/go-chi/chi/v5"
)

type newsPage struct {
	Sources   []news.Source   `json:"sources"`
	Chosen    []string        `json:"chosen"`
	Headlines []news.Headline `json:"headlines"`
	// The names of sources that could not be reached.
	Failed []string `json:"failed"`
}

func (s *Server) newsFor(ctx context.Context, userID string) (any, error) {
	chosen, err := s.reading.Sources(ctx, userID)
	if err != nil {
		return nil, err
	}
	headlines, failed := s.news.Read(ctx, chosen)
	return newsPage{Sources: news.Sources, Chosen: chosen, Headlines: headlines, Failed: failed}, nil
}

func (s *Server) registerNewsRoutes(router chi.Router) {
	router.Get("/v1/news", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		return s.newsFor(r.Context(), userID)
	}))
	router.Post("/v1/news/sources", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		input, err := readBody[struct {
			Sources []string `json:"sources"`
		}](r)
		if err != nil {
			return nil, err
		}
		if input.Sources == nil {
			input.Sources = []string{}
		}
		if err := s.reading.ChooseSources(r.Context(), userID, input.Sources); err != nil {
			return nil, err
		}
		return s.newsFor(r.Context(), userID)
	}))

	router.Get("/v1/reading", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		items, err := s.reading.Items(r.Context(), userID)
		if err != nil {
			return nil, err
		}
		return struct {
			Items []store.ReadingItem `json:"items"`
		}{append([]store.ReadingItem{}, items...)}, nil
	}))
	router.Post("/v1/reading", createPlanned(s, s.reading.Add, s.reading.Item))
	router.Patch("/v1/reading/{id}", updatePlanned(s, s.reading.Change))
	router.Delete("/v1/reading/{id}", s.deletePlanned(s.reading.Remove))
}
