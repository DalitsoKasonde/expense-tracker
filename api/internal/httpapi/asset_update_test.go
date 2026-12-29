package httpapi

import (
	"context"
	"net/http"
	"testing"
	"time"
)

func (l *ledger) assetIdentity(ctx context.Context, id string) (name, class, currency string) {
	l.t.Helper()
	if err := l.db.QueryRow(ctx, `select name, asset_class, currency from assets where id = $1`, id).Scan(&name, &class, &currency); err != nil {
		l.t.Fatal(err)
	}
	return name, class, currency
}

func (l *ledger) emptyAsset(ctx context.Context, name, currency string) string {
	l.t.Helper()
	var id string
	if err := l.db.QueryRow(ctx, `
		with kind as (
			insert into investment_types (user_id, name, code, model_kind) values ($1, $2, $2, 'asset') returning id
		)
		insert into assets (user_id, investment_type_id, asset_class, name, currency)
		select $1, id, 'stock', $2, $3 from kind returning id
	`, l.userID, name, currency).Scan(&id); err != nil {
		l.t.Fatal(err)
	}
	return id
}

func TestAHeldInvestmentKeepsItsCurrencyAndType(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	bond := l.maturedBond(ctx, "Held bond", "")

	for _, change := range []map[string]any{
		{"name": "Held bond", "assetClass": "bond", "currency": "USD"},
		{"name": "Held bond", "assetClass": "stock", "currency": "ZMW"},
	} {
		if response := l.send("PATCH", "/v1/assets/"+bond, "", change); response.Code != http.StatusConflict {
			t.Errorf("%v: status = %d: %s", change, response.Code, response.Body)
		}
	}
	response := l.send("PATCH", "/v1/assets/"+bond, "", map[string]any{"name": "Renamed", "assetClass": "bond", "currency": "ZMW"})
	if response.Code != http.StatusOK {
		t.Fatalf("rename: %d %s", response.Code, response.Body)
	}
	if name, class, currency := l.assetIdentity(ctx, bond); name != "Renamed" || class != "bond" || currency != "ZMW" {
		t.Errorf("got %s %s %s", name, class, currency)
	}
}

func TestAnUnusedInvestmentCanBeCorrected(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	asset := l.emptyAsset(ctx, "Mistyped", "USD")

	// Leaving both out must not fall back to a new investment's defaults.
	if response := l.send("PATCH", "/v1/assets/"+asset, "", map[string]any{"name": "Typed"}); response.Code != http.StatusOK {
		t.Fatalf("rename: %d %s", response.Code, response.Body)
	}
	if _, class, currency := l.assetIdentity(ctx, asset); class != "stock" || currency != "USD" {
		t.Errorf("a rename changed the investment to %s %s", class, currency)
	}
	if response := l.send("PATCH", "/v1/assets/"+asset, "", map[string]any{"name": "Typed", "currency": "ZMW"}); response.Code != http.StatusOK {
		t.Fatalf("currency: %d %s", response.Code, response.Body)
	}
	if _, _, currency := l.assetIdentity(ctx, asset); currency != "ZMW" {
		t.Errorf("currency = %s, want ZMW", currency)
	}
}

func TestSomeoneElsesInvestmentIsNotFound(t *testing.T) {
	owner, other := newLedger(t), newLedger(t)
	asset := owner.emptyAsset(context.Background(), "Private", "ZMW")
	if response := other.send("PATCH", "/v1/assets/"+asset, "", map[string]any{"name": "Taken"}); response.Code != http.StatusNotFound {
		t.Errorf("status = %d: %s", response.Code, response.Body)
	}
}

