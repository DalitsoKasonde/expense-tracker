package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

// netWorths returns what Reports shows for each month of last year, and checks
// that its latest figure is the one on Home.
func (l *ledger) netWorths(ctx context.Context) []int64 {
	l.t.Helper()
	server := &Server{db: l.db, loans: store.NewLoanStore(l.db)}
	now := dashboardAsOf(time.Now())
	months, _, err := server.monthlyInsights(ctx, l.userID, "ZMW", now.Year()-1)
	if err != nil {
		l.t.Fatal(err)
	}
	worth := make([]int64, 0, len(months))
	for _, month := range months {
		worth = append(worth, month.NetWorth)
	}

	current, _, err := server.monthlyInsights(ctx, l.userID, "ZMW", now.Year())
	if err != nil {
		l.t.Fatal(err)
	}
	var home struct {
		NetWorth int64 `json:"netWorth"`
	}
	response := l.send("GET", "/v1/dashboard/unified?currency=ZMW", "", nil)
	if err := json.Unmarshal(response.Body.Bytes(), &home); err != nil {
		l.t.Fatalf("%v: %s", err, response.Body)
	}
	if reports := current[int(now.Month())-1].NetWorth; reports != home.NetWorth {
		l.t.Errorf("Reports says %d and Home says %d", reports, home.NetWorth)
	}
	return worth
}

func TestWhatHappensLaterDoesNotRewriteEarlierMonths(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	year := dashboardAsOf(time.Now()).Format("2006")
	last := dashboardAsOf(time.Now()).AddDate(-1, 0, 0).Format("2006")
	wallet, closing := l.account("Airtel", "cash", 100_000), l.account("Old wallet", "cash", 7_000)
	stock := l.emptyAsset(ctx, "Zanaco", "ZMW")
	buy := func(day string, quantity, price int64) {
		t.Helper()
		l.id(l.send("POST", "/v1/transactions", "", map[string]any{
			"transactionDate": day, "entryKind": "investment_buy", "amount": quantity * price, "currency": "ZMW",
			"accountId": wallet, "assetId": stock, "quantity": quantity, "unitPrice": price,
		}), http.StatusCreated)
	}
	ok := func(method, path string, body any) {
		t.Helper()
		if response := l.send(method, path, "", body); response.Code >= 300 {
			t.Fatalf("%s: %d %s", path, response.Code, response.Body)
		}
	}

	buy(last+"-03-10", 100, 100)
	ok("POST", "/v1/assets/"+stock+"/valuations", map[string]any{"valuationDate": last + "-06-15", "currentValueMinor": 15_000, "currency": "ZMW", "source": "manual"})
	before := l.netWorths(ctx)
	// Shares at cost change nothing; the June valuation adds what they gained.
	for month, want := range map[int]int64{1: 107_000, 3: 107_000, 5: 107_000, 6: 112_000, 12: 112_000} {
		if before[month-1] != want {
			t.Errorf("month %d = %d, want %d", month, before[month-1], want)
		}
	}

	buy(year+"-01-01", 100, 200)
	ok("POST", "/v1/assets/"+stock+"/sell", map[string]any{"cashAccountId": wallet, "quantity": 50, "unitPriceMinor": 150, "currency": "ZMW", "executionDate": year + "-01-01"})
	ok("POST", "/v1/transactions", map[string]any{
		"transactionDate": year + "-01-01", "entryKind": "saving_transfer", "amount": 7_000, "currency": "ZMW", "accountId": closing, "destinationAccountId": wallet,
	})
	ok("DELETE", "/v1/accounts/"+closing, nil)
	after := l.netWorths(ctx)
	for month := range before {
		if before[month] != after[month] {
			t.Errorf("month %d was %d and is now %d", month+1, before[month], after[month])
		}
	}
}

