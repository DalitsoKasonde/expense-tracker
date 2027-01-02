package store

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// ProjectEntry is something spent, as a project's own page lists it.
type ProjectEntry struct {
	ID           string  `json:"id"`
	Date         string  `json:"date"`
	AmountMinor  int64   `json:"amountMinor"`
	Currency     string  `json:"currency"`
	Note         string  `json:"note"`
	CategoryName *string `json:"categoryName"`
	// The charge on another entry that was spending. It goes wherever that does.
	IsFee bool `json:"isFee"`
}

// What a fee paid for, when that was spending too. The fee on a transfer stands
// by itself: moving money is not spending it, so there is nothing to follow.
const feeOfSpendingSQL = `(t.origin_event_type = 'transaction_fee' and exists (
	select 1 from transactions paid
	where paid.user_id = t.user_id and paid.origin_event_id = t.origin_event_id and paid.id <> t.id
	  and paid.origin_event_type = 'transaction_with_fee' and paid.entry_kind = 'expense_living' and paid.deleted_at is null
))`

const projectEntrySelect = `
	select t.id::text, t.transaction_date::text, t.amount::bigint, t.currency, t.note, c.name, ` + feeOfSpendingSQL + `
	from transactions t
	left join categories c on c.id = t.category_id and c.user_id = t.user_id
	where t.user_id = $1 and t.deleted_at is null and t.entry_kind = 'expense_living'
`

// A fee is saved in the same instant as its payment, and is listed under it.
const projectEntryOrder = ` order by t.transaction_date desc, t.created_at desc, 7, t.id`

// IsMissingProject reports that an entry names a project that is not there.
func IsMissingProject(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.ConstraintName == "transactions_project_fkey"
}

func (input *ProjectInput) checkBudget() error {
	if input.BudgetMinor == nil {
		return nil
	}
	if *input.BudgetMinor < 0 || *input.BudgetMinor > maxBillMinor {
		return invalid("the budget must be zero or more, and not that large")
	}
	if *input.BudgetMinor > 0 && input.BudgetCurrency == nil {
		return invalid("budgetCurrency is required with a budget")
	}
	return nil
}

// ProjectSpending is what was spent on a project, newest first.
func (s *PlanningStore) ProjectSpending(ctx context.Context, userID, id string, page Page) ([]ProjectEntry, bool, error) {
	if _, err := s.Project(ctx, userID, id); err != nil {
		return nil, false, err
	}
	entries, err := collect[ProjectEntry](ctx, s.db, projectEntrySelect+` and t.project_id = $2`+projectEntryOrder+` limit $3 offset $4`,
		userID, id, page.Limit+1, page.Offset)
	entries, more := cutPage(entries, page.Limit)
	return entries, more, err
}

// SpendingWithoutProject is what could still be put in one. Every word of the
// search has to appear somewhere, as it does in Activity.
func (s *PlanningStore) SpendingWithoutProject(ctx context.Context, userID, search string, page Page) ([]ProjectEntry, bool, error) {
	args := []any{userID, page.Limit + 1, page.Offset}
	words := ""
	for _, word := range strings.Fields(search) {
		args = append(args, word)
		words += fmt.Sprintf(` and strpos(lower(concat_ws(' ', t.note, c.name)), lower($%d)) > 0`, len(args))
	}
	entries, err := collect[ProjectEntry](ctx, s.db, projectEntrySelect+` and t.project_id is null and not `+feeOfSpendingSQL+words+projectEntryOrder+` limit $2 offset $3`, args...)
	entries, more := cutPage(entries, page.Limit)
	return entries, more, err
}

func cutPage[T any](items []T, limit int) ([]T, bool) {
	if len(items) > limit {
		return items[:limit], true
	}
	return items, false
}

// AddProjectSpending puts entries already recorded in a project, each with its
// fee. All of them are added or none, and sending it again changes nothing.
func (s *PlanningStore) AddProjectSpending(ctx context.Context, userID, id string, entryIDs []string) (Project, error) {
	slices.Sort(entryIDs)
	entryIDs = slices.Compact(entryIDs)
	if len(entryIDs) == 0 || len(entryIDs) > 500 {
		return Project{}, invalid("choose at least one entry")
	}
	if slices.ContainsFunc(entryIDs, func(entry string) bool { return !IsID(entry) }) {
		return Project{}, errSpendingChanged
	}
	if _, err := s.Project(ctx, userID, id); err != nil {
		return Project{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Project{}, err
	}
	defer tx.Rollback(ctx)
	// One already in another project stays there: this list only offers those in
	// none, so it was put there since.
	tag, err := tx.Exec(ctx, `
		update transactions t set project_id = $2, updated_at = now()
		where t.user_id = $1 and t.id = any($3::uuid[]) and t.deleted_at is null and t.entry_kind = 'expense_living'
		  and (t.project_id is null or t.project_id = $2) and not `+feeOfSpendingSQL+`
	`, userID, id, entryIDs)
	if err != nil {
		return Project{}, planningError(err)
	}
	if tag.RowsAffected() != int64(len(entryIDs)) {
		return Project{}, errSpendingChanged
	}
	for _, entry := range entryIDs {
		if err := MatchFeeProject(ctx, tx, userID, entry); err != nil {
			return Project{}, planningError(err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Project{}, err
	}
	return s.Project(ctx, userID, id)
}

var errSpendingChanged = invalid("one of these entries has changed since; close this and choose again")

// RemoveProjectSpending takes an entry and its fee out of a project. The entry
// itself stays where it was recorded.
func (s *PlanningStore) RemoveProjectSpending(ctx context.Context, userID, id, entryID string) error {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx, `
		update transactions t set project_id = null, updated_at = now()
		where t.user_id = $1 and t.project_id = $2 and t.id = $3 and t.deleted_at is null and not `+feeOfSpendingSQL+`
	`, userID, id, entryID)
	if err != nil {
		return planningError(err)
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	if err := MatchFeeProject(ctx, tx, userID, entryID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// MatchFeeProject puts the fee on a payment in the payment's own project. It
// does nothing for an entry without one.
func MatchFeeProject(ctx context.Context, tx pgx.Tx, userID, entryID string) error {
	var origin *string
	err := tx.QueryRow(ctx, `
		select origin_event_id::text from transactions
		where user_id = $1 and id = $2 and origin_event_type = 'transaction_with_fee' and entry_kind = 'expense_living'
	`, userID, entryID).Scan(&origin)
	if errors.Is(err, pgx.ErrNoRows) || err == nil && origin == nil {
		return nil
	}
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `
		update transactions fee
		set project_id = (select paid.project_id from transactions paid where paid.id = $3 and paid.user_id = $1), updated_at = now()
		where `+LinkedFeePredicate, userID, origin, entryID)
	return err
}
