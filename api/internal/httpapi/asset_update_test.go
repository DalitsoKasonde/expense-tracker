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

// A purchase that has the row first must be seen by the edit that waited for it.
func TestACurrencyChangeWaitsForAPurchaseInProgress(t *testing.T) {
	l := newLedger(t)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	asset := l.emptyAsset(ctx, "Contested", "ZMW")

	purchase, err := l.db.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer purchase.Rollback(context.Background())
	if _, err := purchase.Exec(ctx, `select 1 from assets where id = $1 for share`, asset); err != nil {
		t.Fatal(err)
	}
	status := make(chan int, 1)
	go func() {
		status <- l.send("PATCH", "/v1/assets/"+asset, "", map[string]any{"name": "Contested", "currency": "USD"}).Code
	}()
	l.waitForBlocked(ctx, purchase, 1, nil)
	if _, err := purchase.Exec(ctx, `
		insert into asset_valuations (asset_id, valuation_date, current_value_minor, currency, source) values ($1, current_date, 100, 'ZMW', 'manual')
	`, asset); err != nil {
		t.Fatal(err)
	}
	if err := purchase.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if got := <-status; got != http.StatusConflict {
		t.Errorf("status = %d, want the change refused", got)
	}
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
