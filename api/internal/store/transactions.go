package store

import (
	"context"
	"database/sql"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Transaction struct {
	ID                   string   `json:"id"`
	UserID               string   `json:"userId"`
	TransactionDate      string   `json:"transactionDate"`
	EntryKind            string   `json:"entryKind"` // income, expense, transfers, lending, investments, and debt movements
	Amount               int64    `json:"amount"`    // in cents
	Currency             string   `json:"currency"`
	AccountID            string   `json:"accountId,omitempty"`
	DestinationAccountID *string  `json:"destinationAccountId"`
	CategoryID           *string  `json:"categoryId"`
	CategoryName         *string  `json:"categoryName,omitempty"`
	IncomeSourceID       *string  `json:"incomeSourceId"`
	BusinessID           *string  `json:"businessId"`
	AssetID              *string  `json:"assetId"`
	LoanID               *string  `json:"loanId"`
	Quantity             *float64 `json:"quantity"`
	UnitPrice            *int64   `json:"unitPrice"`
	Fees                 *int64   `json:"fees"`
	Note                 *string  `json:"note"`
	Source               string   `json:"source"` // manual, import, adjustment
	ImportID             *string  `json:"importId"`
	OriginEventID        *string  `json:"originEventId"`
	OriginEventType      *string  `json:"originEventType"`
	DeletedAt            *string  `json:"deletedAt"`
	CreatedAt            string   `json:"createdAt"`
	UpdatedAt            string   `json:"updatedAt"`
}

type TransactionStore struct {
	db *pgxpool.Pool
}

func NewTransactionStore(db *pgxpool.Pool) *TransactionStore {
	return &TransactionStore{db: db}
}

func (s *TransactionStore) ListByUser(ctx context.Context, userID string, limit, offset int) ([]Transaction, error) {
	rows, err := s.db.Query(ctx, `
		select t.id, t.user_id, t.transaction_date::text, t.entry_kind, t.amount::bigint, t.currency, t.account_id, t.destination_account_id, t.category_id,
		       income_source_id, business_id, asset_id, loan_id, quantity, unit_price::bigint, fees::bigint, note, source, import_id,
		       origin_event_id::text, origin_event_type, deleted_at::text, t.created_at::text, t.updated_at::text, c.name
		from transactions t
		left join categories c on c.id = t.category_id and c.user_id = t.user_id
		where t.user_id = $1 and t.deleted_at is null
		  -- Borrowing is stored as a cash receipt plus a matching liability
		  -- increase. The latter is an internal accounting counterpart, not a
		  -- second user activity. Keep it in the ledger for balances, but omit it
		  -- from the user-facing activity feed before limit/offset are applied.
		  and not exists (
			select 1
			from loans l
			where l.id = t.loan_id
			  and l.user_id = t.user_id
			  and t.origin_event_type = 'borrowed_money'
			  and t.entry_kind = 'income_borrowed'
			  and t.account_id = l.liability_account_id
		  )
		order by t.transaction_date desc, t.created_at desc
		limit $2 offset $3
	`, userID, limit, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var transactions []Transaction
	for rows.Next() {
		var t Transaction
		var accountID *string
		if err := rows.Scan(
			&t.ID, &t.UserID, &t.TransactionDate, &t.EntryKind, &t.Amount, &t.Currency,
			&accountID, &t.DestinationAccountID, &t.CategoryID, &t.IncomeSourceID, &t.BusinessID, &t.AssetID, &t.LoanID,
			&t.Quantity, &t.UnitPrice, &t.Fees, &t.Note, &t.Source, &t.ImportID,
			&t.OriginEventID, &t.OriginEventType, &t.DeletedAt, &t.CreatedAt, &t.UpdatedAt, &t.CategoryName,
		); err != nil {
			return nil, err
		}
		if accountID != nil {
			t.AccountID = *accountID
		}
		transactions = append(transactions, t)
	}

	return transactions, rows.Err()
}

func (s *TransactionStore) GetByID(ctx context.Context, id, userID string) (Transaction, error) {
	var result Transaction
	var accountID *string
	err := s.db.QueryRow(ctx, `
		select t.id, t.user_id, t.transaction_date::text, t.entry_kind, t.amount::bigint, t.currency, t.account_id, t.destination_account_id, t.category_id,
		       t.income_source_id, t.business_id, t.asset_id, t.loan_id, t.quantity, t.unit_price::bigint, t.fees::bigint, t.note, t.source, t.import_id,
		       t.origin_event_id::text, t.origin_event_type, t.deleted_at::text, t.created_at::text, t.updated_at::text, c.name
		from transactions t
		left join categories c on c.id = t.category_id and c.user_id = t.user_id
		where t.id = $1 and t.user_id = $2 and t.deleted_at is null
	`, id, userID).Scan(
		&result.ID, &result.UserID, &result.TransactionDate, &result.EntryKind, &result.Amount, &result.Currency,
		&accountID, &result.DestinationAccountID, &result.CategoryID, &result.IncomeSourceID, &result.BusinessID, &result.AssetID, &result.LoanID,
		&result.Quantity, &result.UnitPrice, &result.Fees, &result.Note, &result.Source, &result.ImportID,
		&result.OriginEventID, &result.OriginEventType, &result.DeletedAt, &result.CreatedAt, &result.UpdatedAt, &result.CategoryName,
	)
	if accountID != nil {
		result.AccountID = *accountID
	}
	return result, normalizeWriteError(err)
}

func (s *TransactionStore) Create(ctx context.Context, tx Transaction) (Transaction, error) {
	return createTransaction(ctx, s.db, tx)
}

func (s *TransactionStore) CreateWithTx(ctx context.Context, dbTx pgx.Tx, tx Transaction) (Transaction, error) {
	return createTransaction(ctx, dbTx, tx)
}

// CreateMovementFeeWithTx records a movement's service charge as its own
// categorized expense. Keeping it separate preserves the principal movement
// amount and lets transfers credit the full amount to their destination.
func (s *TransactionStore) CreateMovementFeeWithTx(ctx context.Context, dbTx pgx.Tx, movement Transaction, accountID string, feeMinor int64) (Transaction, error) {
	categoryID, err := ensureTransactionFeeCategory(ctx, dbTx, movement.UserID)
	if err != nil {
		return Transaction{}, err
	}

	note := "Transaction fee"
	if movement.Note != nil && *movement.Note != "" {
		note += " - " + *movement.Note
	}
	feeOriginType := "transaction_fee"
	return createTransaction(ctx, dbTx, Transaction{
		UserID:          movement.UserID,
		TransactionDate: movement.TransactionDate,
		EntryKind:       "expense_living",
		Amount:          feeMinor,
		Currency:        movement.Currency,
		AccountID:       accountID,
		CategoryID:      &categoryID,
		Note:            &note,
		Source:          movement.Source,
		OriginEventID:   movement.OriginEventID,
		OriginEventType: &feeOriginType,
	})
}

type transactionRowQuerier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func createTransaction(ctx context.Context, db transactionRowQuerier, tx Transaction) (Transaction, error) {
	fees := int64(0)
	if tx.Fees != nil {
		fees = *tx.Fees
	}

	note := ""
	if tx.Note != nil {
		note = *tx.Note
	}

	var result Transaction
	var accountID *string
	err := db.QueryRow(ctx, `
		insert into transactions (
			user_id, transaction_date, entry_kind, amount, currency, account_id, destination_account_id, category_id,
			income_source_id, business_id, asset_id, loan_id, quantity, unit_price, fees, note, source, import_id,
			origin_event_id, origin_event_type
		) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
		returning id, user_id, transaction_date::text, entry_kind, amount::bigint, currency, account_id, destination_account_id, category_id,
		          income_source_id, business_id, asset_id, loan_id, quantity, unit_price::bigint, fees::bigint, note, source, import_id,
		          origin_event_id::text, origin_event_type, deleted_at::text, created_at::text, updated_at::text
		`, tx.UserID, tx.TransactionDate, tx.EntryKind, tx.Amount, tx.Currency, nullableAccountID(tx.AccountID), tx.DestinationAccountID, tx.CategoryID,
		tx.IncomeSourceID, tx.BusinessID, tx.AssetID, tx.LoanID, tx.Quantity, tx.UnitPrice, fees, note, tx.Source, tx.ImportID,
		tx.OriginEventID, tx.OriginEventType,
	).Scan(
		&result.ID, &result.UserID, &result.TransactionDate, &result.EntryKind, &result.Amount, &result.Currency,
		&accountID, &result.DestinationAccountID, &result.CategoryID, &result.IncomeSourceID, &result.BusinessID, &result.AssetID, &result.LoanID,
		&result.Quantity, &result.UnitPrice, &result.Fees, &result.Note, &result.Source, &result.ImportID,
		&result.OriginEventID, &result.OriginEventType, &result.DeletedAt, &result.CreatedAt, &result.UpdatedAt,
	)
	if accountID != nil {
		result.AccountID = *accountID
	}
	return result, err
}

func nullableAccountID(accountID string) any {
	if accountID == "" {
		return nil
	}
	return accountID
}

func (s *TransactionStore) Update(ctx context.Context, id, userID string, tx Transaction) (Transaction, error) {
	return updateTransaction(ctx, s.db, id, userID, tx)
}

func (s *TransactionStore) UpdateWithTx(ctx context.Context, dbTx pgx.Tx, id, userID string, tx Transaction) (Transaction, error) {
	return updateTransaction(ctx, dbTx, id, userID, tx)
}

func updateTransaction(ctx context.Context, db transactionRowQuerier, id, userID string, tx Transaction) (Transaction, error) {
	note := ""
	if tx.Note != nil {
		note = *tx.Note
	}

	var result Transaction
	var accountID *string
	err := db.QueryRow(ctx, `
		update transactions
		set transaction_date = $1, entry_kind = $2, amount = $3, account_id = $4, destination_account_id = $5, category_id = $6,
		    income_source_id = $7, business_id = $8, note = $9, updated_at = now()
		where id = $10 and user_id = $11 and deleted_at is null
		returning id, user_id, transaction_date::text, entry_kind, amount::bigint, currency, account_id, destination_account_id, category_id,
		          income_source_id, business_id, asset_id, loan_id, quantity, unit_price::bigint, fees::bigint, note, source, import_id,
		          origin_event_id::text, origin_event_type, deleted_at::text, created_at::text, updated_at::text
		`, tx.TransactionDate, tx.EntryKind, tx.Amount, nullableAccountID(tx.AccountID), tx.DestinationAccountID, tx.CategoryID, tx.IncomeSourceID, tx.BusinessID, note, id, userID,
	).Scan(
		&result.ID, &result.UserID, &result.TransactionDate, &result.EntryKind, &result.Amount, &result.Currency,
		&accountID, &result.DestinationAccountID, &result.CategoryID, &result.IncomeSourceID, &result.BusinessID, &result.AssetID, &result.LoanID,
		&result.Quantity, &result.UnitPrice, &result.Fees, &result.Note, &result.Source, &result.ImportID,
		&result.OriginEventID, &result.OriginEventType, &result.DeletedAt, &result.CreatedAt, &result.UpdatedAt,
	)
	if accountID != nil {
		result.AccountID = *accountID
	}
	return result, normalizeWriteError(err)
}

// LinkedFeePredicate matches the live fee rows (alias `fee`) recorded with a
// movement: $1 user, $2 the shared origin event, $3 the movement itself. Fees
// saved before the origin type existed are recognised by their category.
const LinkedFeePredicate = `
	fee.user_id = $1
	and fee.origin_event_id = $2
	and fee.id <> $3
	and fee.deleted_at is null
	and (
		fee.origin_event_type = 'transaction_fee'
		or exists (
			select 1 from categories c
			where c.id = fee.category_id
			  and c.user_id = fee.user_id
			  and c.category_group = 'expense'
			  and lower(btrim(c.name)) = 'transaction fees'
		)
	)
`

// EntryReachesDestination reports whether an entry of this kind moves money into
// its destination account. The entry form used to send one with every kind, so
// expenses and income can carry an account they never touched.
func EntryReachesDestination(entryKind string) bool {
	switch entryKind {
	case "saving_transfer", "loan_receivable_advance", "loan_receivable_repayment", "debt_principal_payment":
		return true
	}
	return false
}

// EntryAccounts lists the accounts whose balance an entry and its fee affect.
func EntryAccounts(ctx context.Context, tx pgx.Tx, entry Transaction) ([]string, error) {
	return entryAccounts(ctx, tx, entry, "")
}

func entryAccounts(ctx context.Context, tx pgx.Tx, entry Transaction, lockFee string) ([]string, error) {
	accountIDs := []string{}
	if entry.AccountID != "" {
		accountIDs = append(accountIDs, entry.AccountID)
	}
	if entry.DestinationAccountID != nil && EntryReachesDestination(entry.EntryKind) {
		accountIDs = append(accountIDs, *entry.DestinationAccountID)
	}
	if entry.OriginEventID == nil || entry.OriginEventType == nil || *entry.OriginEventType != "transaction_with_fee" {
		return accountIDs, nil
	}
	// A fee can have been moved to another account by itself. One with no account
	// is read too: it may be about to be given one, and is then waited for.
	rows, err := tx.Query(ctx, `
		select coalesce(fee.account_id::text, '') from transactions fee
		where `+LinkedFeePredicate+lockFee, entry.UserID, *entry.OriginEventID, entry.ID)
	if err != nil {
		return nil, err
	}
	fees, err := pgx.CollectRows(rows, pgx.RowTo[string])
	for _, id := range fees {
		if id != "" {
			accountIDs = append(accountIDs, id)
		}
	}
	return accountIDs, err
}

// CheckEntryNotMoved is called once an entry's accounts are locked, to make sure
// they are still the ones it and its fee are in. Another edit may have moved
// either meanwhile, to an account that nobody has checked.
func CheckEntryNotMoved(ctx context.Context, tx pgx.Tx, entry Transaction, locked []string) error {
	var accountID, destinationID string
	err := tx.QueryRow(ctx, `
		select coalesce(account_id::text, ''), coalesce(destination_account_id::text, '')
		from transactions
		where id = $1 and user_id = $2 and deleted_at is null
		for update
	`, entry.ID, entry.UserID).Scan(&accountID, &destinationID)
	if err != nil {
		return normalizeWriteError(err)
	}
	expected := ""
	if entry.DestinationAccountID != nil {
		expected = *entry.DestinationAccountID
	}
	if accountID != entry.AccountID || destinationID != expected {
		return ErrEntryMoved
	}
	current, err := entryAccounts(ctx, tx, entry, " for update of fee")
	if err != nil {
		return err
	}
	for _, id := range current {
		if !slices.Contains(locked, id) {
			return ErrEntryMoved
		}
	}
	return nil
}

/*
DeleteEntry removes an entry together with everything recorded because of it.

The fee goes with it, since a charge for a payment that never happened would
keep reducing the balance. So does the saved idempotency response: an SMS row's
key comes from its transaction reference, so if the key outlived the entry,
pasting that SMS again would answer "saved" while recording nothing.

The caller must already have established that the entry is an ordinary one, not
part of a loan or investment ledger.
*/
func (s *TransactionStore) DeleteEntry(ctx context.Context, entry Transaction) error {
	dbTx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer dbTx.Rollback(ctx)

	accountIDs, err := EntryAccounts(ctx, dbTx, entry)
	if err != nil {
		return err
	}
	// Locked in id order, so two deletes on the same loan cannot each see the
	// other's money still there, nor wait on each other forever.
	rows, err := dbTx.Query(ctx, `
		select archived_at is not null
		from accounts
		where user_id = $1 and id = any($2::uuid[])
		order by id
		for update
	`, entry.UserID, accountIDs)
	if err != nil {
		return err
	}
	closed, err := pgx.CollectRows(rows, pgx.RowTo[bool])
	if err != nil {
		return err
	}
	// An account is closed at zero. Taking an entry out from under it would give
	// it a balance again, on an account no screen shows.
	if slices.Contains(closed, true) {
		return ErrEntryAccountClosed
	}
	if err := CheckEntryNotMoved(ctx, dbTx, entry, accountIDs); err != nil {
		return err
	}

	tag, err := dbTx.Exec(ctx, `
		update transactions
		set deleted_at = now(), updated_at = now()
		where id = $1 and user_id = $2 and deleted_at is null
	`, entry.ID, entry.UserID)
	if err := normalizeExecResult(tag, err); err != nil {
		return err
	}

	if entry.OriginEventID != nil && entry.OriginEventType != nil && *entry.OriginEventType == "transaction_with_fee" {
		if _, err := dbTx.Exec(ctx, `
			update transactions fee
			set deleted_at = now(), updated_at = now()
			where `+LinkedFeePredicate, entry.UserID, *entry.OriginEventID, entry.ID); err != nil {
			return err
		}
	}

	if entry.EntryKind == "loan_receivable_advance" && entry.DestinationAccountID != nil {
		var owedMinor int64
		if err := dbTx.QueryRow(ctx, `
			select coalesce(a.opening_balance, 0)::bigint + coalesce(sum(`+accountMovementSQL+`), 0)::bigint
			from accounts a
			left join transactions t
				on t.user_id = a.user_id
				and t.deleted_at is null
				and t.currency = a.currency
				and (t.account_id = a.id or t.destination_account_id = a.id)
			where a.id = $1 and a.user_id = $2
			group by a.id, a.opening_balance
		`, *entry.DestinationAccountID, entry.UserID).Scan(&owedMinor); err != nil {
			return err
		}
		if owedMinor < 0 {
			return ErrLoanPartlyRepaid
		}
	}

	if _, err := dbTx.Exec(ctx, `
		delete from idempotency_keys
		where user_id = $1 and response_json->>'id' = $2
	`, entry.UserID, entry.ID); err != nil {
		return err
	}
	return dbTx.Commit(ctx)
}

// DashboardSummary returns totals for the current period
func (s *TransactionStore) DashboardSummary(ctx context.Context, userID string, currency string) (map[string]interface{}, error) {
	var income, expense, saving, investment int64
	now := time.Now()
	monthStart := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, now.Location())

	err := s.db.QueryRow(ctx, `
		select
			coalesce(sum(case when entry_kind = 'income_earned' then amount else 0 end), 0)::bigint as income,
			coalesce(sum(case when entry_kind in ('expense_living', 'expense_interest', 'expense_fee') then amount else 0 end), 0)::bigint as expense,
			coalesce(sum(case when entry_kind = 'saving_transfer' then amount else 0 end), 0)::bigint as saving,
			coalesce(sum(case when entry_kind in ('investment_buy', 'investment_income') then amount else 0 end), 0)::bigint as investment
		from transactions
		where user_id = $1 and currency = $2 and deleted_at is null
		  and transaction_date >= $3
	`, userID, currency, monthStart.Format("2006-01-02"),
	).Scan(&income, &expense, &saving, &investment)

	if err != nil && err != sql.ErrNoRows {
		return nil, err
	}

	return map[string]interface{}{
		"income":      income,
		"expense":     expense,
		"saving":      saving,
		"investment":  investment,
		"netCashFlow": income - expense,
	}, nil
}
