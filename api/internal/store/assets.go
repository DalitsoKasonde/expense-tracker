package store

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type Asset struct {
	ID               string  `json:"id"`
	UserID           string  `json:"userId"`
	InvestmentTypeID string  `json:"investmentTypeId"`
	AssetClass       string  `json:"assetClass"`
	Name             string  `json:"name"` // e.g., "LuSE Stock", "Treasury Bond", "Chitenge Group"
	Symbol           *string `json:"symbol"`
	Currency         string  `json:"currency"`
	CreatedAt        string  `json:"createdAt"`
}

type AssetStore struct {
	db *pgxpool.Pool
}

func NewAssetStore(db *pgxpool.Pool) *AssetStore {
	return &AssetStore{db: db}
}

func (s *AssetStore) ListByUser(ctx context.Context, userID string) ([]Asset, error) {
	rows, err := s.db.Query(ctx, `
		select id, user_id, investment_type_id, asset_class, name, symbol, currency, created_at::text
		from assets
		where user_id = $1
		order by name asc
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var assets []Asset
	for rows.Next() {
		var a Asset
		if err := rows.Scan(&a.ID, &a.UserID, &a.InvestmentTypeID, &a.AssetClass, &a.Name, &a.Symbol, &a.Currency, &a.CreatedAt); err != nil {
			return nil, err
		}
		assets = append(assets, a)
	}

	return assets, rows.Err()
}

func (s *AssetStore) ListByInvestmentType(ctx context.Context, userID, investmentTypeID string) ([]Asset, error) {
	rows, err := s.db.Query(ctx, `
		select id, user_id, investment_type_id, asset_class, name, symbol, currency, created_at::text
		from assets
		where user_id = $1 and investment_type_id = $2
		order by name asc
	`, userID, investmentTypeID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var assets []Asset
	for rows.Next() {
		var a Asset
		if err := rows.Scan(&a.ID, &a.UserID, &a.InvestmentTypeID, &a.AssetClass, &a.Name, &a.Symbol, &a.Currency, &a.CreatedAt); err != nil {
			return nil, err
		}
		assets = append(assets, a)
	}

	return assets, rows.Err()
}

func (s *AssetStore) Create(ctx context.Context, userID, investmentTypeID, assetClass, name, currency string, symbol *string) (Asset, error) {
	var asset Asset
	if assetClass == "" {
		assetClass = "other"
	}
	if currency == "" {
		currency = "ZMW"
	}
	err := s.db.QueryRow(ctx, `
		insert into assets (user_id, investment_type_id, asset_class, name, symbol, currency)
		values ($1, $2, $3, $4, $5, $6)
		returning id, user_id, investment_type_id, asset_class, name, symbol, currency, created_at::text
	`, userID, investmentTypeID, assetClass, name, symbol, currency).Scan(
		&asset.ID,
		&asset.UserID,
		&asset.InvestmentTypeID,
		&asset.AssetClass,
		&asset.Name,
		&asset.Symbol,
		&asset.Currency,
		&asset.CreatedAt,
	)
	return asset, normalizeWriteError(err)
}

// assetIdentityChangeAllowed decides whether an investment may change currency or
// class. Its purchases, schedule and valuations were all recorded in the ones it
// has now, and none of them would follow the change.
func assetIdentityChangeAllowed(current, next Asset, hasHistory bool) error {
	if !hasHistory || (current.Currency == next.Currency && current.AssetClass == next.AssetClass) {
		return nil
	}
	return ErrAssetIdentityLocked
}

// AssetCurrencyError says which currency an investment's money has to be in.
type AssetCurrencyError struct{ Currency string }

func (e AssetCurrencyError) Error() string {
	return "this investment is in " + e.Currency + ", so this must be too"
}

// lockAssetForEntry checks that the investment is this person's and in this
// currency, and keeps both true until the transaction ends. Everything recorded
// against an investment goes through it first: read without the lock, the
// currency could change before the entry is saved.
func lockAssetForEntry(ctx context.Context, tx pgx.Tx, userID, assetID, currency string) error {
	var assetCurrency string
	err := tx.QueryRow(ctx, `
		select currency from assets where id = $1 and user_id = $2 for share
	`, assetID, userID).Scan(&assetCurrency)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if assetCurrency != currency {
		return AssetCurrencyError{Currency: assetCurrency}
	}
	return nil
}

// checkReceivingAccount refuses an account the money would not count towards, or
// one where nobody would see it: closed, or money owed by someone else.
func checkReceivingAccount(ctx context.Context, tx pgx.Tx, userID, accountID, currency string) error {
	var usable bool
	err := tx.QueryRow(ctx, `
		select currency = $3 and account_class = 'asset' and account_type <> 'receivable' and archived_at is null
		from accounts
		where id = $1 and user_id = $2
		for share
	`, accountID, userID, currency).Scan(&usable)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return err
	}
	if !usable {
		return errors.New("choose one of your cash or bank accounts in " + currency)
	}
	return nil
}

// Update edits an investment. An empty class or currency keeps the current one;
// a nil symbol removes it, which is how the edit form clears a ticker.
func (s *AssetStore) Update(ctx context.Context, id, userID, assetClass, name, currency string, symbol *string) (Asset, error) {
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return Asset{}, err
	}
	defer tx.Rollback(ctx)

	// Anything recording money against the investment checks its currency under a
	// share of this row, so nothing can be added between looking and saving.
	var current Asset
	err = tx.QueryRow(ctx, `
		select asset_class, currency from assets where id = $1 and user_id = $2 for update
	`, id, userID).Scan(&current.AssetClass, &current.Currency)
	if errors.Is(err, pgx.ErrNoRows) {
		return Asset{}, ErrNotFound
	}
	if err != nil {
		return Asset{}, err
	}
	if assetClass == "" {
		assetClass = current.AssetClass
	}
	if currency == "" {
		currency = current.Currency
	}

	var hasHistory bool
	if err := tx.QueryRow(ctx, `
		select exists (select 1 from transactions where asset_id = $1 and deleted_at is null)
		    or exists (select 1 from asset_lots where asset_id = $1)
		    or exists (select 1 from asset_valuations where asset_id = $1)
		    or exists (select 1 from bond_positions where asset_id = $1)
		    or exists (select 1 from bond_cashflows where asset_id = $1)
	`, id).Scan(&hasHistory); err != nil {
		return Asset{}, err
	}
	if err := assetIdentityChangeAllowed(current, Asset{AssetClass: assetClass, Currency: currency}, hasHistory); err != nil {
		return Asset{}, err
	}

	var asset Asset
	if err := tx.QueryRow(ctx, `
		update assets
		set asset_class = $1, name = $2, symbol = $3, currency = $4
		where id = $5 and user_id = $6
		returning id, user_id, investment_type_id, asset_class, name, symbol, currency, created_at::text
	`, assetClass, name, symbol, currency, id, userID).Scan(
		&asset.ID,
		&asset.UserID,
		&asset.InvestmentTypeID,
		&asset.AssetClass,
		&asset.Name,
		&asset.Symbol,
		&asset.Currency,
		&asset.CreatedAt,
	); err != nil {
		return Asset{}, normalizeWriteError(err)
	}
	return asset, tx.Commit(ctx)
}

func (s *AssetStore) Delete(ctx context.Context, id, userID string) error {
	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)

	var lockedID string
	err = tx.QueryRow(ctx, `
		select id
		from assets
		where id = $1 and user_id = $2
		for update
	`, id, userID).Scan(&lockedID)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}

	var hasLaterActivity bool
	err = tx.QueryRow(ctx, `
		select exists (
			select 1
			from transactions
			where user_id = $1
			  and asset_id = $2
			  and deleted_at is null
			  and (
				entry_kind <> 'investment_buy'
				or origin_event_type is not null
			  )
		)
	`, userID, id).Scan(&hasLaterActivity)
	if err != nil {
		return err
	}
	if hasLaterActivity {
		return ErrAssetHasActivity
	}

	var paidFrom []string
	if err := tx.QueryRow(ctx, `
		select coalesce(array_agg(distinct account_id::text), '{}')
		from transactions
		where user_id = $1 and asset_id = $2 and deleted_at is null and account_id is not null
	`, userID, id).Scan(&paidFrom); err != nil {
		return err
	}
	if err := holdOpenAccounts(ctx, tx, userID, paidFrom); err != nil {
		return err
	}

	// Removing a mistaken investment must also reverse its purchases from cash
	// balances. Transactions remain soft-deleted for auditability; asset lots,
	// valuations, and projected bond records are removed by their FK cascades.
	if _, err = tx.Exec(ctx, `
		update transactions
		set deleted_at = now(), updated_at = now()
		where user_id = $1
		  and asset_id = $2
		  and deleted_at is null
		  and entry_kind = 'investment_buy'
	`, userID, id); err != nil {
		return err
	}

	tag, err := tx.Exec(ctx, `
		delete from assets
		where id = $1 and user_id = $2
	`, id, userID)
	if err := normalizeExecResult(tag, err); err != nil {
		return err
	}

	return tx.Commit(ctx)
}
