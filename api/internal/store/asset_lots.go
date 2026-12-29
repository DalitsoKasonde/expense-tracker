package store

import (
	"context"
	"errors"
	"math"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

type AssetLot struct {
	ID                string  `json:"id"`
	UserID            string  `json:"userId"`
	AssetID           string  `json:"assetId"`
	TransactionID     *string `json:"transactionId"`
	Quantity          float64 `json:"quantity"`
	RemainingQuantity float64 `json:"remainingQuantity"`
	UnitPrice         int64   `json:"unitPrice"`
	Fees              int64   `json:"fees"`
	TotalCost         int64   `json:"totalCost"`
	AcquisitionDate   string  `json:"acquisitionDate"`
	CreatedAt         string  `json:"createdAt"`
}

type AssetHolding struct {
	AssetID           string     `json:"assetId"`
	Quantity          float64    `json:"quantity"`
	TotalCost         int64      `json:"totalCost"`
	AverageCostBasis  int64      `json:"avgCostBasis"`
	UnrealizedPnL     int64      `json:"unrealizedPnl"`
	CurrentValueMinor int64      `json:"currentValueMinor"`
	Lots              []AssetLot `json:"lots"`
}

type EquitySellInput struct {
	AssetID        string  `json:"assetId"`
	CashAccountID  string  `json:"cashAccountId"`
	Quantity       float64 `json:"quantity"`
	UnitPriceMinor int64   `json:"unitPriceMinor"`
	FeesMinor      int64   `json:"feesMinor"`
	Currency       string  `json:"currency"`
	ExecutionDate  string  `json:"executionDate"`
	Note           string  `json:"note"`
}

type DividendInput struct {
	AssetID             string `json:"assetId"`
	CashAccountID       string `json:"cashAccountId"`
	AmountMinor         int64  `json:"amountMinor"`
	ReinvestmentPrice   int64  `json:"reinvestmentPriceMinor"`
	Currency            string `json:"currency"`
	ExecutionDate       string `json:"executionDate"`
	Note                string `json:"note"`
	DividendDisposition string `json:"dividendDisposition"`
	HistoricalBackfill  bool   `json:"historicalBackfill"`
}

type EquityActionResult struct {
	OriginEventID string        `json:"originEventId"`
	RealizedGain  int64         `json:"realizedGain"`
	Quantity      float64       `json:"quantity"`
	Transactions  []Transaction `json:"transactions"`
	Holding       AssetHolding  `json:"holding"`
}

type AssetLotStore struct {
	db *pgxpool.Pool
}

func NewAssetLotStore(db *pgxpool.Pool) *AssetLotStore {
	return &AssetLotStore{db: db}
}

func (s *AssetLotStore) Create(ctx context.Context, lot AssetLot) (AssetLot, error) {
	return createAssetLot(ctx, s.db, lot)
}

func (s *AssetLotStore) CreateWithTx(ctx context.Context, dbTx pgx.Tx, lot AssetLot) (AssetLot, error) {
	return createAssetLot(ctx, dbTx, lot)
}

type assetLotRowQuerier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func createAssetLot(ctx context.Context, db assetLotRowQuerier, lot AssetLot) (AssetLot, error) {
	if lot.RemainingQuantity == 0 {
		lot.RemainingQuantity = lot.Quantity
	}
	if lot.TotalCost == 0 {
		lot.TotalCost = int64(math.Round(lot.Quantity*float64(lot.UnitPrice))) + lot.Fees
	}

	var result AssetLot
	err := db.QueryRow(ctx, `
		insert into asset_lots (
			user_id, asset_id, transaction_id, quantity, remaining_quantity, unit_cost, unit_price,
			fees, total_cost, acquired_at, acquisition_date
		)
		values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $10)
		returning id, user_id, asset_id, transaction_id, quantity, remaining_quantity,
		          unit_price, fees, total_cost, acquisition_date::text, created_at::text
	`, lot.UserID, lot.AssetID, lot.TransactionID, lot.Quantity, lot.RemainingQuantity,
		lot.UnitPrice, lot.UnitPrice, lot.Fees, lot.TotalCost, lot.AcquisitionDate,
	).Scan(
		&result.ID,
		&result.UserID,
		&result.AssetID,
		&result.TransactionID,
		&result.Quantity,
		&result.RemainingQuantity,
		&result.UnitPrice,
		&result.Fees,
		&result.TotalCost,
		&result.AcquisitionDate,
		&result.CreatedAt,
	)
	return result, err
}

func (s *AssetLotStore) ListByAsset(ctx context.Context, userID, assetID string) ([]AssetLot, error) {
	rows, err := s.db.Query(ctx, `
		select id, user_id, asset_id, transaction_id, quantity, remaining_quantity,
		       unit_price, fees, total_cost, acquisition_date::text, created_at::text
		from asset_lots
		where user_id = $1 and asset_id = $2
		order by acquisition_date asc, created_at asc, id asc
	`, userID, assetID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var lots []AssetLot
	for rows.Next() {
		var lot AssetLot
		if err := rows.Scan(
			&lot.ID,
			&lot.UserID,
			&lot.AssetID,
			&lot.TransactionID,
			&lot.Quantity,
			&lot.RemainingQuantity,
			&lot.UnitPrice,
			&lot.Fees,
			&lot.TotalCost,
			&lot.AcquisitionDate,
			&lot.CreatedAt,
		); err != nil {
			return nil, err
		}
		lots = append(lots, lot)
	}

	return lots, rows.Err()
}

func (s *AssetLotStore) GetHolding(ctx context.Context, userID, assetID string) (map[string]interface{}, error) {
	holding, err := s.GetAssetHolding(ctx, userID, assetID)
	if err != nil {
		return nil, err
	}
	return holdingSummary(holding), nil
}

func holdingSummary(holding AssetHolding) map[string]interface{} {
	return map[string]interface{}{
		"quantity":      holding.Quantity,
		"totalCost":     holding.TotalCost,
		"avgCostBasis":  holding.AverageCostBasis,
		"unrealizedPnl": holding.UnrealizedPnL,
		"currentValue":  holding.CurrentValueMinor,
	}
}

func (s *AssetLotStore) GetAssetHolding(ctx context.Context, userID, assetID string) (AssetHolding, error) {
	return s.assetHolding(ctx, userID, assetID, func(currency string) (map[string]HoldingHistory, error) {
		return LoadHoldingHistories(ctx, s.db, userID, currency, assetID)
	})
}

func (s *AssetLotStore) assetHolding(ctx context.Context, userID, assetID string, load func(currency string) (map[string]HoldingHistory, error)) (AssetHolding, error) {
	var holding AssetHolding
	holding.AssetID = assetID

	err := s.db.QueryRow(ctx, `
		select
			coalesce(sum(remaining_quantity), 0)::float8,
			coalesce(sum(round(total_cost::numeric * remaining_quantity / nullif(quantity, 0))), 0)::bigint
		from asset_lots
		where user_id = $1 and asset_id = $2
	`, userID, assetID).Scan(&holding.Quantity, &holding.TotalCost)
	if err != nil {
		return holding, err
	}

	if holding.Quantity > 0 {
		holding.AverageCostBasis = int64(math.Round(float64(holding.TotalCost) / holding.Quantity))
	}

	var currency string
	if err := s.db.QueryRow(ctx, `select id::text, currency from assets where id = $1 and user_id = $2`, assetID, userID).Scan(&assetID, &currency); err != nil {
		return holding, normalizeWriteError(err)
	}
	histories, err := load(currency)
	if err != nil {
		return holding, err
	}
	// Everything recorded, even for a day still to come, because the quantity and
	// cost beside it are of everything recorded too.
	holding.CurrentValueMinor = histories[assetID].ValueOn("9999-12-31")

	// A bond has no lots, so its cost comes from the same history as its value.
	// Once repaid it has neither: the principal came back, it was not lost.
	if histories[assetID].redeemedOn == "" {
		holding.UnrealizedPnL = holding.CurrentValueMinor - histories[assetID].CostOn("9999-12-31")
	}
	lots, err := s.ListByAsset(ctx, userID, assetID)
	if err != nil {
		return holding, err
	}
	holding.Lots = lots
	return holding, nil
}

func (s *AssetLotStore) ListAllHoldings(ctx context.Context, userID string) ([]map[string]interface{}, error) {
	rows, err := s.db.Query(ctx, `
		select distinct asset_id
		from asset_lots
		where user_id = $1
		group by asset_id
	`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	// Read once for each currency, not once for each investment.
	loaded := map[string]map[string]HoldingHistory{}
	load := func(currency string) (map[string]HoldingHistory, error) {
		if histories, ok := loaded[currency]; ok {
			return histories, nil
		}
		histories, err := LoadHoldingHistories(ctx, s.db, userID, currency, "")
		if err == nil {
			loaded[currency] = histories
		}
		return histories, err
	}
	holdings := make([]map[string]interface{}, 0)
	for rows.Next() {
		var assetID string
		if err := rows.Scan(&assetID); err != nil {
			return nil, err
		}

		detail, err := s.assetHolding(ctx, userID, assetID, load)
		if err != nil {
			continue
		}

		holding := holdingSummary(detail)
		holding["assetId"] = assetID
		holdings = append(holdings, holding)
	}

	return holdings, rows.Err()
}

func (s *AssetLotStore) SellFIFO(ctx context.Context, userID string, input EquitySellInput) (EquityActionResult, error) {
	if input.Quantity <= 0 || input.UnitPriceMinor <= 0 {
		return EquityActionResult{}, errors.New("quantity and unit price are required")
	}
	if input.Currency == "" {
		input.Currency = "ZMW"
	}

	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return EquityActionResult{}, err
	}
	defer tx.Rollback(ctx)
	if err := lockAssetForEntry(ctx, tx, userID, input.AssetID, input.Currency); err != nil {
		return EquityActionResult{}, err
	}
	if input.CashAccountID != "" {
		if err := checkReceivingAccount(ctx, tx, userID, input.CashAccountID, input.Currency); err != nil {
			return EquityActionResult{}, err
		}
	}

	rows, err := tx.Query(ctx, `
		select id, quantity::float8, remaining_quantity::float8, total_cost::bigint
		from asset_lots
		where user_id = $1 and asset_id = $2 and remaining_quantity > 0
		order by acquisition_date asc, created_at asc, id asc
		for update
	`, userID, input.AssetID)
	if err != nil {
		return EquityActionResult{}, err
	}

	type lotRow struct {
		id        string
		quantity  float64
		remaining float64
		totalCost int64
	}
	lots := make([]lotRow, 0)
	for rows.Next() {
		var lot lotRow
		if err := rows.Scan(&lot.id, &lot.quantity, &lot.remaining, &lot.totalCost); err != nil {
			rows.Close()
			return EquityActionResult{}, err
		}
		lots = append(lots, lot)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return EquityActionResult{}, err
	}

	remainingToSell := input.Quantity
	consumedCost := int64(0)
	for _, lot := range lots {
		if remainingToSell <= 0 {
			break
		}
		consume := math.Min(remainingToSell, lot.remaining)
		cost := int64(math.Round(float64(lot.totalCost) * consume / lot.quantity))
		newRemaining := lot.remaining - consume
		if _, err := tx.Exec(ctx, `
			update asset_lots
			set remaining_quantity = $1, updated_at = now()
			where id = $2
		`, newRemaining, lot.id); err != nil {
			return EquityActionResult{}, err
		}
		consumedCost += cost
		remainingToSell -= consume
	}
	if remainingToSell > 0.000001 {
		return EquityActionResult{}, errors.New("not enough shares to sell")
	}

	var originEventID string
	if err := tx.QueryRow(ctx, `select gen_random_uuid()::text`).Scan(&originEventID); err != nil {
		return EquityActionResult{}, err
	}
	originType := "equity_sell"
	grossProceeds := int64(math.Round(input.Quantity * float64(input.UnitPriceMinor)))
	netProceeds := grossProceeds - input.FeesMinor
	if netProceeds < 0 {
		return EquityActionResult{}, errors.New("fees exceed proceeds")
	}
	note := input.Note
	if note == "" {
		note = "Stock sale"
	}

	saleTx, err := insertLoanTransaction(ctx, tx, Transaction{
		UserID:          userID,
		TransactionDate: input.ExecutionDate,
		EntryKind:       "investment_sell",
		Amount:          netProceeds,
		Currency:        input.Currency,
		AccountID:       input.CashAccountID,
		AssetID:         &input.AssetID,
		Quantity:        &input.Quantity,
		UnitPrice:       &input.UnitPriceMinor,
		Fees:            &input.FeesMinor,
		Note:            &note,
		Source:          "manual",
		OriginEventID:   &originEventID,
		OriginEventType: &originType,
	})
	if err != nil {
		return EquityActionResult{}, err
	}

	if err := tx.Commit(ctx); err != nil {
		return EquityActionResult{}, err
	}

	holding, err := s.GetAssetHolding(ctx, userID, input.AssetID)
	if err != nil {
		return EquityActionResult{}, err
	}

	return EquityActionResult{
		OriginEventID: originEventID,
		RealizedGain:  netProceeds - consumedCost,
		Quantity:      input.Quantity,
		Transactions:  []Transaction{saleTx},
		Holding:       holding,
	}, nil
}

// validateDividendInput applies the rules that do not need the database. A live
// dividend is paid into a cash account and stops there: buying more shares with
// it happens at the broker, on its own date and price, and is recorded as its
// own purchase. Only a historical dividend, where both legs already happened,
// may be booked as a reinvestment in one step.
func validateDividendInput(input DividendInput) error {
	if input.AmountMinor <= 0 {
		return errors.New("amount is required")
	}
	if input.DividendDisposition == "drip" && !input.HistoricalBackfill {
		return errors.New("a dividend is paid into a cash account; record the reinvestment as a stock purchase once the money has arrived")
	}
	return nil
}

func (s *AssetLotStore) RecordDividend(ctx context.Context, userID string, input DividendInput) (EquityActionResult, error) {
	if input.DividendDisposition == "" {
		input.DividendDisposition = "cash"
	}
	if err := validateDividendInput(input); err != nil {
		return EquityActionResult{}, err
	}
	if input.Currency == "" {
		input.Currency = "ZMW"
	}
	if input.HistoricalBackfill {
		input.CashAccountID = ""
	}
	transactionSource := "manual"
	if input.HistoricalBackfill {
		transactionSource = "historical_backfill"
	}

	tx, err := s.db.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return EquityActionResult{}, err
	}
	defer tx.Rollback(ctx)
	if err := lockAssetForEntry(ctx, tx, userID, input.AssetID, input.Currency); err != nil {
		return EquityActionResult{}, err
	}
	if input.CashAccountID != "" && input.DividendDisposition != "drip" {
		if err := checkReceivingAccount(ctx, tx, userID, input.CashAccountID, input.Currency); err != nil {
			return EquityActionResult{}, err
		}
	}

	var originEventID string
	if err := tx.QueryRow(ctx, `select gen_random_uuid()::text`).Scan(&originEventID); err != nil {
		return EquityActionResult{}, err
	}
	originType := "equity_dividend"
	note := input.Note
	if note == "" {
		note = "Dividend"
	}

	created := make([]Transaction, 0, 1)
	quantity := float64(0)
	if input.DividendDisposition == "drip" {
		if input.ReinvestmentPrice <= 0 {
			return EquityActionResult{}, errors.New("reinvestment price is required for DRIP")
		}
		quantity = float64(input.AmountMinor) / float64(input.ReinvestmentPrice)
		dripTx, err := insertLoanTransaction(ctx, tx, Transaction{
			UserID:          userID,
			TransactionDate: input.ExecutionDate,
			EntryKind:       "dividend_drip",
			Amount:          input.AmountMinor,
			Currency:        input.Currency,
			AccountID:       input.CashAccountID,
			AssetID:         &input.AssetID,
			Quantity:        &quantity,
			UnitPrice:       &input.ReinvestmentPrice,
			Note:            &note,
			Source:          transactionSource,
			OriginEventID:   &originEventID,
			OriginEventType: &originType,
		})
		if err != nil {
			return EquityActionResult{}, err
		}
		created = append(created, dripTx)

		if _, err := tx.Exec(ctx, `
			insert into asset_lots (
				user_id, asset_id, transaction_id, quantity, remaining_quantity, unit_cost, unit_price,
				fees, total_cost, acquired_at, acquisition_date
			)
			values ($1, $2, $3, $4::numeric, $4::numeric, $5::bigint, $5::bigint, 0, $6, $7::date, $7::date)
		`, userID, input.AssetID, dripTx.ID, quantity, input.ReinvestmentPrice, input.AmountMinor, input.ExecutionDate); err != nil {
			return EquityActionResult{}, err
		}
	} else {
		dividendTx, err := insertLoanTransaction(ctx, tx, Transaction{
			UserID:          userID,
			TransactionDate: input.ExecutionDate,
			EntryKind:       "investment_income",
			Amount:          input.AmountMinor,
			Currency:        input.Currency,
			AccountID:       input.CashAccountID,
			AssetID:         &input.AssetID,
			Note:            &note,
			Source:          transactionSource,
			OriginEventID:   &originEventID,
			OriginEventType: &originType,
		})
		if err != nil {
			return EquityActionResult{}, err
		}
		created = append(created, dividendTx)
	}

	if err := tx.Commit(ctx); err != nil {
		return EquityActionResult{}, err
	}

	holding, err := s.GetAssetHolding(ctx, userID, input.AssetID)
	if err != nil {
		return EquityActionResult{}, err
	}

	return EquityActionResult{
		OriginEventID: originEventID,
		Quantity:      quantity,
		Transactions:  created,
		Holding:       holding,
	}, nil
}
