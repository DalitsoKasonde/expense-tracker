package httpapi

import (
	"errors"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/auth"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

const defaultActivityLimit = 100

// parseActivityFilter refuses what it does not understand. Ignoring it would
// answer with entries the person had asked to leave out.
func parseActivityFilter(query url.Values) (store.ActivityFilter, int, error) {
	filter := store.ActivityFilter{
		Query:      strings.TrimSpace(query.Get("q")),
		Direction:  query.Get("direction"),
		From:       query.Get("from"),
		To:         query.Get("to"),
		AccountID:  query.Get("accountId"),
		CategoryID: query.Get("categoryId"),
	}
	// PostgreSQL text cannot hold a zero byte, so nothing could match it.
	if len(filter.Query) > 200 || strings.ContainsRune(filter.Query, 0) {
		return filter, 0, errors.New("search text must be under 200 characters")
	}
	if filter.Direction != "" && filter.Direction != "inflow" && filter.Direction != "outflow" {
		return filter, 0, errors.New("direction must be inflow or outflow")
	}
	for _, date := range []string{filter.From, filter.To} {
		if date == "" {
			continue
		}
		if _, err := time.Parse(time.DateOnly, date); err != nil {
			return filter, 0, errors.New("dates must be written as YYYY-MM-DD")
		}
	}
	limit := defaultActivityLimit
	if text := query.Get("limit"); text != "" {
		parsed, err := strconv.ParseInt(text, 10, 32)
		if err != nil || parsed < 1 {
			return filter, 0, errors.New("limit must be a whole number above zero")
		}
		limit = int(parsed)
	}
	return filter, limit, nil
}

func (s *Server) searchActivity(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	filter, limit, err := parseActivityFilter(r.URL.Query())
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	items, total, err := s.transactions.SearchActivity(r.Context(), claims.UserID, filter, limit)
	if err != nil {
		http.Error(w, "failed to load activity", http.StatusInternalServerError)
		return
	}
	if items == nil {
		items = []store.Transaction{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "total": total})
}