// Sold at the price it was valued at, an investment has only changed into cash.
func TestSellingAtTheValuedPriceLeavesNetWorthAlone(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	wallet, stock := l.account("Airtel", "cash", 10_000), l.emptyAsset(ctx, "Zanaco", "ZMW")
	l.id(l.send("POST", "/v1/transactions", "", map[string]any{
		"transactionDate": "2025-03-10", "entryKind": "investment_buy", "amount": 10_000, "currency": "ZMW",
		"accountId": wallet, "assetId": stock, "quantity": 100, "unitPrice": 100,
	}), http.StatusCreated)
	l.send("POST", "/v1/assets/"+stock+"/valuations", "", map[string]any{"valuationDate": "2025-06-15", "currentValueMinor": 15_000, "currency": "ZMW", "source": "manual"})

	for _, quantity := range []int{40, 60} {
		if response := l.send("POST", "/v1/assets/"+stock+"/sell", "", map[string]any{
			"cashAccountId": wallet, "quantity": quantity, "unitPriceMinor": 150, "currency": "ZMW", "executionDate": "2025-07-01",
		}); response.Code != http.StatusCreated {
			t.Fatalf("sale: %d %s", response.Code, response.Body)
		}
		var home store.UnifiedDashboard
		if err := json.Unmarshal(l.send("GET", "/v1/dashboard/unified?currency=ZMW", "", nil).Body.Bytes(), &home); err != nil {
			t.Fatal(err)
		}
		if home.NetWorth != 15_000 {
			t.Errorf("after selling %d: net worth = %d, want 15000", quantity, home.NetWorth)
		}
		l.netWorths(ctx)
	}
	var holding store.AssetHolding
	if err := json.Unmarshal(l.send("GET", "/v1/assets/"+stock+"/holding", "", nil).Body.Bytes(), &holding); err != nil {
		t.Fatal(err)
	}
	if holding.CurrentValueMinor != 0 {
		t.Errorf("a sold investment is still worth %d", holding.CurrentValueMinor)
	}
}

func TestReportsCountBondsFromTheDayTheyAreBoughtUntilRepaid(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	wallet := l.account("Airtel", "cash", 50_000)
	bond := l.maturedBond(ctx, "Paying bond", wallet)
	if _, err := l.db.Exec(ctx, `
		insert into transactions (user_id, account_id, asset_id, entry_kind, amount, currency, quantity, unit_price, transaction_date)
		values ($1, $2, $3, 'investment_buy', 12000, 'ZMW', 1, 12000, '2018-02-01')
	`, l.userID, wallet, bond); err != nil {
		t.Fatal(err)
	}
	server := &Server{db: l.db, loans: store.NewLoanStore(l.db)}
	check := func(when string) {
		t.Helper()
		for _, year := range []int{2018, 2020} {
			months, _, err := server.monthlyInsights(ctx, l.userID, "ZMW", year)
			if err != nil {
				t.Fatal(err)
			}
			for _, month := range months {
				if month.NetWorth != 50_000 {
					t.Errorf("%s: %d-%02d = %d, want 50000", when, year, month.Month, month.NetWorth)
				}
			}
		}
		l.netWorths(ctx)
	}
	check("held")
	if response := l.confirm(bond, l.redemption(wallet)); response.Code >= 300 {
		t.Fatalf("redemption: %d %s", response.Code, response.Body)
	}
	check("repaid")
	if _, holding := l.homeAndHolding(bond); holding.CurrentValueMinor != 0 || holding.UnrealizedPnL != 0 {
		t.Errorf("once repaid its page shows %d with a gain of %d", holding.CurrentValueMinor, holding.UnrealizedPnL)
	}
}

func (l *ledger) homeAndHolding(asset string) (store.UnifiedDashboard, store.AssetHolding) {
	l.t.Helper()
	var home store.UnifiedDashboard
	var holding store.AssetHolding
	for path, into := range map[string]any{"/v1/dashboard/unified?currency=ZMW": &home, "/v1/assets/" + asset + "/holding": &holding} {
		response := l.send("GET", path, "", nil)
		if err := json.Unmarshal(response.Body.Bytes(), into); err != nil {
			l.t.Fatalf("%s: %v: %s", path, err, response.Body)
		}
	}
	return home, holding
}

