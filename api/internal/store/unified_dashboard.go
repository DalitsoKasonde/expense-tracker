package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
)

type DashboardAccountBalance struct {
	AccountID    string `json:"accountId"`
	Name         string `json:"name"`
	AccountType  string `json:"accountType"`
	AccountClass string `json:"accountClass"`
	Currency     string `json:"currency"`
	BalanceMinor int64  `json:"balanceMinor"`
}

type DashboardAsset struct {
	AssetID             string  `json:"assetId"`
	Name                string  `json:"name"`
	Symbol              *string `json:"symbol"`
	AssetClass          string  `json:"assetClass"`
	Currency            string  `json:"currency"`
	InvestedAmountMinor int64   `json:"investedAmountMinor"`
	CurrentValueMinor   int64   `json:"currentValueMinor"`
	HasPosition         bool    `json:"hasPosition"`
}

// DashboardRedemption is a matured bond whose principal nobody has confirmed.
type DashboardRedemption struct {
	AssetID      string `json:"assetId"`
	Name         string `json:"name"`
	Currency     string `json:"currency"`
	AmountMinor  int64  `json:"amountMinor"`
	MaturityDate string `json:"maturityDate"`
}

type UnifiedDashboard struct {
	AsOfDate         string `json:"asOfDate"`
	Currency         string `json:"currency"`
	Income           int64  `json:"income"`
	Borrowed         int64  `json:"borrowed"`
	InterestReceived int64  `json:"interestReceived"`
	Expense          int64  `json:"expense"`
	// The part of Expense dated AsOfDate.
	ExpenseToday     int64                     `json:"expenseToday"`
	LivingExpense    int64                     `json:"livingExpense"`
	DebtInterestFees int64                     `json:"debtInterestFees"`
	DebtPrincipal    int64                     `json:"debtPrincipal"`
	Saving           int64                     `json:"saving"`
	Investment       int64                     `json:"investment"`
	TotalInflow      int64                     `json:"totalInflow"`
	OperatingBalance int64                     `json:"operatingBalance"`
	FreeCashFlow     int64                     `json:"freeCashFlow"`
	NetCashFlow      int64                     `json:"netCashFlow"`
	NetWorth         int64                     `json:"netWorth"`
	TotalAssets      int64                     `json:"totalAssets"`
	TotalLiabilities int64                     `json:"totalLiabilities"`
	CashBalance      int64                     `json:"cashBalance"`
	InvestmentValue  int64                     `json:"investmentValue"`
	AccountBalances  []DashboardAccountBalance `json:"accountBalances"`
	Assets           []DashboardAsset          `json:"assets"`
	// LastEntryDate is the newest date the person's own record reaches, across
	// every currency; nil when nothing has been recorded. It is how far the
	// record is kept up, not when the form was last used: backfilling old days
	// must not hide that the last week is still empty.
	LastEntryDate *string `json:"lastEntryDate"`
	// RedemptionsDue covers every currency: a dollar bond needs confirming even
	// when the dashboard is being read in kwacha.
	RedemptionsDue []DashboardRedemption `json:"redemptionsDue"`
	// BondPaymentsDue is how many coupons and repayments wait to be confirmed.
	// A coupon stops counting after a month: someone who added an old bond and
	// never means to confirm its past coupons should not be asked every day.
	BondPaymentsDue int `json:"bondPaymentsDue"`
}

type UnifiedDashboardStore struct {
	db *pgxpool.Pool
}

func NewUnifiedDashboardStore(db *pgxpool.Pool) *UnifiedDashboardStore {
	return &UnifiedDashboardStore{db: db}
}