// Either side can get there first. What must never result is an investment in one
// currency with history in another.
func TestACurrencyChangeCannotPassAnEntryInProgress(t *testing.T) {
	entries := map[string]func(l *ledger, asset, account string) (string, map[string]any){
		"valuation": func(_ *ledger, asset, _ string) (string, map[string]any) {
			return "/v1/assets/" + asset + "/valuations", map[string]any{"valuationDate": "2026-12-01", "currentValueMinor": 100, "currency": "ZMW", "source": "manual"}
		},
		"purchase": func(_ *ledger, asset, account string) (string, map[string]any) {
			return "/v1/transactions", map[string]any{
				"transactionDate": "2026-12-01", "entryKind": "investment_buy", "amount": 100, "currency": "ZMW",
				"accountId": account, "assetId": asset, "quantity": 1, "unitPrice": 100,
			}
		},
		"dividend": func(_ *ledger, asset, account string) (string, map[string]any) {
			return "/v1/assets/" + asset + "/dividends", map[string]any{"cashAccountId": account, "amountMinor": 100, "currency": "ZMW", "executionDate": "2026-12-01"}
		},
		"reinvested coupon": func(l *ledger, asset, account string) (string, map[string]any) {
			bond := l.maturedBond(context.Background(), "Paying bond", account)
			var coupon string
			if err := l.db.QueryRow(context.Background(), `
				select id from bond_cashflows where asset_id = $1 and event_type = 'coupon'
			`, bond).Scan(&coupon); err != nil {
				l.t.Fatal(err)
			}
			return "/v1/bonds/" + bond + "/cashflows/" + coupon + "/confirm", map[string]any{
				"historicalBackfill": true, "grossAmountMinor": 600, "paymentDate": "2020-01-01",
				"destination": "stock", "destinationAssetId": asset, "unitPriceMinor": 100,
			}
		},
	}
	for name, entry := range entries {
		t.Run(name, func(t *testing.T) {
			l := newLedger(t)
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			account := l.account("Airtel", "cash", 1_000)
			asset := l.emptyAsset(ctx, "Contested", "ZMW")

			path, body := entry(l, asset, account)
			change, err := l.db.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer change.Rollback(context.Background())
			if _, err := change.Exec(ctx, `update assets set currency = 'USD' where id = $1`, asset); err != nil {
				t.Fatal(err)
			}
			status := make(chan int, 1)
			go func() { status <- l.send("POST", path, "", body).Code }()
			l.waitForBlocked(ctx, change, 1, nil)
			if err := change.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			if got := <-status; got != http.StatusBadRequest {
				t.Errorf("status = %d, want the entry refused", got)
			}
		})
	}
}