// "Get market price" multiplies by the shares held now, but dates the figure with
// the market's last day.
func TestAMarketPriceDatedYesterdayCountsTodaysTradesOnce(t *testing.T) {
	today := dashboardAsOf(time.Now())
	yesterday := today.AddDate(0, 0, -1).Format("2006-01-02")
	for name, test := range map[string]struct {
		buy, sell     int
		shares, worth int64
	}{
		"bought today": {100, 0, 200, 30_000},
		"sold today":   {0, 50, 50, 7_500},
	} {
		t.Run(name, func(t *testing.T) {
			l := newLedger(t)
			wallet, stock := l.account("Airtel", "cash", 100_000), l.emptyAsset(context.Background(), "Zanaco", "ZMW")
			buy := func(day string, quantity int) {
				l.id(l.send("POST", "/v1/transactions", "", map[string]any{
					"transactionDate": day, "entryKind": "investment_buy", "amount": quantity * 150, "currency": "ZMW",
					"accountId": wallet, "assetId": stock, "quantity": quantity, "unitPrice": 150,
				}), http.StatusCreated)
			}
			price := func(shares int64) {
				if response := l.send("POST", "/v1/assets/"+stock+"/valuations", "", map[string]any{
					"valuationDate": yesterday, "currentValueMinor": shares * 150, "currency": "ZMW", "source": "mansa_market",
				}); response.Code >= 300 {
					t.Fatalf("valuation: %d %s", response.Code, response.Body)
				}
			}
			buy("2025-03-10", 100)
			price(100)
			if test.buy > 0 {
				buy(today.Format("2006-01-02"), test.buy)
			}
			if test.sell > 0 {
				l.send("POST", "/v1/assets/"+stock+"/sell", "", map[string]any{
					"cashAccountId": wallet, "quantity": test.sell, "unitPriceMinor": 150, "currency": "ZMW", "executionDate": today.Format("2006-01-02"),
				})
			}
			// Fetched again, it replaces the first and covers the trade too.
			price(test.shares)
			home, holding := l.homeAndHolding(stock)
			if home.NetWorth != 100_000 || home.InvestmentValue != test.worth || holding.CurrentValueMinor != test.worth {
				t.Errorf("net worth %d, investments %d, holding %d; want 100000 and %d", home.NetWorth, home.InvestmentValue, holding.CurrentValueMinor, test.worth)
			}
			l.netWorths(context.Background())
		})
	}
}

func TestATradeDatedAheadIsNotShownAsALoss(t *testing.T) {
	l := newLedger(t)
	wallet, stock := l.account("Airtel", "cash", 100_000), l.emptyAsset(context.Background(), "Zanaco", "ZMW")
	l.id(l.send("POST", "/v1/transactions", "", map[string]any{
		"transactionDate": dashboardAsOf(time.Now()).AddDate(0, 0, 2).Format("2006-01-02"), "entryKind": "investment_buy", "amount": 10_000,
		"currency": "ZMW", "accountId": wallet, "assetId": stock, "quantity": 100, "unitPrice": 100,
	}), http.StatusCreated)
	home, holding := l.homeAndHolding(stock)
	if len(home.Assets) != 1 || home.Assets[0].InvestedAmountMinor != 0 || home.Assets[0].CurrentValueMinor != 0 || home.NetWorth != 100_000 {
		t.Errorf("Home counts it already: %+v, net worth %d", home.Assets, home.NetWorth)
	}
	if holding.UnrealizedPnL != 0 {
		t.Errorf("its page shows a gain of %d", holding.UnrealizedPnL)
	}
}

func TestABondDatedAheadIsNotShownAsALoss(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	bond := l.maturedBond(ctx, "Next week", "")
	if _, err := l.db.Exec(ctx, `
		update bond_positions set issue_date = current_date + 10, maturity_date = current_date + 400, reinvestment_cutoff_date = current_date + 400 where asset_id = $1
	`, bond); err != nil {
		t.Fatal(err)
	}
	home, holding := l.homeAndHolding(bond)
	if home.Assets[0].InvestedAmountMinor != 0 || home.Assets[0].CurrentValueMinor != 0 {
		t.Errorf("Home counts it already: %+v", home.Assets[0])
	}
	if holding.CurrentValueMinor != 12_000 || holding.UnrealizedPnL != 0 {
		t.Errorf("its page shows %d with a gain of %d", holding.CurrentValueMinor, holding.UnrealizedPnL)
	}
	if _, capitals := l.homeAndHolding(strings.ToUpper(bond)); capitals.CurrentValueMinor != 12_000 {
		t.Errorf("the same id in capitals is worth %d", capitals.CurrentValueMinor)
	}
}

func TestAnotherPersonsInvestmentIsNotFound(t *testing.T) {
	mine, theirs := newLedger(t), newLedger(t)
	stock := theirs.emptyAsset(context.Background(), "Zanaco", "ZMW")
	if response := mine.send("GET", "/v1/assets/"+stock+"/holding", "", nil); response.Code != http.StatusNotFound {
		t.Errorf("status = %d, want 404: %s", response.Code, response.Body)
	}
}

