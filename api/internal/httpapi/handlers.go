package httpapi

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"mime/multipart"
	"net/http"
	"strings"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/auth"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

// Accounts

func (s *Server) listAccounts(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	accounts, err := s.accounts.ListByUser(r.Context(), claims.UserID)
	if err != nil {
		http.Error(w, "failed to list accounts", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, accounts)
}

func (s *Server) createAccount(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	var req struct {
		Name                string `json:"name"`
		AccountType         string `json:"accountType"`
		AccountClass        string `json:"accountClass"`
		Currency            string `json:"currency"`
		OpeningBalanceMinor int64  `json:"openingBalanceMinor"`
	}
	if err := decodeJSON(r, &req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	name, err := normalizeRequiredName(req.Name)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	accountType, err := normalizeAllowedValue(req.AccountType, "cash", validAccountTypes, "accountType")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	accountClass, err := normalizeAllowedValue(req.AccountClass, "asset", validAccountClasses, "accountClass")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	currency, err := normalizeCurrency(req.Currency)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	account, err := s.accounts.Create(r.Context(), claims.UserID, name, accountType, accountClass, currency, req.OpeningBalanceMinor)
	if err != nil {
		if errors.Is(err, store.ErrConflict) {
			http.Error(w, "an active account with that name already exists", http.StatusConflict)
			return
		}
		writeSettingsError(w, err, "failed to create account")
		return
	}

	writeJSON(w, http.StatusCreated, account)
}

func (s *Server) updateAccount(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")

	var req struct {
		Name                string `json:"name"`
		AccountType         string `json:"accountType"`
		AccountClass        string `json:"accountClass"`
		Currency            string `json:"currency"`
		OpeningBalanceMinor *int64 `json:"openingBalanceMinor"`
	}
	if err := decodeJSON(r, &req); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	name, err := normalizeRequiredName(req.Name)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	accountType, err := normalizeAllowedValue(req.AccountType, "cash", validAccountTypes, "accountType")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	accountClass, err := normalizeAllowedValue(req.AccountClass, "asset", validAccountClasses, "accountClass")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	currency, err := normalizeCurrency(req.Currency)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	account, err := s.accounts.Update(r.Context(), id, claims.UserID, name, accountType, accountClass, currency, req.OpeningBalanceMinor)
	if err != nil {
		if errors.Is(err, store.ErrInvalidSavingsPocketAccount) {
			http.Error(w, "a savings pocket must remain a savings asset while it is tracked in Investments", http.StatusBadRequest)
			return
		}
		if errors.Is(err, store.ErrConflict) {
			http.Error(w, "an active account with that name already exists", http.StatusConflict)
			return
		}
		writeSettingsError(w, err, "failed to update account")
		return
	}

	writeJSON(w, http.StatusOK, account)
}

func (s *Server) deleteAccount(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")
	if err := s.accounts.Delete(r.Context(), id, claims.UserID); err != nil {
		writeSettingsError(w, err, "failed to delete account")
		return
	}

	w.WriteHeader(http.StatusNoContent)
}

// Categories

func (s *Server) listCategories(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	categories, err := s.categories.ListByUser(r.Context(), claims.UserID)
	if err != nil {
		http.Error(w, "failed to list categories", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, categories)
}

func (s *Server) createCategory(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	var req struct {
		Name          string  `json:"name"`
		CategoryGroup string  `json:"categoryGroup"`
		ParentID      *string `json:"parentId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}

	name, err := normalizeRequiredName(req.Name)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	categoryGroup, err := normalizeAllowedValue(req.CategoryGroup, "expense", validCategoryGroups, "categoryGroup")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if req.ParentID != nil {
		trimmed := strings.TrimSpace(*req.ParentID)
		if trimmed == "" {
			req.ParentID = nil
		} else {
			req.ParentID = &trimmed
		}
	}

	category, err := s.categories.Create(r.Context(), claims.UserID, name, categoryGroup, req.ParentID)
	if err != nil {
		writeSettingsError(w, err, "failed to create category")
		return
	}

	writeJSON(w, http.StatusCreated, category)
}

func (s *Server) updateCategory(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")

	var req struct {
		Name          string  `json:"name"`
		CategoryGroup string  `json:"categoryGroup"`
		ParentID      *string `json:"parentId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}

	name, err := normalizeRequiredName(req.Name)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	categoryGroup, err := normalizeAllowedValue(req.CategoryGroup, "expense", validCategoryGroups, "categoryGroup")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if req.ParentID != nil {
		trimmed := strings.TrimSpace(*req.ParentID)
		if trimmed == "" {
			req.ParentID = nil
		} else {
			req.ParentID = &trimmed
		}
	}

	category, err := s.categories.Update(r.Context(), id, claims.UserID, name, categoryGroup, req.ParentID)
	if err != nil {
		writeSettingsError(w, err, "failed to update category")
		return
	}

	writeJSON(w, http.StatusOK, category)
}

func (s *Server) deleteCategory(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")
	if err := s.categories.Delete(r.Context(), id, claims.UserID); err != nil {
		writeSettingsError(w, err, "failed to delete category")
		return
	}

	w.WriteHeader(http.StatusNoContent)
}

// Income Sources

func (s *Server) listIncomeSources(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	sources, err := s.incomeSources.ListByUser(r.Context(), claims.UserID)
	if err != nil {
		http.Error(w, "failed to list income sources", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, sources)
}

func (s *Server) createIncomeSource(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	var req struct {
		Name       string `json:"name"`
		SourceType string `json:"sourceType"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}

	name, err := normalizeRequiredName(req.Name)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	sourceType, err := normalizeAllowedValue(req.SourceType, "other", validIncomeSourceTypes, "sourceType")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	source, err := s.incomeSources.Create(r.Context(), claims.UserID, name, sourceType)
	if err != nil {
		writeSettingsError(w, err, "failed to create income source")
		return
	}

	writeJSON(w, http.StatusCreated, source)
}

func (s *Server) updateIncomeSource(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")

	var req struct {
		Name       string `json:"name"`
		SourceType string `json:"sourceType"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}

	name, err := normalizeRequiredName(req.Name)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	sourceType, err := normalizeAllowedValue(req.SourceType, "other", validIncomeSourceTypes, "sourceType")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	source, err := s.incomeSources.Update(r.Context(), id, claims.UserID, name, sourceType)
	if err != nil {
		writeSettingsError(w, err, "failed to update income source")
		return
	}

	writeJSON(w, http.StatusOK, source)
}

func (s *Server) deleteIncomeSource(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")
	if err := s.incomeSources.Delete(r.Context(), id, claims.UserID); err != nil {
		writeSettingsError(w, err, "failed to delete income source")
		return
	}

	w.WriteHeader(http.StatusNoContent)
}

// Businesses

func (s *Server) listBusinesses(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	businesses, err := s.businesses.ListByUser(r.Context(), claims.UserID)
	if err != nil {
		http.Error(w, "failed to list businesses", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, businesses)
}

func (s *Server) createBusiness(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	var req struct {
		Name string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}

	name, err := normalizeRequiredName(req.Name)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	business, err := s.businesses.Create(r.Context(), claims.UserID, name)
	if err != nil {
		writeSettingsError(w, err, "failed to create business")
		return
	}

	writeJSON(w, http.StatusCreated, business)
}

func (s *Server) updateBusiness(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")

	var req struct {
		Name string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}

	name, err := normalizeRequiredName(req.Name)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	business, err := s.businesses.Update(r.Context(), id, claims.UserID, name)
	if err != nil {
		writeSettingsError(w, err, "failed to update business")
		return
	}

	writeJSON(w, http.StatusOK, business)
}

func (s *Server) deleteBusiness(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")
	if err := s.businesses.Delete(r.Context(), id, claims.UserID); err != nil {
		writeSettingsError(w, err, "failed to delete business")
		return
	}

	w.WriteHeader(http.StatusNoContent)
}

// Transactions

func (s *Server) listTransactions(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	limit := 20
	offset := 0
	if l := r.URL.Query().Get("limit"); l != "" {
		_, _ = fmt.Sscanf(l, "%d", &limit)
	}
	if o := r.URL.Query().Get("offset"); o != "" {
		_, _ = fmt.Sscanf(o, "%d", &offset)
	}

	transactions, err := s.transactions.ListByUser(r.Context(), claims.UserID, limit, offset)
	if err != nil {
		http.Error(w, "failed to list transactions", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, transactions)
}

func (s *Server) createTransaction(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	var req struct {
		TransactionDate      string   `json:"transactionDate"`
		EntryKind            string   `json:"entryKind"`
		Amount               int64    `json:"amount"`
		Currency             string   `json:"currency"`
		AccountID            string   `json:"accountId"`
		DestinationAccountID *string  `json:"destinationAccountId"`
		CategoryID           *string  `json:"categoryId"`
		IncomeSourceID       *string  `json:"incomeSourceId"`
		BusinessID           *string  `json:"businessId"`
		AssetID              *string  `json:"assetId"`
		LoanID               *string  `json:"loanId"`
		Quantity             *float64 `json:"quantity"`
		UnitPrice            *int64   `json:"unitPrice"`
		Fees                 *int64   `json:"fees"`
		TransactionFee       *int64   `json:"transactionFee"`
		Note                 *string  `json:"note"`
		Source               string   `json:"source"`
		ImportID             *string  `json:"importId"`
		ClientID             *string  `json:"clientId"` // For offline sync
		OriginEventID        *string  `json:"originEventId"`
		OriginEventType      *string  `json:"originEventType"`
		HistoricalBackfill   bool     `json:"historicalBackfill"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	entryKind, err := normalizeAllowedValue(req.EntryKind, "", validTransactionEntryKinds, "entryKind")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	currency, err := normalizeCurrency(req.Currency)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if req.HistoricalBackfill {
		if err := validateHistoricalBackfill(entryKind, req.TransactionDate, time.Now()); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		req.AccountID = ""
		req.Source = historicalBackfillSource
	} else {
		if strings.TrimSpace(req.AccountID) == "" {
			http.Error(w, "accountId is required", http.StatusBadRequest)
			return
		}
		if strings.TrimSpace(req.Source) == "" || req.Source == historicalBackfillSource {
			req.Source = "manual"
		}
		// Every entry that moves through an account is checked here, not just
		// transfers: an entry in the wrong currency is invisible to balances.
		account, accountErr := s.accounts.GetActiveByID(r.Context(), req.AccountID, claims.UserID)
		if errors.Is(accountErr, store.ErrNotFound) {
			http.Error(w, "the account must be active and belong to the signed-in user", http.StatusBadRequest)
			return
		}
		if accountErr != nil {
			http.Error(w, "failed to validate the account", http.StatusInternalServerError)
			return
		}
		if err := validateEntryAccountCurrency(account, currency); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
	}
	if (entryKind == "saving_transfer" || entryKind == "loan_receivable_advance") && req.HistoricalBackfill {
		if req.DestinationAccountID == nil || strings.TrimSpace(*req.DestinationAccountID) == "" {
			http.Error(w, "destinationAccountId is required for this historical entry", http.StatusBadRequest)
			return
		}
		destinationAccount, destinationErr := s.accounts.GetActiveByID(r.Context(), *req.DestinationAccountID, claims.UserID)
		if errors.Is(destinationErr, store.ErrNotFound) {
			http.Error(w, "the destination account must be active and belong to the signed-in user", http.StatusBadRequest)
			return
		}
		if destinationErr != nil {
			http.Error(w, "failed to validate the destination account", http.StatusInternalServerError)
			return
		}
		if err := validateHistoricalTransferDestination(entryKind, destinationAccount, currency); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
	} else if entryKind == "saving_transfer" ||
		entryKind == "loan_receivable_advance" ||
		entryKind == "loan_receivable_repayment" {
		if req.DestinationAccountID == nil || strings.TrimSpace(*req.DestinationAccountID) == "" {
			http.Error(w, "destinationAccountId is required for transfers", http.StatusBadRequest)
			return
		}
		sourceAccount, sourceErr := s.accounts.GetActiveByID(r.Context(), req.AccountID, claims.UserID)
		destinationAccount, destinationErr := s.accounts.GetActiveByID(r.Context(), *req.DestinationAccountID, claims.UserID)
		if errors.Is(sourceErr, store.ErrNotFound) || errors.Is(destinationErr, store.ErrNotFound) {
			http.Error(w, "transfer accounts must be active and belong to the signed-in user", http.StatusBadRequest)
			return
		}
		if sourceErr != nil || destinationErr != nil {
			http.Error(w, "failed to validate transfer accounts", http.StatusInternalServerError)
			return
		}
		if err := validateTransferAccounts(sourceAccount, destinationAccount, currency); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		if err := validateLendingAccounts(entryKind, sourceAccount, destinationAccount); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
	}
	if entryKind == "investment_buy" {
		if req.AssetID == nil || strings.TrimSpace(*req.AssetID) == "" {
			http.Error(w, "assetId is required for investment purchases", http.StatusBadRequest)
			return
		}
		if req.Quantity == nil || math.IsNaN(*req.Quantity) || math.IsInf(*req.Quantity, 0) || *req.Quantity <= 0 {
			http.Error(w, "quantity must be greater than zero for investment purchases", http.StatusBadRequest)
			return
		}
		if req.UnitPrice == nil || *req.UnitPrice <= 0 {
			http.Error(w, "unitPrice must be greater than zero for investment purchases", http.StatusBadRequest)
			return
		}
		fees := int64(0)
		if req.Fees != nil {
			fees = *req.Fees
		}
		if fees < 0 {
			http.Error(w, "fees cannot be negative", http.StatusBadRequest)
			return
		}
		req.Amount = calculateInvestmentTotal(*req.Quantity, *req.UnitPrice, fees)
	}
	transactionFee := int64(0)
	if req.TransactionFee != nil {
		transactionFee = *req.TransactionFee
	}
	if transactionFee < 0 {
		http.Error(w, "transactionFee cannot be negative", http.StatusBadRequest)
		return
	}
	if entryKind == "investment_buy" && transactionFee > 0 {
		http.Error(w, "use the investment fee field for investment purchases", http.StatusBadRequest)
		return
	}

	if req.LoanID != nil {
		if err := s.loans.CheckMovementCurrency(r.Context(), claims.UserID, *req.LoanID, currency); err != nil {
			// A 400 is shown to the person; anything else the offline queue would
			// keep retrying, and this loan will not appear by itself.
			if errors.Is(err, store.ErrNotFound) || store.IsInvalidReference(err) {
				http.Error(w, invalidEntryReference, http.StatusBadRequest)
				return
			}
			writeSettingsError(w, err, "could not validate the loan")
			return
		}
	}

	// The entry, its fee and its idempotency key are one database transaction:
	// either all of them are recorded or a retry starts from nothing.
	dbTx, err := s.db.Begin(r.Context())
	if err != nil {
		writeInternalError(w, r, "transactions.begin", "could not record the transaction", err)
		return
	}
	defer dbTx.Rollback(r.Context())

	idempotencyKey := r.Header.Get("X-Idempotency-Key")
	if idempotencyKey != "" {
		cached, err := s.idempotencyKeys.ClaimWithTx(r.Context(), dbTx, claims.UserID, idempotencyKey, req)
		if errors.Is(err, store.ErrIdempotencyKeyReused) {
			http.Error(w, "idempotency key validation failed: "+err.Error(), http.StatusBadRequest)
			return
		}
		if err != nil {
			writeInternalError(w, r, "transactions.idempotency.claim", "could not record the transaction", err)
			return
		}
		if cached != nil {
			// Return cached response
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusCreated)
			w.Write(cached.Response)
			return
		}
	}

	transaction := store.Transaction{
		UserID:               claims.UserID,
		TransactionDate:      req.TransactionDate,
		EntryKind:            entryKind,
		Amount:               req.Amount,
		Currency:             currency,
		AccountID:            req.AccountID,
		DestinationAccountID: req.DestinationAccountID,
		CategoryID:           req.CategoryID,
		IncomeSourceID:       req.IncomeSourceID,
		BusinessID:           req.BusinessID,
		AssetID:              req.AssetID,
		LoanID:               req.LoanID,
		Quantity:             req.Quantity,
		UnitPrice:            req.UnitPrice,
		Fees:                 req.Fees,
		Note:                 req.Note,
		Source:               req.Source,
		ImportID:             req.ImportID,
		OriginEventID:        req.OriginEventID,
		OriginEventType:      req.OriginEventType,
	}

	var result store.Transaction
	if entryKind == "investment_buy" {
		var assetCurrency string
		assetErr := dbTx.QueryRow(r.Context(), `
			select currency
			from assets
			where id = $1 and user_id = $2
			for share
		`, *req.AssetID, claims.UserID).Scan(&assetCurrency)
		if errors.Is(assetErr, pgx.ErrNoRows) {
			http.Error(w, "asset must belong to the signed-in user", http.StatusBadRequest)
			return
		}
		if assetErr != nil {
			writeInternalError(w, r, "transactions.investment.validate_asset", "could not validate the investment", assetErr)
			return
		}
		if assetCurrency != currency {
			http.Error(w, "asset and transaction must use the same currency", http.StatusBadRequest)
			return
		}

		if !req.HistoricalBackfill {
			var accountCurrency, accountClass string
			accountErr := dbTx.QueryRow(r.Context(), `
				select currency, account_class
				from accounts
				where id = $1
				  and user_id = $2
				  and archived_at is null
				for share
			`, req.AccountID, claims.UserID).Scan(&accountCurrency, &accountClass)
			if errors.Is(accountErr, pgx.ErrNoRows) {
				http.Error(w, "payment account must be active and belong to the signed-in user", http.StatusBadRequest)
				return
			}
			if accountErr != nil {
				writeInternalError(w, r, "transactions.investment.validate_account", "could not validate the payment account", accountErr)
				return
			}
			if accountClass != "asset" {
				http.Error(w, "investment purchases must be paid from an asset account", http.StatusBadRequest)
				return
			}
			if accountCurrency != currency {
				http.Error(w, "payment account and investment must use the same currency", http.StatusBadRequest)
				return
			}
		}

		result, err = s.transactions.CreateWithTx(r.Context(), dbTx, transaction)
		if err != nil {
			writeCreateEntryError(w, r, "transactions.investment.create_transaction", "could not record the investment purchase", err)
			return
		}

		fees := int64(0)
		if req.Fees != nil {
			fees = *req.Fees
		}
		totalCost := calculateInvestmentTotal(*req.Quantity, *req.UnitPrice, fees)

		lot := store.AssetLot{
			UserID:          claims.UserID,
			AssetID:         *req.AssetID,
			TransactionID:   &result.ID,
			Quantity:        *req.Quantity,
			UnitPrice:       *req.UnitPrice,
			Fees:            fees,
			TotalCost:       totalCost,
			AcquisitionDate: req.TransactionDate,
		}

		if _, err = s.assetLots.CreateWithTx(r.Context(), dbTx, lot); err != nil {
			writeInternalError(w, r, "transactions.investment.create_lot", "could not record the investment purchase", err)
			return
		}
	} else if transactionFee > 0 {
		var originEventID string
		if transaction.OriginEventID != nil && strings.TrimSpace(*transaction.OriginEventID) != "" {
			originEventID = *transaction.OriginEventID
		} else if err := dbTx.QueryRow(r.Context(), `select gen_random_uuid()::text`).Scan(&originEventID); err != nil {
			writeInternalError(w, r, "transactions.fee.origin", "could not record the transaction", err)
			return
		}
		originEventType := "transaction_with_fee"
		transaction.OriginEventID = &originEventID
		if transaction.OriginEventType == nil {
			transaction.OriginEventType = &originEventType
		}

		result, err = s.transactions.CreateWithTx(r.Context(), dbTx, transaction)
		if err != nil {
			writeCreateEntryError(w, r, "transactions.fee.create_movement", "could not record the transaction", err)
			return
		}
		feeAccountID := movementFeeAccountID(entryKind, transaction.AccountID, transaction.DestinationAccountID)
		if _, err = s.transactions.CreateMovementFeeWithTx(r.Context(), dbTx, transaction, feeAccountID, transactionFee); err != nil {
			writeInternalError(w, r, "transactions.fee.create_expense", "could not record the transaction fee", err)
			return
		}
	} else {
		result, err = s.transactions.CreateWithTx(r.Context(), dbTx, transaction)
		if err != nil {
			writeCreateEntryError(w, r, "transactions.create", "could not record the transaction", err)
			return
		}
	}

	if idempotencyKey != "" {
		respData, err := json.Marshal(result)
		if err == nil {
			err = s.idempotencyKeys.StoreWithTx(r.Context(), dbTx, claims.UserID, idempotencyKey, req, respData)
		}
		if err != nil {
			writeInternalError(w, r, "transactions.idempotency.store", "could not record the transaction", err)
			return
		}
	}
	if err := dbTx.Commit(r.Context()); err != nil {
		writeInternalError(w, r, "transactions.commit", "could not record the transaction", err)
		return
	}

	writeJSON(w, http.StatusCreated, result)
}

const invalidEntryReference = "something this entry uses is no longer available; check its account, category and date"

// writeCreateEntryError separates an entry that can never be saved as it stands
// from a server that is having a bad moment: the offline queue shows the first
// to the person and keeps retrying the second.
func writeCreateEntryError(w http.ResponseWriter, r *http.Request, operation, publicMessage string, err error) {
	if store.IsInvalidReference(err) {
		http.Error(w, invalidEntryReference, http.StatusBadRequest)
		return
	}
	writeInternalError(w, r, operation, publicMessage, err)
}

func movementFeeAccountID(entryKind, sourceAccountID string, destinationAccountID *string) string {
	if entryKind == "loan_receivable_repayment" && destinationAccountID != nil {
		return *destinationAccountID
	}
	return sourceAccountID
}

/*
validateEntryAccountCurrency keeps a movement in the currency of the account it
moves through.

Balances match a transaction to its account on currency as well as id, so a
transaction saved against an account in some other currency is stored and listed
but counts toward no balance anywhere — it simply goes missing from the books
with nothing reporting an error. Transfers were already covered by
validateTransferAccounts; ordinary expenses and income were not.
*/
func validateEntryAccountCurrency(account store.Account, currency string) error {
	if account.Currency != currency {
		return errors.New("entry currency must match the account it moves through")
	}
	return nil
}

func validateTransferAccounts(source, destination store.Account, currency string) error {
	if source.ID == destination.ID {
		return errors.New("source and destination accounts must be different")
	}
	if source.AccountClass != "asset" || destination.AccountClass != "asset" {
		return errors.New("transfers are only allowed between active asset accounts")
	}
	if source.Currency != destination.Currency || source.Currency != currency {
		return errors.New("transfer accounts must use the same currency")
	}
	return nil
}

func validateLendingAccounts(entryKind string, source, destination store.Account) error {
	switch entryKind {
	case "loan_receivable_advance":
		if source.AccountType == "receivable" || destination.AccountType != "receivable" {
			return errors.New("money lent must move from a cash account to money owed to you")
		}
	case "loan_receivable_repayment":
		if source.AccountType != "receivable" || destination.AccountType == "receivable" {
			return errors.New("a repayment must move from money owed to you into a cash account")
		}
	}
	return nil
}

func validateHistoricalTransferDestination(entryKind string, destination store.Account, currency string) error {
	if destination.AccountClass != "asset" || destination.Currency != currency {
		return errors.New("historical transfers must use an active asset account in the same currency")
	}
	switch entryKind {
	case "saving_transfer":
		if destination.AccountType != "savings" {
			return errors.New("historical savings must be added to a savings account")
		}
	case "loan_receivable_advance":
		if destination.AccountType != "receivable" {
			return errors.New("historical money lent must be added to money owed to you")
		}
	}
	return nil
}

func calculateInvestmentTotal(quantity float64, unitPrice, fees int64) int64 {
	return int64(math.Round(quantity*float64(unitPrice))) + fees
}

func (s *Server) updateTransaction(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")

	var req struct {
		TransactionDate      string  `json:"transactionDate"`
		EntryKind            string  `json:"entryKind"`
		Amount               int64   `json:"amount"`
		AccountID            string  `json:"accountId"`
		DestinationAccountID *string `json:"destinationAccountId"`
		CategoryID           *string `json:"categoryId"`
		IncomeSourceID       *string `json:"incomeSourceId"`
		BusinessID           *string `json:"businessId"`
		Note                 *string `json:"note"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	existing, err := s.transactions.GetByID(r.Context(), id, claims.UserID)
	if err != nil {
		writeSettingsError(w, err, "failed to load transaction")
		return
	}
	entryKind, err := normalizeAllowedValue(req.EntryKind, "", validTransactionEntryKinds, "entryKind")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if entryKind != existing.EntryKind {
		http.Error(w, "entryKind cannot be changed", http.StatusBadRequest)
		return
	}
	if !isEditableTransaction(existing) {
		http.Error(w, "this linked transaction must be corrected from its original loan or investment workflow", http.StatusBadRequest)
		return
	}
	if req.Amount <= 0 {
		http.Error(w, "amount must be greater than zero", http.StatusBadRequest)
		return
	}
	if _, err := time.Parse("2006-01-02", req.TransactionDate); err != nil {
		http.Error(w, "transactionDate must use YYYY-MM-DD", http.StatusBadRequest)
		return
	}

	req.AccountID = strings.TrimSpace(req.AccountID)
	if existing.Source != historicalBackfillSource && req.AccountID == "" {
		http.Error(w, "accountId is required", http.StatusBadRequest)
		return
	}
	var sourceAccount store.Account
	if req.AccountID != "" {
		sourceAccount, err = s.accounts.GetActiveByID(r.Context(), req.AccountID, claims.UserID)
		if err != nil {
			writeSettingsError(w, err, "failed to validate transaction account")
			return
		}
		if sourceAccount.Currency != existing.Currency {
			http.Error(w, "account and transaction must use the same currency", http.StatusBadRequest)
			return
		}
		if sourceAccount.AccountClass != "asset" {
			http.Error(w, "transactions can only use active asset accounts", http.StatusBadRequest)
			return
		}
	}

	isTransfer := entryKind == "saving_transfer" || entryKind == "loan_receivable_advance" || entryKind == "loan_receivable_repayment"
	if isTransfer {
		if req.DestinationAccountID == nil || strings.TrimSpace(*req.DestinationAccountID) == "" {
			http.Error(w, "destinationAccountId is required for transfers", http.StatusBadRequest)
			return
		}
		destinationID := strings.TrimSpace(*req.DestinationAccountID)
		req.DestinationAccountID = &destinationID
		destinationAccount, destinationErr := s.accounts.GetActiveByID(r.Context(), destinationID, claims.UserID)
		if destinationErr != nil {
			writeSettingsError(w, destinationErr, "failed to validate destination account")
			return
		}
		if req.AccountID == "" && existing.Source == historicalBackfillSource &&
			(entryKind == "saving_transfer" || entryKind == "loan_receivable_advance") {
			if err := validateHistoricalTransferDestination(entryKind, destinationAccount, existing.Currency); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
		} else {
			if err := validateTransferAccounts(sourceAccount, destinationAccount, existing.Currency); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			if err := validateLendingAccounts(entryKind, sourceAccount, destinationAccount); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
		}
	} else {
		req.DestinationAccountID = nil
	}

	if req.CategoryID != nil && strings.TrimSpace(*req.CategoryID) != "" {
		categoryID := strings.TrimSpace(*req.CategoryID)
		category, categoryErr := s.categories.GetByID(r.Context(), categoryID, claims.UserID)
		if categoryErr != nil {
			writeSettingsError(w, categoryErr, "failed to validate transaction category")
			return
		}
		expectedGroup := "expense"
		if entryKind == "income_earned" {
			expectedGroup = "income"
		}
		if category.CategoryGroup != expectedGroup {
			http.Error(w, "category does not match the transaction type", http.StatusBadRequest)
			return
		}
		req.CategoryID = &categoryID
	} else {
		req.CategoryID = nil
	}

	tx := store.Transaction{
		TransactionDate:      req.TransactionDate,
		EntryKind:            entryKind,
		Amount:               req.Amount,
		AccountID:            req.AccountID,
		DestinationAccountID: req.DestinationAccountID,
		CategoryID:           req.CategoryID,
		IncomeSourceID:       req.IncomeSourceID,
		BusinessID:           req.BusinessID,
		Note:                 req.Note,
	}

	dbTx, err := s.db.Begin(r.Context())
	if err != nil {
		writeInternalError(w, r, "transactions.update.begin", "failed to update transaction", err)
		return
	}
	defer dbTx.Rollback(r.Context())

	result, err := s.transactions.UpdateWithTx(r.Context(), dbTx, id, claims.UserID, tx)
	if err != nil {
		writeSettingsError(w, err, "failed to update transaction")
		return
	}
	if existing.OriginEventID != nil && existing.OriginEventType != nil && *existing.OriginEventType == "transaction_with_fee" {
		feeAccountID := movementFeeAccountID(entryKind, req.AccountID, req.DestinationAccountID)
		if _, err := dbTx.Exec(r.Context(), `
			update transactions fee
			set account_id = $4, transaction_date = $5, updated_at = now()
			where `+store.LinkedFeePredicate, claims.UserID, *existing.OriginEventID, existing.ID, nullableAccountIDForUpdate(feeAccountID), req.TransactionDate); err != nil {
			writeInternalError(w, r, "transactions.update.fee", "failed to update linked transaction fee", err)
			return
		}
	}
	if err := dbTx.Commit(r.Context()); err != nil {
		writeInternalError(w, r, "transactions.update.commit", "failed to update transaction", err)
		return
	}

	writeJSON(w, http.StatusOK, result)
}

func isEditableTransaction(transaction store.Transaction) bool {
	if transaction.AssetID != nil || transaction.LoanID != nil {
		return false
	}
	if transaction.OriginEventType != nil && *transaction.OriginEventType != "transaction_with_fee" && *transaction.OriginEventType != "transaction_fee" {
		return false
	}
	switch transaction.EntryKind {
	case "expense_living", "income_earned", "saving_transfer", "loan_receivable_advance", "loan_receivable_repayment":
		return true
	default:
		return false
	}
}

func nullableAccountIDForUpdate(accountID string) any {
	if accountID == "" {
		return nil
	}
	return accountID
}

func (s *Server) deleteTransaction(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")
	existing, err := s.transactions.GetByID(r.Context(), id, claims.UserID)
	if err != nil {
		writeSettingsError(w, err, "failed to load transaction")
		return
	}
	if !isEditableTransaction(existing) {
		http.Error(w, "this entry is part of a loan or investment; correct it from there", http.StatusBadRequest)
		return
	}
	switch err := s.transactions.DeleteEntry(r.Context(), existing); {
	case err == nil:
	case errors.Is(err, store.ErrLoanPartlyRepaid):
		http.Error(w, "some of this money has already been repaid; delete the repayments first", http.StatusBadRequest)
		return
	case errors.Is(err, store.ErrEntryAccountClosed):
		http.Error(w, "this entry belongs to an account you have closed, so it can no longer be deleted", http.StatusBadRequest)
		return
	case errors.Is(err, store.ErrNotFound):
		writeSettingsError(w, err, "")
		return
	default:
		writeInternalError(w, r, "transactions.delete", "could not delete the entry", err)
		return
	}

	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) dashboardSummary(w http.ResponseWriter, r *http.Request) {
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
		http.Error(w, "failed to get summary", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, map[string]interface{}{
		"income":           dashboard.Income,
		"borrowed":         dashboard.Borrowed,
		"expense":          dashboard.Expense,
		"livingExpense":    dashboard.LivingExpense,
		"debtInterestFees": dashboard.DebtInterestFees,
		"debtPrincipal":    dashboard.DebtPrincipal,
		"saving":           dashboard.Saving,
		"investment":       dashboard.Investment,
		"operatingBalance": dashboard.OperatingBalance,
		"freeCashFlow":     dashboard.FreeCashFlow,
		"netCashFlow":      dashboard.NetCashFlow,
	})
}

// Imports

func (s *Server) uploadExcel(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	if err := r.ParseMultipartForm(25 * 1024 * 1024); err != nil {
		http.Error(w, "failed to parse form", http.StatusBadRequest)
		return
	}

	accountID := strings.TrimSpace(r.FormValue("accountId"))
	newAccountName := strings.TrimSpace(r.FormValue("newAccountName"))
	newAccountCurrency := strings.TrimSpace(r.FormValue("newAccountCurrency"))

	accounts, err := s.accounts.ListByUser(r.Context(), claims.UserID)
	if err != nil {
		http.Error(w, "failed to load accounts", http.StatusInternalServerError)
		return
	}

	var selectedAccount *store.Account
	for _, account := range accounts {
		if account.ID == accountID {
			selectedAccount = &account
			break
		}
	}
	if selectedAccount == nil {
		if newAccountName == "" {
			http.Error(w, "choose an account or create one for import", http.StatusBadRequest)
			return
		}

		currency, err := normalizeCurrency(newAccountCurrency)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		accountName, err := normalizeRequiredName(newAccountName)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}

		createdAccount, err := s.accounts.Create(r.Context(), claims.UserID, accountName, "cash", "asset", currency, 0)
		if err != nil {
			writeSettingsError(w, err, "failed to create import account")
			return
		}
		selectedAccount = &createdAccount
	}

	fileHeaders := r.MultipartForm.File["files"]
	if len(fileHeaders) == 0 {
		fileHeaders = r.MultipartForm.File["file"]
	}
	if len(fileHeaders) == 0 {
		http.Error(w, "at least one workbook is required", http.StatusBadRequest)
		return
	}

	// Each workbook becomes its own import record so a single bad file fails on
	// its own without aborting the others, and every year can be reviewed,
	// confirmed, and undone independently.
	results := make([]store.Import, 0, len(fileHeaders))
	succeeded := 0
	for _, header := range fileHeaders {
		imp, err := s.imports.Create(r.Context(), claims.UserID, header.Filename)
		if err != nil {
			http.Error(w, "failed to create import", http.StatusInternalServerError)
			return
		}

		if err := s.ingestLegacyWorkbook(r, claims.UserID, imp.ID, header, selectedAccount); err != nil {
			msg := err.Error()
			_ = s.imports.UpdateStatus(r.Context(), imp.ID, claims.UserID, "failed", &msg)
		} else if err := s.imports.UpdateStatus(r.Context(), imp.ID, claims.UserID, "ready_to_confirm", nil); err != nil {
			http.Error(w, "failed to update import status", http.StatusInternalServerError)
			return
		} else {
			succeeded++
		}

		refreshed, err := s.imports.GetByID(r.Context(), imp.ID, claims.UserID)
		if err == nil {
			imp = refreshed
		}
		results = append(results, imp)
	}

	// Only fail the whole request when nothing imported; a partial batch still
	// returns so the UI can show which years succeeded and which failed.
	if succeeded == 0 {
		writeJSON(w, http.StatusBadRequest, results)
		return
	}

	writeJSON(w, http.StatusCreated, results)
}

// ingestLegacyWorkbook parses one uploaded workbook into mapped import rows for
// the given import record. It returns an error describing the first failure;
// the caller marks the import failed and moves on to the next file.
func (s *Server) ingestLegacyWorkbook(r *http.Request, userID, importID string, header *multipart.FileHeader, account *store.Account) error {
	file, err := header.Open()
	if err != nil {
		return fmt.Errorf("failed to open workbook")
	}
	payload, err := io.ReadAll(file)
	file.Close()
	if err != nil {
		return fmt.Errorf("failed to read workbook")
	}

	entries, err := parseLegacyWorkbook(header.Filename, payload, account.Currency, account.ID)
	if err != nil {
		return err
	}
	if len(entries) == 0 {
		return fmt.Errorf("no importable rows were found in %s", header.Filename)
	}

	for _, entry := range entries {
		row, err := s.imports.CreateRow(r.Context(), importID, entry.Raw.SheetName, entry.Raw.EntryIndex, marshalLegacyJSON(entry.Raw))
		if err != nil {
			return fmt.Errorf("failed to save import rows")
		}
		if err := s.imports.UpdateRowMapped(r.Context(), row.ID, marshalLegacyJSON(entry.Mapped), nil); err != nil {
			return fmt.Errorf("failed to map import rows")
		}
	}
	return nil
}

func (s *Server) listImports(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	imports, err := s.imports.ListByUser(r.Context(), claims.UserID)
	if err != nil {
		http.Error(w, "failed to list imports", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, imports)
}

func (s *Server) getImport(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")
	imp, err := s.imports.GetByID(r.Context(), id, claims.UserID)
	if err != nil {
		http.Error(w, "import not found", http.StatusNotFound)
		return
	}

	writeJSON(w, http.StatusOK, imp)
}

func (s *Server) previewImport(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")
	imp, err := s.imports.GetByID(r.Context(), id, claims.UserID)
	if err != nil {
		http.Error(w, "import not found", http.StatusNotFound)
		return
	}

	// Get first 10 rows for preview
	rows, err := s.imports.GetRowsByImportID(r.Context(), id, 10, 0)
	if err != nil {
		http.Error(w, "failed to get preview", http.StatusInternalServerError)
		return
	}

	imp.Rows = rows
	writeJSON(w, http.StatusOK, imp)
}

func (s *Server) updateMappings(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")

	var req struct {
		Mappings json.RawMessage `json:"mappings"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}

	if err := s.imports.UpdateMappings(r.Context(), id, claims.UserID, req.Mappings); err != nil {
		http.Error(w, "failed to update mappings", http.StatusInternalServerError)
		return
	}

	if err := s.imports.UpdateStatus(r.Context(), id, claims.UserID, "ready_to_confirm", nil); err != nil {
		http.Error(w, "failed to update status", http.StatusInternalServerError)
		return
	}

	imp, _ := s.imports.GetByID(r.Context(), id, claims.UserID)
	writeJSON(w, http.StatusOK, imp)
}

func (s *Server) confirmImport(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")
	imp, err := s.imports.GetByID(r.Context(), id, claims.UserID)
	if err != nil {
		http.Error(w, "import not found", http.StatusNotFound)
		return
	}

	if imp.Status != "ready_to_confirm" {
		http.Error(w, "import not ready to confirm", http.StatusBadRequest)
		return
	}

	// Get all rows and create transactions for each
	rows, err := s.imports.GetRows(r.Context(), id)
	if err != nil {
		http.Error(w, "failed to get rows", http.StatusInternalServerError)
		return
	}

	categories, err := s.categories.ListByUser(r.Context(), claims.UserID)
	if err != nil {
		http.Error(w, "failed to load categories", http.StatusInternalServerError)
		return
	}
	categoryIDsByName := make(map[string]string, len(categories))
	for _, category := range categories {
		categoryIDsByName[strings.ToLower(category.CategoryGroup)+"::"+strings.ToLower(strings.TrimSpace(category.Name))] = category.ID
	}

	incomeSources, err := s.incomeSources.ListByUser(r.Context(), claims.UserID)
	if err != nil {
		http.Error(w, "failed to load income sources", http.StatusInternalServerError)
		return
	}
	incomeSourceIDsByName := make(map[string]string, len(incomeSources))
	for _, source := range incomeSources {
		incomeSourceIDsByName[strings.ToLower(strings.TrimSpace(source.Name))] = source.ID
	}

	for _, row := range rows {
		if row.Mapped == nil {
			continue
		}

		var txData legacyMappedTransaction
		if err := json.Unmarshal(*row.Mapped, &txData); err != nil {
			continue
		}

		var categoryID *string
		if txData.CategoryName != nil && strings.TrimSpace(*txData.CategoryName) != "" {
			key := "expense::" + strings.ToLower(strings.TrimSpace(*txData.CategoryName))
			idValue, exists := categoryIDsByName[key]
			if !exists {
				category, err := s.categories.Create(r.Context(), claims.UserID, *txData.CategoryName, "expense", nil)
				if err != nil {
					continue
				}
				idValue = category.ID
				categoryIDsByName[key] = idValue
			}
			categoryID = &idValue
		}

		var incomeSourceID *string
		if txData.IncomeSourceName != nil && strings.TrimSpace(*txData.IncomeSourceName) != "" {
			key := strings.ToLower(strings.TrimSpace(*txData.IncomeSourceName))
			idValue, exists := incomeSourceIDsByName[key]
			if !exists {
				source, err := s.incomeSources.Create(r.Context(), claims.UserID, *txData.IncomeSourceName, inferIncomeSourceType(*txData.IncomeSourceName))
				if err != nil {
					continue
				}
				idValue = source.ID
				incomeSourceIDsByName[key] = idValue
			}
			incomeSourceID = &idValue
		}

		tx := store.Transaction{
			UserID:          claims.UserID,
			TransactionDate: txData.TransactionDate,
			EntryKind:       txData.EntryKind,
			Amount:          txData.Amount,
			Currency:        txData.Currency,
			AccountID:       txData.AccountID,
			CategoryID:      categoryID,
			IncomeSourceID:  incomeSourceID,
			Note:            txData.Note,
			Source:          "import",
			ImportID:        &id,
		}

		s.transactions.Create(r.Context(), tx)
	}

	if err := s.imports.UpdateStatus(r.Context(), id, claims.UserID, "confirmed", nil); err != nil {
		http.Error(w, "failed to confirm import", http.StatusInternalServerError)
		return
	}

	imp, _ = s.imports.GetByID(r.Context(), id, claims.UserID)
	writeJSON(w, http.StatusOK, imp)
}

func (s *Server) undoImport(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")
	imp, err := s.imports.GetByID(r.Context(), id, claims.UserID)
	if err != nil {
		http.Error(w, "import not found", http.StatusNotFound)
		return
	}

	if imp.Status != "confirmed" {
		http.Error(w, "only confirmed imports can be undone", http.StatusBadRequest)
		return
	}

	if _, err := s.db.Exec(r.Context(), `
		update transactions
		set deleted_at = now(), updated_at = now()
		where user_id = $1 and import_id = $2 and deleted_at is null
	`, claims.UserID, id); err != nil {
		http.Error(w, "failed to undo imported transactions", http.StatusInternalServerError)
		return
	}

	if err := s.imports.UpdateStatus(r.Context(), id, claims.UserID, "undone", nil); err != nil {
		http.Error(w, "failed to undo import", http.StatusInternalServerError)
		return
	}

	imp, _ = s.imports.GetByID(r.Context(), id, claims.UserID)
	writeJSON(w, http.StatusOK, imp)
}

// Investment Types

func (s *Server) listInvestmentTypes(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	types, err := s.investmentTypes.ListByUser(r.Context(), claims.UserID)
	if err != nil {
		http.Error(w, "failed to list investment types", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, types)
}

func (s *Server) createInvestmentType(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	var req struct {
		Name string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}

	invType, err := s.investmentTypes.Create(r.Context(), claims.UserID, req.Name)
	if err != nil {
		http.Error(w, "failed to create investment type", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusCreated, invType)
}

func (s *Server) updateInvestmentType(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")

	var req struct {
		Name string `json:"name"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}

	invType, err := s.investmentTypes.Update(r.Context(), id, claims.UserID, req.Name)
	if err != nil {
		http.Error(w, "failed to update investment type", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, invType)
}

func (s *Server) deleteInvestmentType(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")
	if err := s.investmentTypes.Delete(r.Context(), id, claims.UserID); err != nil {
		http.Error(w, "failed to delete investment type", http.StatusInternalServerError)
		return
	}

	w.WriteHeader(http.StatusNoContent)
}

// Assets

func (s *Server) listAssets(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	assets, err := s.assets.ListByUser(r.Context(), claims.UserID)
	if err != nil {
		http.Error(w, "failed to list assets", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, assets)
}

func (s *Server) createAsset(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	var req struct {
		InvestmentTypeID string  `json:"investmentTypeId"`
		AssetClass       string  `json:"assetClass"`
		Name             string  `json:"name"`
		Symbol           *string `json:"symbol"`
		Currency         string  `json:"currency"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	name, err := normalizeRequiredName(req.Name)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	assetClass, err := normalizeAllowedValue(req.AssetClass, "other", validAssetClasses, "assetClass")
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	currency, err := normalizeCurrency(req.Currency)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	symbol := normalizeOptionalSymbol(req.Symbol)

	asset, err := s.assets.Create(r.Context(), claims.UserID, req.InvestmentTypeID, assetClass, name, currency, symbol)
	if err != nil {
		if errors.Is(err, store.ErrConflict) {
			http.Error(w, "an asset with that ticker symbol already exists", http.StatusConflict)
			return
		}
		if errors.Is(err, store.ErrNotFound) {
			http.Error(w, "investment type not found", http.StatusBadRequest)
			return
		}
		http.Error(w, "failed to create asset", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusCreated, asset)
}

func normalizeOptionalSymbol(symbol *string) *string {
	if symbol == nil {
		return nil
	}
	normalized := strings.ToUpper(strings.TrimSpace(*symbol))
	if normalized == "" {
		return nil
	}
	return &normalized
}

func (s *Server) updateAsset(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")

	var req struct {
		AssetClass string  `json:"assetClass"`
		Name       string  `json:"name"`
		Symbol     *string `json:"symbol"`
		Currency   string  `json:"currency"`
	}
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request", http.StatusBadRequest)
		return
	}
	name, err := normalizeRequiredName(req.Name)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	// Left out means unchanged. Filling in the defaults used for a new
	// investment would turn a rename into a move to kwacha.
	assetClass, currency := "", ""
	if strings.TrimSpace(req.AssetClass) != "" {
		if assetClass, err = normalizeAllowedValue(req.AssetClass, "other", validAssetClasses, "assetClass"); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
	}
	if strings.TrimSpace(req.Currency) != "" {
		if currency, err = normalizeCurrency(req.Currency); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
	}

	asset, err := s.assets.Update(r.Context(), id, claims.UserID, assetClass, name, currency, normalizeOptionalSymbol(req.Symbol))
	if err != nil {
		if errors.Is(err, store.ErrConflict) {
			http.Error(w, "an asset with that ticker symbol already exists", http.StatusConflict)
			return
		}
		if errors.Is(err, store.ErrAssetIdentityLocked) {
			http.Error(w, "this investment already has a history in its current currency and type; add a new investment instead", http.StatusConflict)
			return
		}
		if errors.Is(err, store.ErrNotFound) {
			http.Error(w, "asset not found", http.StatusNotFound)
			return
		}
		http.Error(w, "failed to update asset", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, asset)
}

func (s *Server) deleteAsset(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	id := chi.URLParam(r, "id")
	if err := s.assets.Delete(r.Context(), id, claims.UserID); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			http.Error(w, "investment not found", http.StatusNotFound)
			return
		}
		if errors.Is(err, store.ErrAssetHasActivity) {
			http.Error(w, "investment cannot be deleted after sales, dividends, reinvestments, or confirmed coupons", http.StatusConflict)
			return
		}
		http.Error(w, "failed to delete asset", http.StatusInternalServerError)
		return
	}

	w.WriteHeader(http.StatusNoContent)
}

// Investments

func (s *Server) getHoldings(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	holdings, err := s.assetLots.ListAllHoldings(r.Context(), claims.UserID)
	if err != nil {
		http.Error(w, "failed to get holdings", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, holdings)
}

func (s *Server) getInvestmentSummary(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	// Get all investment types for user
	types, err := s.investmentTypes.ListByUser(r.Context(), claims.UserID)
	if err != nil {
		http.Error(w, "failed to get investment types", http.StatusInternalServerError)
		return
	}

	// For each type, get assets and calculate totals
	summary := make([]map[string]interface{}, 0)
	for _, invType := range types {
		assets, _ := s.assets.ListByInvestmentType(r.Context(), claims.UserID, invType.ID)

		// Calculate total invested and total value for this type
		totalInvested := int64(0)
		totalAssets := 0
		for _, asset := range assets {
			holding, _ := s.assetLots.GetHolding(r.Context(), claims.UserID, asset.ID)
			if holding != nil {
				if tc, ok := holding["totalCost"].(int64); ok {
					totalInvested += tc
				}
				totalAssets++
			}
		}

		summary = append(summary, map[string]interface{}{
			"type":          invType.Name,
			"typeId":        invType.ID,
			"assetCount":    len(assets),
			"totalInvested": totalInvested,
		})
	}

	writeJSON(w, http.StatusOK, summary)
}

// Sync

func (s *Server) syncStatus(w http.ResponseWriter, r *http.Request) {
	claims, ok := auth.ClaimsFromContext(r.Context())
	if !ok {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}

	_ = claims // User is authenticated, used for permission check
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"synced":   true,
		"pending":  0,
		"lastSync": "now",
	})
}
