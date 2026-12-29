package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/auth"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
	"github.com/go-chi/chi/v5"
)

// dashboardAsOf puts the dashboard on the same day as the person reading it. The
// server runs in UTC, two hours behind, so an entry dated today would otherwise
// count toward no balance until two in the morning.
func dashboardAsOf(now time.Time) time.Time {
	return now.In(lusakaLocation)
}

func (s *Server) unifiedDashboardSummary(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	currency := r.URL.Query().Get("currency")
	if currency == "" {
		currency = "ZMW"
	}

	dashboard, err := s.unifiedDashboard.Get(r.Context(), claims.UserID, currency, dashboardAsOf(time.Now()))
	if err != nil {
		http.Error(w, "failed to get unified dashboard", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, dashboard)
}

func (s *Server) upsertAssetValuation(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	assetID := chi.URLParam(r, "id")
	var req struct {
		ValuationDate     string `json:"valuationDate"`
		CurrentValueMinor int64  `json:"currentValueMinor"`
		Currency          string `json:"currency"`
		Source            string `json:"source"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	if _, err := time.Parse("2006-01-02", req.ValuationDate); err != nil {
		http.Error(w, "valuationDate must use YYYY-MM-DD", http.StatusBadRequest)
		return
	}
	currency, err := normalizeCurrency(req.Currency)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	assets, err := s.assets.ListByUser(r.Context(), claims.UserID)
	if err != nil {
		http.Error(w, "failed to verify asset", http.StatusInternalServerError)
		return
	}
	owned, assetCurrency := false, ""
	for _, asset := range assets {
		if asset.ID == assetID {
			owned, assetCurrency = true, asset.Currency
			break
		}
	}
	if !owned {
		http.Error(w, "asset not found", http.StatusNotFound)
		return
	}
	// Dashboards read valuations in the investment's own currency, so any other
	// would be saved and then never used.
	if currency != assetCurrency {
		http.Error(w, "this investment is in "+assetCurrency+", so its value must be too", http.StatusBadRequest)
		return
	}

	valuation, err := s.assetValuations.Upsert(r.Context(), store.AssetValuation{
		AssetID:           assetID,
		ValuationDate:     req.ValuationDate,
		CurrentValueMinor: req.CurrentValueMinor,
		Currency:          currency,
		Source:            req.Source,
	})
	if err != nil {
		http.Error(w, "failed to upsert valuation", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusCreated, valuation)
}

func (s *Server) listBonds(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	positions, err := s.bonds.ListByUser(r.Context(), claims.UserID)
	if err != nil {
		http.Error(w, "failed to list bonds", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, positions)
}

// summarizeBonds reports what the bond book has actually earned, per currency.
// The per-bond projection endpoint describes a whole bond life; this describes
// money already paid, which is what a portfolio gain figure has to be built on.
func (s *Server) summarizeBonds(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	summaries, err := s.bonds.SummarizeByUser(r.Context(), claims.UserID)
	if err != nil {
		http.Error(w, "failed to summarize bonds", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, summaries)
}

func (s *Server) summarizeDividends(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	summaries, err := s.assetLots.SummarizeDividends(r.Context(), claims.UserID)
	if err != nil {
		http.Error(w, "failed to summarize dividends", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, summaries)
}

func (s *Server) createBond(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	var req store.CreateBondInput
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	currency, err := normalizeCurrency(req.Currency)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	req.Currency = currency
	if req.HistoricalBackfill {
		if err := validateHistoricalBackfill("investment_buy", req.IssueDate, time.Now()); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
	}

	position, err := s.bonds.Create(r.Context(), claims.UserID, req)
	if err != nil {
		writeBondError(w, r, "bonds.create", err)
		return
	}

	writeJSON(w, http.StatusCreated, position)
}

func (s *Server) addBondPurchase(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	var req store.AddBondPurchaseInput
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	if req.HistoricalBackfill {
		if err := validateHistoricalBackfill("investment_buy", req.PurchaseDate, time.Now()); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
	}

	position, err := s.bonds.AddPurchase(r.Context(), claims.UserID, chi.URLParam(r, "assetId"), req)
	if errors.Is(err, store.ErrConflict) {
		http.Error(w, "This bond has already matured or been redeemed, so nothing more can be added to it.", http.StatusConflict)
		return
	}
	if err != nil {
		writeBondError(w, r, "bonds.add_purchase", err)
		return
	}

	writeJSON(w, http.StatusCreated, position)
}

func (s *Server) getBondProjection(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	assetID := chi.URLParam(r, "assetId")
	projection, err := s.bonds.GetProjection(r.Context(), claims.UserID, assetID)
	if err != nil {
		if err == store.ErrNotFound {
			http.Error(w, "bond not found", http.StatusNotFound)
			return
		}
		http.Error(w, "failed to get bond projection", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, projection)
}

func (s *Server) confirmBondCoupon(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	var req store.ConfirmBondCouponInput
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	req.CashflowID = chi.URLParam(r, "cashflowId")
	if req.HistoricalBackfill {
		if err := validateHistoricalBackfill("investment_income", req.PaymentDate, time.Now()); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		req.CashAccountID = ""
	}

	cashflow, err := s.bonds.ConfirmCoupon(r.Context(), claims.UserID, chi.URLParam(r, "assetId"), req)
	if err != nil {
		switch err {
		case store.ErrNotFound:
			http.Error(w, "bond coupon, account, or destination stock not found", http.StatusNotFound)
		case store.ErrConflict:
			http.Error(w, "coupon has already been confirmed", http.StatusConflict)
		default:
			http.Error(w, err.Error(), http.StatusBadRequest)
		}
		return
	}

	writeJSON(w, http.StatusCreated, cashflow)
}

func (s *Server) confirmBondRedemption(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	var req store.ConfirmBondRedemptionInput
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	// Balances ignore future entries, so a future date would take the bond out
	// of the portfolio before its money showed anywhere.
	if req.PaymentDate > time.Now().In(lusakaLocation).Format("2006-01-02") {
		http.Error(w, "The date received cannot be in the future.", http.StatusBadRequest)
		return
	}

	cashflow, err := s.bonds.ConfirmRedemption(r.Context(), claims.UserID, chi.URLParam(r, "assetId"), req)
	if errors.Is(err, store.ErrConflict) {
		http.Error(w, "This bond's principal has already been confirmed.", http.StatusConflict)
		return
	}
	if err != nil {
		writeBondError(w, r, "bonds.confirm_redemption", err)
		return
	}

	writeJSON(w, http.StatusCreated, cashflow)
}

// writeBondError turns a failed bond write into something the person can act
// on. Every failure used to come back as a 400 carrying the raw error, so a
// duplicate name read "resource conflict" and a database fault was shown
// verbatim; neither said what to change.
func writeBondError(w http.ResponseWriter, r *http.Request, operation string, err error) {
	var validation store.ValidationError
	switch {
	case errors.As(err, &validation):
		http.Error(w, validation.Error(), http.StatusBadRequest)
	case errors.Is(err, store.ErrNotFound):
		http.Error(w, "That account or bond no longer exists, or has been archived. Choose another and try again.", http.StatusNotFound)
	case errors.Is(err, store.ErrConflict):
		// Only an explicit symbol can collide now; a blank one is made unique.
		http.Error(w, "You already have an investment with this symbol. To add to a bond you hold, choose Existing government bond; otherwise use a different symbol.", http.StatusConflict)
	default:
		writeInternalError(w, r, operation, "the bond could not be saved", err)
	}
}
