package httpapi

import (
	"net/http"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/auth"
)

func (s *Server) listBondPayments(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	payments, err := s.bonds.Payments(r.Context(), claims.UserID, dashboardAsOf(time.Now()))
	if err != nil {
		writeInternalError(w, r, "bonds.payments", "bond payments are temporarily unavailable", err)
		return
	}
	writeJSON(w, http.StatusOK, payments)
}