func TestBondHistoryFollowsItsPurchasesAndPayment(t *testing.T) {
	ctx := context.Background()
	const purchase = `
		insert into transactions (user_id, asset_id, entry_kind, amount, fees, currency, quantity, unit_price, transaction_date, deleted_at, source)
		values ($1, $2, 'investment_buy', 12100, 100, 'ZMW', 1, 12000, $3::text::date, case when $4 then now() end, 'historical_backfill') returning id`
	// Net worth from the bond at the end of a month.
	check := func(l *ledger, want map[string]int64) {
		l.t.Helper()
		server := &Server{db: l.db, loans: store.NewLoanStore(l.db)}
		for month, worth := range want {
			at, _ := time.Parse("2006-01", month)
			months, _, err := server.monthlyInsights(ctx, l.userID, "ZMW", at.Year())
			if err != nil {
				l.t.Fatal(err)
			}
			if got := months[int(at.Month())-1].NetWorth; got != worth {
				l.t.Errorf("%s = %d, want %d", month, got, worth)
			}
		}
	}
	exec := func(l *ledger, query string, args ...any) {
		l.t.Helper()
		if _, err := l.db.Exec(ctx, query, args...); err != nil {
			l.t.Fatal(err)
		}
	}

	t.Run("bought in two parts, one with a lot", func(t *testing.T) {
		l := newLedger(t)
		bond := l.maturedBond(ctx, "Two parts", "")
		exec(l, `update bond_positions set principal_minor = 24000 where asset_id = $1`, bond)
		var first string
		if err := l.db.QueryRow(ctx, purchase, l.userID, bond, "2018-02-10", false).Scan(&first); err != nil {
			t.Fatal(err)
		}
		exec(l, purchase, l.userID, bond, "2018-04-10", false)
		exec(l, `
			insert into asset_lots (user_id, asset_id, transaction_id, quantity, remaining_quantity, unit_cost, unit_price, fees, total_cost, acquired_at, acquisition_date)
			values ($1, $2, $3, 1, 1, 12000, 12000, 100, 12100, '2018-02-10', '2018-02-10')`, l.userID, bond, first)
		// Fees are spent, not part of what the bond is worth.
		check(l, map[string]int64{"2017-12": 0, "2018-01": 0, "2018-02": 12_000, "2018-03": 12_000, "2018-04": 24_000})
	})
	t.Run("no purchase entry, or only a deleted one", func(t *testing.T) {
		l := newLedger(t)
		bond := l.maturedBond(ctx, "Old bond", "")
		exec(l, purchase, l.userID, bond, "2018-06-10", true)
		check(l, map[string]int64{"2017-12": 0, "2018-01": 12_000, "2018-06": 12_000})
	})
	t.Run("repaid late, or on a date nobody recorded", func(t *testing.T) {
		l := newLedger(t)
		bond := l.maturedBond(ctx, "Late", "")
		exec(l, `update bond_cashflows set status = 'posted', payment_date = '2020-03-05' where asset_id = $1 and event_type = 'principal_redemption'`, bond)
		check(l, map[string]int64{"2020-02": 12_000, "2020-03": 0})
		exec(l, `update bond_cashflows set payment_date = null where asset_id = $1`, bond)
		check(l, map[string]int64{"2019-12": 12_000, "2020-01": 0})
	})
}

func TestAClosedAccountCountsUntilTheDayItClosedInZambia(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	account := l.account("Old wallet", "cash", 7_000)
	last := dashboardAsOf(time.Now()).Year() - 1
	for closed, want := range map[time.Time]int64{
		time.Date(last, time.June, 30, 21, 30, 0, 0, time.UTC): 0,     // 23:30 on 30 June in Zambia
		time.Date(last, time.June, 30, 22, 30, 0, 0, time.UTC): 7_000, // already 1 July there
	} {
		if _, err := l.db.Exec(ctx, `update accounts set archived_at = $2 where id = $1`, account, closed); err != nil {
			t.Fatal(err)
		}
		worth := l.netWorths(ctx)
		if worth[4] != 7_000 || worth[5] != want || worth[6] != 0 {
			t.Errorf("closed %s: May %d, June %d, July %d; want 7000, %d, 0", closed, worth[4], worth[5], worth[6], want)
		}
	}
}