func (s *UnifiedDashboardStore) Get(ctx context.Context, userID, currency string, asOf time.Time) (UnifiedDashboard, error) {
	if currency == "" {
		currency = "ZMW"
	}

	// Initialise the slices so an account/asset-less user serialises as [] rather
	// than null: the web client calls .filter()/.some() on these directly and a
	// null would throw a client-side render error (blanking the whole page).
	dashboard := UnifiedDashboard{
		AsOfDate:        asOf.Format(dateLayout),
		Currency:        currency,
		AccountBalances: []DashboardAccountBalance{},
		Assets:          []DashboardAsset{},
		RedemptionsDue:  []DashboardRedemption{},
	}

	// Rows the system posted by itself (bond payments before they had to be
	// confirmed, source 'adjustment') arrived without the person doing anything,
	// so they say nothing about whether the record is being kept up.
	// Future-dated rows are ignored for the same reason.
	if err := s.db.QueryRow(ctx, `
		select max(transaction_date)::text
		from transactions
		where user_id = $1
		  and deleted_at is null
		  and source <> 'adjustment'
		  and transaction_date <= $2
	`, userID, asOf.Format(dateLayout)).Scan(&dashboard.LastEntryDate); err != nil {
		return UnifiedDashboard{}, err
	}

	if err := s.db.QueryRow(ctx, `
		select
			coalesce(sum(case when entry_kind = 'income_earned' then amount else 0 end), 0)::bigint as income,
			coalesce(sum(case when entry_kind = 'income_borrowed' and account_id not in (select liability_account_id from loans where user_id = $1) then amount else 0 end), 0)::bigint as borrowed,
			coalesce(sum(case when entry_kind = 'investment_income' then amount else 0 end), 0)::bigint as interest_received,
			coalesce(sum(case when entry_kind in ('expense_living', 'expense_interest', 'expense_fee') and transactions.transaction_date = $4 then amount else 0 end), 0)::bigint as expense_today,
			coalesce(sum(case when entry_kind = 'expense_living' then amount else 0 end), 0)::bigint as living_expense,
			coalesce(sum(case when entry_kind in ('expense_interest', 'expense_fee') then amount else 0 end), 0)::bigint as debt_interest_fees,
			coalesce(sum(case when entry_kind = 'debt_principal_payment' then amount else 0 end), 0)::bigint as debt_principal,
			coalesce(sum(
				case
					when entry_kind = 'saving_transfer'
						and dest.account_type = 'savings'
						and coalesce(src.account_type, '') <> 'savings'
					then amount
					when entry_kind = 'saving_transfer'
						and src.account_type = 'savings'
						and coalesce(dest.account_type, '') <> 'savings'
					then -amount
					else 0
				end
			), 0)::bigint as saving,
			coalesce(sum(case when entry_kind = 'investment_buy' then amount else 0 end), 0)::bigint as investment
		from transactions
		left join accounts src on src.id = transactions.account_id and src.user_id = transactions.user_id
		left join accounts dest on dest.id = transactions.destination_account_id and dest.user_id = transactions.user_id
		where transactions.user_id = $1
		  and transactions.currency = $2
		  and transactions.deleted_at is null
		  and transactions.transaction_date >= $3
		  and transactions.transaction_date <= $4
	`, userID, currency, time.Date(asOf.Year(), asOf.Month(), 1, 0, 0, 0, 0, asOf.Location()).Format(dateLayout), asOf.Format(dateLayout)).Scan(
		&dashboard.Income,
		&dashboard.Borrowed,
		&dashboard.InterestReceived,
		&dashboard.ExpenseToday,
		&dashboard.LivingExpense,
		&dashboard.DebtInterestFees,
		&dashboard.DebtPrincipal,
		&dashboard.Saving,
		&dashboard.Investment,
	); err != nil {
		return UnifiedDashboard{}, err
	}

	dashboard.Expense = dashboard.LivingExpense + dashboard.DebtInterestFees
	dashboard.TotalInflow = dashboard.Income + dashboard.Borrowed + dashboard.InterestReceived
	dashboard.OperatingBalance = dashboard.Income - dashboard.LivingExpense
	dashboard.FreeCashFlow = dashboard.Income - dashboard.LivingExpense - dashboard.DebtInterestFees - dashboard.DebtPrincipal
	dashboard.NetCashFlow = dashboard.TotalInflow - dashboard.Expense - dashboard.DebtPrincipal - dashboard.Saving - dashboard.Investment

	accountRows, err := s.db.Query(ctx, `
		select
			a.id,
			a.name,
			a.account_type,
			a.account_class,
			a.currency,
			(
					coalesce(a.opening_balance, 0)::bigint
				+ coalesce(sum(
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
				), 0)
			) as balance_minor
		from accounts a
		left join transactions t
			on t.user_id = a.user_id
			and t.deleted_at is null
			and t.currency = a.currency
			and (t.account_id = a.id or t.destination_account_id = a.id)
			and t.transaction_date <= $3
		where a.user_id = $1
		  and a.archived_at is null
		  and a.currency = $2
		group by a.id, a.name, a.account_type, a.account_class, a.currency, a.opening_balance
		order by a.name asc
	`, userID, currency, asOf.Format(dateLayout))
	if err != nil {
		return UnifiedDashboard{}, err
	}
	defer accountRows.Close()

	var accountAssetBalance int64
	for accountRows.Next() {
		var item DashboardAccountBalance
		if err := accountRows.Scan(&item.AccountID, &item.Name, &item.AccountType, &item.AccountClass, &item.Currency, &item.BalanceMinor); err != nil {
			return UnifiedDashboard{}, err
		}

		dashboard.AccountBalances = append(dashboard.AccountBalances, item)
		if item.AccountClass == "liability" {
			dashboard.TotalLiabilities += absInt64(item.BalanceMinor)
			continue
		}

		accountAssetBalance += item.BalanceMinor
		if isAvailableBalanceAccount(item) {
			dashboard.CashBalance += item.BalanceMinor
		}
	}
	if err := accountRows.Err(); err != nil {
		return UnifiedDashboard{}, err
	}

	histories, err := LoadHoldingHistories(ctx, s.db, userID, currency, "")
	if err != nil {
		return UnifiedDashboard{}, err
	}
	assetRows, err := s.db.Query(ctx, `
		select
			a.id,
			a.name,
			a.symbol,
			a.asset_class,
			a.currency,
			case
				when a.asset_class = 'bond' then coalesce(bp.principal_minor, 0)
				else coalesce(lots.total_cost_minor, 0)
			end as invested_amount_minor,
			case
				when a.asset_class = 'bond' then bp.asset_id is not null
				else coalesce(lots.lot_count, 0) > 0
			end as has_position
		from assets a
		left join bond_positions bp on bp.asset_id = a.id
		left join lateral (
			select
				coalesce(sum(round(total_cost::numeric * remaining_quantity / nullif(quantity, 0))), 0)::bigint as total_cost_minor,
				count(*)::integer as lot_count
			from asset_lots
			where user_id = $1
			  and asset_id = a.id
			  and remaining_quantity > 0
		) lots on true
		where a.user_id = $1
		  and a.currency = $2
		order by a.name asc
	`, userID, currency)
	if err != nil {
		return UnifiedDashboard{}, err
	}
	defer assetRows.Close()

	for assetRows.Next() {
		var item DashboardAsset
		if err := assetRows.Scan(
			&item.AssetID,
			&item.Name,
			&item.Symbol,
			&item.AssetClass,
			&item.Currency,
			&item.InvestedAmountMinor,
			&item.HasPosition,
		); err != nil {
			return UnifiedDashboard{}, err
		}

		history := histories[item.AssetID]
		item.CurrentValueMinor = history.ValueOn(dashboard.AsOfDate)
		// Of the same day as the value, or something dated ahead reads as a loss.
		item.InvestedAmountMinor = history.CostOn(dashboard.AsOfDate)
		item.HasPosition = item.HasPosition || item.InvestedAmountMinor > 0
		dashboard.Assets = append(dashboard.Assets, item)
		dashboard.InvestmentValue += item.CurrentValueMinor
	}
	if err := assetRows.Err(); err != nil {
		return UnifiedDashboard{}, err
	}

	redemptionRows, err := s.db.Query(ctx, `
		select a.id, a.name, a.currency, bc.net_amount_minor, bc.scheduled_date::text
		from bond_cashflows bc
		join assets a on a.id = bc.asset_id
		where a.user_id = $1
		  and bc.event_type = 'principal_redemption'
		  and bc.status = 'projected'
		  and bc.scheduled_date <= $2
		order by bc.scheduled_date asc, a.name asc
	`, userID, asOf.Format(dateLayout))
	if err != nil {
		return UnifiedDashboard{}, err
	}
	defer redemptionRows.Close()
	for redemptionRows.Next() {
		var item DashboardRedemption
		if err := redemptionRows.Scan(&item.AssetID, &item.Name, &item.Currency, &item.AmountMinor, &item.MaturityDate); err != nil {
			return UnifiedDashboard{}, err
		}
		dashboard.RedemptionsDue = append(dashboard.RedemptionsDue, item)
	}
	if err := redemptionRows.Err(); err != nil {
		return UnifiedDashboard{}, err
	}

	if err := s.db.QueryRow(ctx, `
		select count(*)
		from bond_cashflows bc
		join assets a on a.id = bc.asset_id
		where a.user_id = $1 and bc.status = 'projected' and bc.net_amount_minor > 0
		  and bc.scheduled_date <= $2::date
		  and (bc.event_type = 'principal_redemption' or bc.scheduled_date > $2::date - 31)
	`, userID, asOf.Format(dateLayout)).Scan(&dashboard.BondPaymentsDue); err != nil {
		return UnifiedDashboard{}, err
	}

	dashboard.TotalAssets = accountAssetBalance + dashboard.InvestmentValue
	dashboard.NetWorth = dashboard.TotalAssets - dashboard.TotalLiabilities

	return dashboard, nil
}

func isAvailableBalanceAccount(account DashboardAccountBalance) bool {
	if account.AccountClass != "asset" {
		return false
	}
	switch account.AccountType {
	case "cash", "mobile_money", "bank":
		return true
	default:
		return false
	}
}

func absInt64(value int64) int64 {
	if value < 0 {
		return -value
	}
	return value
}
