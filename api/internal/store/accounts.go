package store

import (
	"context"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Account struct {
	ID                    string  `json:"id"`
	UserID                string  `json:"userId"`
	Name                  string  `json:"name"`
	AccountType           string  `json:"accountType"`
	AccountClass          string  `json:"accountClass"`
	Currency              string  `json:"currency"`
	OpeningBalanceMinor   int64   `json:"openingBalanceMinor"`
	HasTransactions       bool    `json:"hasTransactions"`
	IsSavingsGroupAccount bool    `json:"isSavingsGroupAccount"`
	ArchivedAt            *string `json:"archivedAt"`
	CreatedAt             string  `json:"createdAt"`
}

// accountHasTransactionsSQL reports whether any live transaction touches the account row `a`.
const accountHasTransactionsSQL = `
	exists (
		select 1
		from transactions t
		where t.user_id = a.user_id
		  and t.deleted_at is null
		  and (t.account_id = a.id or t.destination_account_id = a.id)
	)
`

// accountMovementSQL is what live transaction `t` adds to, or takes from, the
// balance of account `a`.
const accountMovementSQL = `
	case
		when t.account_id = a.id then
			case
				when t.entry_kind in ('income_earned', 'income_borrowed', 'investment_income', 'investment_sell', 'bond_principal_redemption', 'savings_group_loan_repayment') then t.amount::bigint
				when t.entry_kind in ('expense_living', 'expense_interest', 'expense_fee', 'saving_transfer', 'loan_receivable_advance', 'loan_receivable_repayment', 'investment_buy', 'investment_loss', 'debt_principal_payment') then -t.amount::bigint
				else 0
			end
		when t.destination_account_id = a.id and t.entry_kind in ('saving_transfer', 'loan_receivable_advance', 'loan_receivable_repayment') then t.amount::bigint
		when t.destination_account_id = a.id and t.entry_kind = 'debt_principal_payment' then -t.amount::bigint
		else 0
	end
`

const accountIsSavingsGroupSQL = `
	exists (
		select 1
		from savings_groups sg
		where sg.account_id = a.id
	)
`

type AccountStore struct {
	db *pgxpool.Pool
}

func NewAccountStore(db *pgxpool.Pool) *AccountStore {
	return &AccountStore{db: db}
}

func (s *AccountStore) ListByUser(ctx context.Context, userID string) ([]Account, error) {
	rows, err := s.db.Query(ctx, `
		select a.id, a.user_id, a.name, a.account_type, a.account_class, a.currency, a.opening_balance::bigint,
			`+accountHasTransactionsSQL+`, `+accountIsSavingsGroupSQL+`, a.archived_at::text, a.created_at::text
		from accounts a
		where a.user_id = $1 and a.archived_at is null
		order by a.created_at desc
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	accounts := make([]Account, 0)
	for rows.Next() {
		var a Account
		if err := rows.Scan(&a.ID, &a.UserID, &a.Name, &a.AccountType, &a.AccountClass, &a.Currency, &a.OpeningBalanceMinor, &a.HasTransactions, &a.IsSavingsGroupAccount, &a.ArchivedAt, &a.CreatedAt); err != nil {
			return nil, err
		}
		accounts = append(accounts, a)
	}

	return accounts, rows.Err()
}

func (s *AccountStore) GetActiveByID(ctx context.Context, id, userID string) (Account, error) {
	var account Account
	err := s.db.QueryRow(ctx, `
		select a.id, a.user_id, a.name, a.account_type, a.account_class, a.currency, a.opening_balance::bigint,
			`+accountHasTransactionsSQL+`, `+accountIsSavingsGroupSQL+`, a.archived_at::text, a.created_at::text
		from accounts a
		where a.id = $1 and a.user_id = $2 and a.archived_at is null
	`, id, userID).Scan(
		&account.ID,
		&account.UserID,
		&account.Name,
		&account.AccountType,
		&account.AccountClass,
		&account.Currency,
		&account.OpeningBalanceMinor,
		&account.HasTransactions,
		&account.IsSavingsGroupAccount,
		&account.ArchivedAt,
		&account.CreatedAt,
	)
	return account, normalizeWriteError(err)
}

func (s *AccountStore) Create(ctx context.Context, userID, name, accountType, accountClass, currency string, openingBalanceMinor int64) (Account, error) {
	var account Account
	if accountType == "" {
		accountType = "cash"
	}
	if accountClass == "" {
		accountClass = "asset"
	}
	if currency == "" {
		currency = "ZMW"
	}
	err := s.db.QueryRow(ctx, `
		insert into accounts (user_id, name, account_type, account_class, currency, opening_balance)
		values ($1, $2, $3, $4, $5, $6)
		returning id, user_id, name, account_type, account_class, currency, opening_balance::bigint, archived_at::text, created_at::text
	`, userID, name, accountType, accountClass, currency, openingBalanceMinor).Scan(
		&account.ID,
		&account.UserID,
		&account.Name,
		&account.AccountType,
		&account.AccountClass,
		&account.Currency,
		&account.OpeningBalanceMinor,
		&account.ArchivedAt,
		&account.CreatedAt,
	)
	return account, normalizeWriteError(err)
}

// Update edits an account. openingBalanceMinor is optional: when supplied the opening
// balance is rewritten, which is only allowed while the account has no transactions —
// once money has moved through it, the balance must change via transactions instead.
/*
accountCurrencyChangeAllowed reports whether an account may switch currency.

Every balance query joins a transaction to its account on currency as well as
id — see the balance expressions in this file, unified_dashboard, savings_pockets
and savings_groups. Changing the currency after money has moved therefore
detaches the whole history from the balance: the account silently falls back to
its opening balance while those transactions carry on showing in Activity and
reports, so the books stop reconciling with nothing reporting an error.

Refusing is the only safe answer until there is a migration that rewrites the
transactions too. An unused account can still be corrected freely.
*/
func accountCurrencyChangeAllowed(current, requested string, hasTransactions bool) error {
	if requested == "" || strings.EqualFold(current, requested) {
		return nil
	}
	if hasTransactions {
		return ErrAccountCurrencyLocked
	}
	return nil
}

func (s *AccountStore) Update(ctx context.Context, id, userID, name, accountType, accountClass, currency string, openingBalanceMinor *int64) (Account, error) {
	var account Account
	if accountType == "" {
		accountType = "cash"
	}
	if accountClass == "" {
		accountClass = "asset"
	}
	if currency == "" {
		currency = "ZMW"
	}
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return account, err
	}
	defer tx.Rollback(ctx)
	if err := lockAccount(ctx, tx, id, userID); err != nil {
		return account, err
	}

	if accountType != "savings" || accountClass != "asset" {
		var isSavingsPocket bool
		if err := tx.QueryRow(ctx, `
			select exists(
				select 1 from savings_pockets
				where account_id = $1 and user_id = $2
			)
		`, id, userID).Scan(&isSavingsPocket); err != nil {
			return account, err
		}
		if isSavingsPocket {
			return account, ErrInvalidSavingsPocketAccount
		}
	}

	// Both remaining guards need the same two facts, so they are read once and
	// applied together rather than only when a balance edit was requested.
	var (
		currentCurrency string
		hasTransactions bool
	)
	if err := tx.QueryRow(ctx, `
		select a.currency, `+accountHasTransactionsSQL+`
		from accounts a
		where a.id = $1 and a.user_id = $2 and a.archived_at is null
	`, id, userID).Scan(&currentCurrency, &hasTransactions); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return account, ErrNotFound
		}
		return account, err
	}

	if err := accountCurrencyChangeAllowed(currentCurrency, currency, hasTransactions); err != nil {
		return account, err
	}

	if openingBalanceMinor != nil && hasTransactions {
		return account, ErrAccountHasTransactions
	}

	err = tx.QueryRow(ctx, `
		update accounts a
		set name = $1,
			account_type = $2,
			account_class = $3,
			currency = $4,
			opening_balance = coalesce($7::bigint, a.opening_balance)
		where a.id = $5 and a.user_id = $6 and a.archived_at is null
		returning a.id, a.user_id, a.name, a.account_type, a.account_class, a.currency, a.opening_balance::bigint,
			`+accountHasTransactionsSQL+`, `+accountIsSavingsGroupSQL+`, a.archived_at::text, a.created_at::text
	`, name, accountType, accountClass, currency, id, userID, openingBalanceMinor).Scan(
		&account.ID,
		&account.UserID,
		&account.Name,
		&account.AccountType,
		&account.AccountClass,
		&account.Currency,
		&account.OpeningBalanceMinor,
		&account.HasTransactions,
		&account.IsSavingsGroupAccount,
		&account.ArchivedAt,
		&account.CreatedAt,
	)
	if err != nil {
		return account, normalizeWriteError(err)
	}
	return account, tx.Commit(ctx)
}

// lockAccount waits for anything being recorded in the account to finish. It is
// its own statement so the checks that follow see what was recorded: a query that
// waits for a row still reads other tables as they were before the wait.
func lockAccount(ctx context.Context, tx pgx.Tx, id, userID string) error {
	var found bool
	err := tx.QueryRow(ctx, `
		select true from accounts where id = $1 and user_id = $2 and archived_at is null for update
	`, id, userID).Scan(&found)
	return normalizeWriteError(err)
}

func (s *AccountStore) Delete(ctx context.Context, id, userID string) error {
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	if err := lockAccount(ctx, tx, id, userID); err != nil {
		return err
	}

	var transactionCount int
	var balanceMinor int64
	if err := tx.QueryRow(ctx, `
		select
			count(t.id)::int,
			(
					coalesce(a.opening_balance, 0)::bigint
				+ coalesce(sum(
					`+accountMovementSQL+`
				), 0)
			) as balance_minor
		from accounts a
		left join transactions t
			on t.user_id = a.user_id
			and t.deleted_at is null
			and t.currency = a.currency
			and (t.account_id = a.id or t.destination_account_id = a.id)
		where a.id = $1
		  and a.user_id = $2
		  and a.archived_at is null
		group by a.id, a.opening_balance
	`, id, userID).Scan(&transactionCount, &balanceMinor); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		return err
	}

	if balanceMinor != 0 {
		return ErrAccountHasBalance
	}

	if transactionCount > 0 {
		tag, err := tx.Exec(ctx, `
			update accounts
			set archived_at = now()
			where id = $1 and user_id = $2 and archived_at is null
		`, id, userID)
		if err := normalizeExecResult(tag, err); err != nil {
			return err
		}
		return tx.Commit(ctx)
	}

	tag, err := tx.Exec(ctx, `
		delete from accounts
		where id = $1 and user_id = $2
	`, id, userID)
	if err := normalizeExecResult(tag, err); err != nil {
		return err
	}
	return tx.Commit(ctx)
}
