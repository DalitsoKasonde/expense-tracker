package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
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
}
