package store

import (
	"context"
	"fmt"
	"strings"
)

// InflowEntryKinds are the kinds Activity shows as money in. The web app decides
// the sign of each row from its own list, isPositiveEntry; a test there fails if
// the two differ, because "Inflow" would then list rows shown as money out.
var InflowEntryKinds = []string{
	"income_earned",
	"income_borrowed",
	"investment_income",
	"bond_principal_redemption",
	"loan_receivable_repayment",
}

// ActivityFilter narrows the activity feed. Empty fields do not filter.
type ActivityFilter struct {
	Query      string
	Direction  string // "inflow", "outflow" or empty
	From, To   string // YYYY-MM-DD, both included
	AccountID  string
	CategoryID string
}

// where returns the feed's conditions and their arguments. Listing and counting
// share it so the count can never describe a different set of entries.
func (f ActivityFilter) where(userID string) (string, []any) {
	args := []any{userID}
	// Borrowing is stored as a cash receipt plus a matching liability increase.
	// The latter is an internal accounting counterpart, not a second user
	// activity. Keep it in the ledger for balances, but omit it from the
	// user-facing activity feed before limit/offset are applied.
	conditions := []string{`t.user_id = $1 and t.deleted_at is null
		and not exists (
			select 1
			from loans l
			where l.id = t.loan_id
			  and l.user_id = t.user_id
			  and t.origin_event_type = 'borrowed_money'
			  and t.entry_kind = 'income_borrowed'
			  and t.account_id = l.liability_account_id
		)`}
	add := func(condition string, value any) {
		args = append(args, value)
		conditions = append(conditions, fmt.Sprintf(condition, len(args)))
	}
	// Every word has to appear somewhere, so "living expense" finds the kind
	// stored as expense_living. strpos rather than like: a % or _ in a note is
	// just a character to the person searching for it.
	for _, word := range strings.Fields(f.Query) {
		add("strpos(lower(concat_ws(' ', t.note, t.entry_kind, c.name)), lower($%d)) > 0", word)
	}
	switch f.Direction {
	case "inflow":
		add("t.entry_kind = any($%d)", InflowEntryKinds)
	case "outflow":
		add("t.entry_kind <> all($%d)", InflowEntryKinds)
	}
	if f.From != "" {
		add("t.transaction_date >= $%d::text::date", f.From)
	}
	if f.To != "" {
		add("t.transaction_date <= $%d::text::date", f.To)
	}
	if f.AccountID != "" {
		add("t.account_id::text = $%d", f.AccountID)
	}
	if f.CategoryID != "" {
		add("t.category_id::text = $%d", f.CategoryID)
	}
	return strings.Join(conditions, "\n\t\tand "), args
}

const activityFrom = `
	from transactions t
	left join categories c on c.id = t.category_id and c.user_id = t.user_id
	where `

// SearchActivity returns the newest matching entries and how many match in all.
func (s *TransactionStore) SearchActivity(ctx context.Context, userID string, filter ActivityFilter, limit int) ([]Transaction, int, error) {
	where, args := filter.where(userID)
	var total int
	if err := s.db.QueryRow(ctx, "select count(*)"+activityFrom+where, args...).Scan(&total); err != nil {
		return nil, 0, err
	}
	items, err := s.listActivity(ctx, userID, filter, limit, 0)
	return items, total, err
}

func (s *TransactionStore) listActivity(ctx context.Context, userID string, filter ActivityFilter, limit, offset int) ([]Transaction, error) {
	where, args := filter.where(userID)
	args = append(args, limit, offset)
	// The id settles entries saved in the same instant, such as an import, so
	// showing more never drops or repeats one.
	rows, err := s.db.Query(ctx, `
		select t.id, t.user_id, t.transaction_date::text, t.entry_kind, t.amount::bigint, t.currency, t.account_id, t.destination_account_id, t.category_id,
		       income_source_id, business_id, asset_id, loan_id, quantity, unit_price::bigint, fees::bigint, note, source, import_id,
		       origin_event_id::text, origin_event_type, deleted_at::text, t.created_at::text, t.updated_at::text, c.name, t.project_id::text
	`+activityFrom+where+fmt.Sprintf(`
		order by t.transaction_date desc, t.created_at desc, t.id
		limit $%d offset $%d
	`, len(args)-1, len(args)), args...)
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
			&t.OriginEventID, &t.OriginEventType, &t.DeletedAt, &t.CreatedAt, &t.UpdatedAt, &t.CategoryName, &t.ProjectID,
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