// The other order: the edit waits, then sees what was recorded.
func TestACurrencyChangeWaitsForAnEntryInProgress(t *testing.T) {
	l := newLedger(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	asset := l.emptyAsset(ctx, "Contested", "ZMW")
	entry, err := l.db.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer entry.Rollback(context.Background())
	if _, err := entry.Exec(ctx, `select 1 from assets where id = $1 for share`, asset); err != nil {
		t.Fatal(err)
	}
	status := make(chan int, 1)
	go func() {
		status <- l.send("PATCH", "/v1/assets/"+asset, "", map[string]any{"name": "Contested", "currency": "USD"}).Code
	}()
	l.waitForBlocked(ctx, entry, 1, nil)
	if _, err := entry.Exec(ctx, `
		insert into asset_valuations (asset_id, valuation_date, current_value_minor, currency, source) values ($1, current_date, 100, 'ZMW', 'manual')
	`, asset); err != nil {
		t.Fatal(err)
	}
	if err := entry.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := <-status; got != http.StatusConflict {
		t.Errorf("status = %d, want the change refused", got)
	}
}

func TestSalesAndDividendsStayWithTheInvestment(t *testing.T) {
	l, stranger := newLedger(t), newLedger(t)
	ctx := context.Background()
	kwacha := l.account("Airtel", "cash", 10_000)
	dollars := l.id(l.send("POST", "/v1/accounts", "", map[string]any{
		"name": "Dollars", "accountType": "cash", "accountClass": "asset", "currency": "USD", "openingBalanceMinor": 0,
	}), http.StatusCreated)
	closed, owed := l.account("Closed", "cash", 0), l.account("Owed to me", "receivable", 0)
	if _, err := l.db.Exec(ctx, `update accounts set archived_at = now() where id = $1`, closed); err != nil {
		t.Fatal(err)
	}
	asset := l.emptyAsset(ctx, "Zanaco", "ZMW")
	theirs := stranger.emptyAsset(ctx, "Private", "ZMW")
	l.id(l.send("POST", "/v1/transactions", "", map[string]any{
		"transactionDate": "2026-12-01", "entryKind": "investment_buy", "amount": 1_000, "currency": "ZMW",
		"accountId": kwacha, "assetId": asset, "quantity": 10, "unitPrice": 100,
	}), http.StatusCreated)

	for name, test := range map[string]struct {
		asset, account, currency string
		want                     int
	}{
		"in its own currency":        {asset, kwacha, "ZMW", http.StatusCreated},
		"in another currency":        {asset, dollars, "USD", http.StatusBadRequest},
		"into another currency":      {asset, dollars, "ZMW", http.StatusBadRequest},
		"into a closed account":      {asset, closed, "ZMW", http.StatusBadRequest},
		"into money owed":            {asset, owed, "ZMW", http.StatusBadRequest},
		"on someone else's property": {theirs, kwacha, "ZMW", http.StatusBadRequest},
	} {
		dividend := map[string]any{"cashAccountId": test.account, "amountMinor": 50, "currency": test.currency, "executionDate": "2026-12-02"}
		if response := l.send("POST", "/v1/assets/"+test.asset+"/dividends", "", dividend); response.Code != test.want {
			t.Errorf("dividend %s: %d %s", name, response.Code, response.Body)
		}
		sale := map[string]any{"cashAccountId": test.account, "quantity": 1, "unitPriceMinor": 120, "currency": test.currency, "executionDate": "2026-12-02"}
		if response := l.send("POST", "/v1/assets/"+test.asset+"/sell", "", sale); response.Code != test.want {
			t.Errorf("sale %s: %d %s", name, response.Code, response.Body)
		}
	}
	// 10,000 less the 1,000 purchase, plus one 50 dividend and one 120 sale.
	l.wantBalance(kwacha, 9_170)
}

func TestAValuationMustBeInTheInvestmentsCurrency(t *testing.T) {
	l := newLedger(t)
	asset := l.emptyAsset(context.Background(), "Valued", "USD")
	for currency, want := range map[string]int{"ZMW": http.StatusBadRequest, "USD": http.StatusOK} {
		response := l.send("POST", "/v1/assets/"+asset+"/valuations", "", map[string]any{
			"valuationDate": "2026-12-01", "currentValueMinor": 100, "currency": currency, "source": "manual",
		})
		if response.Code != want && !(want == http.StatusOK && response.Code == http.StatusCreated) {
			t.Errorf("%s: status = %d: %s", currency, response.Code, response.Body)
		}
	}
}

func TestAPastReinvestedDividendAddsShares(t *testing.T) {
	l := newLedger(t)
	ctx := context.Background()
	asset := l.emptyAsset(ctx, "Reinvested", "ZMW")
	response := l.send("POST", "/v1/assets/"+asset+"/dividends", "", map[string]any{
		"amountMinor": 500, "currency": "ZMW", "executionDate": "2026-12-01",
		"dividendDisposition": "drip", "reinvestmentPriceMinor": 200, "historicalBackfill": true,
	})
	if response.Code != http.StatusCreated {
		t.Fatalf("status = %d: %s", response.Code, response.Body)
	}
	var quantity, remaining float64
	var price, cost int64
	if err := l.db.QueryRow(ctx, `
		select quantity::float8, remaining_quantity::float8, unit_price, total_cost from asset_lots where asset_id = $1
	`, asset).Scan(&quantity, &remaining, &price, &cost); err != nil {
		t.Fatal(err)
	}
	if quantity != 2.5 || remaining != 2.5 || price != 200 || cost != 500 {
		t.Errorf("lot = %v (%v left) at %d costing %d", quantity, remaining, price, cost)
	}
}
