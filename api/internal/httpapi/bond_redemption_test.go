package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

// maturedBond records a K120.00 bond with its principal and one coupon both due
// on 1 January 2020. An empty account leaves the redemption with nowhere to go.
func (l *ledger) maturedBond(ctx context.Context, name, account string) string {
	l.t.Helper()
	var asset string
	err := l.db.QueryRow(ctx, `
		with kind as (
			insert into investment_types (user_id, name, code, model_kind)
			values ($1, $2, $2, 'asset') returning id
		), asset as (
			insert into assets (user_id, investment_type_id, asset_class, name)
			select $1, id, 'bond', $2 from kind returning id
		), position as (
			insert into bond_positions (asset_id, cash_account_id, principal_minor, coupon_rate_bps, issue_date, maturity_date, reinvestment_cutoff_date)
			select id, nullif($3, '')::uuid, 12000, 1000, date '2018-01-01', date '2020-01-01', date '2020-01-01' from asset
		), flows as (
			insert into bond_cashflows (asset_id, cash_account_id, event_type, disposition, scheduled_date, gross_amount_minor, net_amount_minor)
			select id, nullif($3, '')::uuid, event_type, 'cash_balance', date '2020-01-01', amount, amount
			from asset, (values ('principal_redemption', 12000), ('coupon', 600)) as due(event_type, amount)
		)
		select id from asset
	`, l.userID, name, account).Scan(&asset)
	if err != nil {
		l.t.Fatal(err)
	}
	return asset
}

// holdCashflow locks one of the bond's cashflows until the returned transaction
// ends, so callers can be made to overlap instead of hoping that they do.
func (l *ledger) holdCashflow(ctx context.Context, asset, eventType string) pgx.Tx {
	l.t.Helper()
	gate, err := l.db.Begin(ctx)
	if err != nil {
		l.t.Fatal(err)
	}
	l.t.Cleanup(func() { _ = gate.Rollback(context.Background()) })
	if _, err := gate.Exec(ctx, `
		select id from bond_cashflows where asset_id = $1 and event_type = $2 for update
	`, asset, eventType); err != nil {
		l.t.Fatal(err)
	}
	return gate
}

// waitForBlocked returns once want sessions are queued behind the gate, directly
// or behind one another.
func (l *ledger) waitForBlocked(ctx context.Context, gate pgx.Tx, want int, results <-chan error) {
	l.t.Helper()
	for {
		var waiting int
		if err := l.db.QueryRow(ctx, `
			with recursive blocked(pid) as (
				select $1::int
				union
				select a.pid from pg_stat_activity a join blocked b on b.pid = any(pg_blocking_pids(a.pid))
			)
			select count(*) - 1 from blocked
		`, gate.Conn().PgConn().PID()).Scan(&waiting); err != nil {
			l.t.Fatal(err)
		}
		if waiting >= want {
			return
		}
		select {
		case err := <-results:
			l.t.Fatalf("a caller finished before the gate opened: %v", err)
		case <-time.After(10 * time.Millisecond):
		}
	}
}

// wantRedemption checks the ledger and the schedule agree: this many credits, all
// linked to a posted redemption, for this much in total, and no coupon touched.
func (l *ledger) wantRedemption(ctx context.Context, asset string, wantCredits int, wantMinor int64) {
	l.t.Helper()
	var credits, linked, postedCoupons int
	var total int64
	if err := l.db.QueryRow(ctx, `
		select count(t.id), count(b.id), coalesce(sum(t.amount), 0)::bigint,
		       (select count(*) from bond_cashflows where asset_id = $1 and event_type = 'coupon' and status <> 'projected')
		from transactions t
		left join bond_cashflows b
		  on b.posted_transaction_id = t.id and b.status = 'posted'
		 and b.event_type = 'principal_redemption' and b.net_amount_minor = t.amount
		where t.asset_id = $1 and t.entry_kind = 'bond_principal_redemption'
	`, asset).Scan(&credits, &linked, &total, &postedCoupons); err != nil {
		l.t.Fatal(err)
	}
	if credits != wantCredits || linked != wantCredits || total != wantMinor || postedCoupons != 0 {
		l.t.Fatalf("credits=%d linked=%d total=%d posted coupons=%d, want %d linked credits totalling %d and no coupons",
			credits, linked, total, postedCoupons, wantCredits, wantMinor)
	}
}

func (l *ledger) redemption(account string) store.ConfirmBondRedemptionInput {
	return store.ConfirmBondRedemptionInput{CashAccountID: account, AmountMinor: 12000, PaymentDate: "2020-01-06"}
}

func (l *ledger) confirm(asset string, input store.ConfirmBondRedemptionInput) *httptest.ResponseRecorder {
	l.t.Helper()
	return l.send("POST", "/v1/bonds/"+asset+"/redemption/confirm", "", input)
}

func TestViewingScreensNeverPostsAMaturedBond(t *testing.T) {
	l := newLedger(t)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	account := l.account("Settlement", "bank", 0)
	bond := l.maturedBond(ctx, "Bond", account)

	for range 2 {
		for _, path := range []string{"/v1/dashboard/summary", "/v1/dashboard/unified?currency=USD", "/v1/bonds/summary", "/v1/bonds/" + bond + "/projection"} {
			if response := l.send("GET", path, "", nil); response.Code != http.StatusOK {
				t.Fatalf("GET %s = %d: %s", path, response.Code, response.Body)
			}
		}
	}
	l.wantRedemption(ctx, bond, 0, 0)
	l.wantBalance(account, 0)

	// It is offered for confirmation instead, whatever currency is being read.
	var dashboard store.UnifiedDashboard
	if err := json.Unmarshal(l.send("GET", "/v1/dashboard/unified?currency=USD", "", nil).Body.Bytes(), &dashboard); err != nil {
		t.Fatal(err)
	}
	if len(dashboard.RedemptionsDue) != 1 || dashboard.RedemptionsDue[0].AssetID != bond || dashboard.RedemptionsDue[0].AmountMinor != 12000 {
		t.Fatalf("redemptions due = %+v, want the matured bond", dashboard.RedemptionsDue)
	}
}

func TestConfirmingARedemptionMovesPrincipalToTheChosenAccountWithoutChangingNetWorth(t *testing.T) {
	l := newLedger(t)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	scheduled, chosen := l.account("Scheduled", "bank", 0), l.account("Chosen", "mobile_money", 0)
	bond := l.maturedBond(ctx, "Bond", scheduled)
	dashboard := func() (result store.UnifiedDashboard) {
		if err := json.Unmarshal(l.send("GET", "/v1/dashboard/unified", "", nil).Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	before := dashboard()

	if response := l.confirm(bond, l.redemption(chosen)); response.Code != http.StatusCreated {
		t.Fatalf("confirm = %d: %s", response.Code, response.Body)
	}
	l.wantRedemption(ctx, bond, 1, 12000)
	l.wantBalance(chosen, 12000)
	l.wantBalance(scheduled, 0)

	after := dashboard()
	if before.NetWorth != 12000 || after.NetWorth != before.NetWorth || after.InvestmentValue != 0 {
		t.Errorf("net worth %d then %d with %d still invested, want 12000 throughout and nothing invested",
			before.NetWorth, after.NetWorth, after.InvestmentValue)
	}
	if after.Income != 0 || len(after.RedemptionsDue) != 0 {
		t.Errorf("income=%d due=%v, want neither", after.Income, after.RedemptionsDue)
	}
	var received string
	if err := l.db.QueryRow(ctx, `select transaction_date::text from transactions where asset_id = $1`, bond).Scan(&received); err != nil {
		t.Fatal(err)
	}
	if received != "2020-01-06" {
		t.Errorf("credited on %s, want the day it was received, not the maturity date", received)
	}

	if response := l.confirm(bond, l.redemption(chosen)); response.Code != http.StatusConflict {
		t.Errorf("second confirm = %d, want 409", response.Code)
	}
	l.wantRedemption(ctx, bond, 1, 12000)
}

func TestConcurrentRedemptionConfirmationsCreditPrincipalOnce(t *testing.T) {
	l := newLedger(t)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	account := l.account("Settlement", "bank", 0)
	bond := l.maturedBond(ctx, "Bond", account)
	bonds := store.NewBondStore(l.db)

	gate := l.holdCashflow(ctx, bond, "principal_redemption")
	results := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := bonds.ConfirmRedemption(ctx, l.userID, bond, l.redemption(account))
			results <- err
		}()
	}
	l.waitForBlocked(ctx, gate, 2, results)
	if err := gate.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	var confirmed, refused int
	for range 2 {
		switch err := <-results; {
		case err == nil:
			confirmed++
		case errors.Is(err, store.ErrConflict):
			refused++
		default:
			t.Fatal(err)
		}
	}
	if confirmed != 1 || refused != 1 {
		t.Errorf("confirmed=%d refused=%d, want one of each", confirmed, refused)
	}
	l.wantRedemption(ctx, bond, 1, 12000)
	l.wantBalance(account, 12000)
}

func TestRedemptionOverlappingAPurchaseIsRefusedUntilTheNewPrincipalIsSeen(t *testing.T) {
	l := newLedger(t)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	account := l.account("Settlement", "bank", 0)
	bond := l.maturedBond(ctx, "Bond", account)
	bonds := store.NewBondStore(l.db)

	// The purchase updates coupons before principal, so holding the coupon stops
	// it half-way, with the bond locked and the principal not yet raised.
	gate := l.holdCashflow(ctx, bond, "coupon")
	purchase, confirmation := make(chan error, 1), make(chan error, 1)
	go func() {
		_, err := bonds.AddPurchase(ctx, l.userID, bond, store.AddBondPurchaseInput{
			PrincipalMinor: 5000, PurchaseDate: "2019-01-01", HistoricalBackfill: true,
		})
		purchase <- err
	}()
	l.waitForBlocked(ctx, gate, 1, purchase)
	go func() {
		_, err := bonds.ConfirmRedemption(ctx, l.userID, bond, l.redemption(account))
		confirmation <- err
	}()
	l.waitForBlocked(ctx, gate, 2, confirmation)
	if err := gate.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if err := <-purchase; err != nil {
		t.Fatal(err)
	}
	var validation store.ValidationError
	if err := <-confirmation; !errors.As(err, &validation) {
		t.Fatalf("confirming the old amount returned %v, want a message asking to check it", err)
	}
	l.wantRedemption(ctx, bond, 0, 0)

	current := l.redemption(account)
	current.AmountMinor = 17000
	if response := l.confirm(bond, current); response.Code != http.StatusCreated {
		t.Fatalf("confirm = %d: %s", response.Code, response.Body)
	}
	l.wantRedemption(ctx, bond, 1, 17000)
}

func TestRedemptionThatCannotBeMarkedPostedLeavesNoCredit(t *testing.T) {
	l := newLedger(t)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	account := l.account("Settlement", "bank", 0)
	bond := l.maturedBond(ctx, "Bond", account)

	// Swallow the status update for this bond alone, so the credit is written and
	// the step after it changes no rows.
	if _, err := l.db.Exec(ctx, `
		create or replace function test_skip_update() returns trigger language plpgsql as 'begin return null; end';
		create trigger test_skip_update before update on bond_cashflows
		for each row when (old.asset_id = '`+bond+`') execute function test_skip_update();
	`); err != nil {
		t.Fatal(err)
	}
	dropTrigger := func() {
		if _, err := l.db.Exec(context.Background(), `drop function if exists test_skip_update cascade`); err != nil {
			t.Error(err)
		}
	}
	t.Cleanup(dropTrigger)

	if response := l.confirm(bond, l.redemption(account)); response.Code < 400 {
		t.Errorf("confirm = %d although the redemption was not marked", response.Code)
	}
	l.wantRedemption(ctx, bond, 0, 0)

	dropTrigger()
	if response := l.confirm(bond, l.redemption(account)); response.Code != http.StatusCreated {
		t.Fatalf("retry = %d: %s", response.Code, response.Body)
	}
	l.wantRedemption(ctx, bond, 1, 12000)
}

func TestRedemptionConfirmationRefusesWhatWouldMisstateTheMoney(t *testing.T) {
	l := newLedger(t)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	account := l.account("Settlement", "bank", 0)
	bond := l.maturedBond(ctx, "Bond", account)
	dollars := l.id(l.send("POST", "/v1/accounts", "", map[string]any{
		"name": "Dollars", "accountType": "bank", "accountClass": "asset", "currency": "USD", "openingBalanceMinor": 0,
	}), http.StatusCreated)
	stranger := newLedger(t)
	strangerAccount := stranger.account("Not yours", "bank", 0)

	for name, test := range map[string]struct {
		change func(*store.ConfirmBondRedemptionInput)
		want   int
	}{
		"before maturity":        {func(i *store.ConfirmBondRedemptionInput) { i.PaymentDate = "2019-12-31" }, http.StatusBadRequest},
		"in the future":          {func(i *store.ConfirmBondRedemptionInput) { i.PaymentDate = "2999-01-01" }, http.StatusBadRequest},
		"no date":                {func(i *store.ConfirmBondRedemptionInput) { i.PaymentDate = "" }, http.StatusBadRequest},
		"a different amount":     {func(i *store.ConfirmBondRedemptionInput) { i.AmountMinor = 11999 }, http.StatusBadRequest},
		"no account":             {func(i *store.ConfirmBondRedemptionInput) { i.CashAccountID = "" }, http.StatusBadRequest},
		"another currency":       {func(i *store.ConfirmBondRedemptionInput) { i.CashAccountID = dollars }, http.StatusBadRequest},
		"someone else's account": {func(i *store.ConfirmBondRedemptionInput) { i.CashAccountID = strangerAccount }, http.StatusNotFound},
		"vanishing principal":    {func(i *store.ConfirmBondRedemptionInput) { i.HistoricalBackfill = true }, http.StatusBadRequest},
	} {
		input := l.redemption(account)
		test.change(&input)
		if response := l.confirm(bond, input); response.Code != test.want {
			t.Errorf("%s: confirm = %d, want %d: %s", name, response.Code, test.want, response.Body)
		}
	}
	if response := stranger.confirm(bond, stranger.redemption(strangerAccount)); response.Code != http.StatusNotFound {
		t.Errorf("someone else's bond: confirm = %d, want 404", response.Code)
	}
	l.wantRedemption(ctx, bond, 0, 0)
}

func TestABondWithoutAnAccountCanBeClosedAsHistoryOrPaidIntoOne(t *testing.T) {
	l := newLedger(t)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	account := l.account("Settlement", "bank", 0)

	history := l.maturedBond(ctx, "History", "")
	input := l.redemption("")
	input.HistoricalBackfill = true
	if response := l.confirm(history, input); response.Code != http.StatusCreated {
		t.Fatalf("historical confirm = %d: %s", response.Code, response.Body)
	}
	l.wantRedemption(ctx, history, 0, 0)
	if response := l.confirm(history, input); response.Code != http.StatusConflict {
		t.Errorf("second historical confirm = %d, want 409", response.Code)
	}

	paid := l.maturedBond(ctx, "Paid", "")
	if response := l.confirm(paid, l.redemption(account)); response.Code != http.StatusCreated {
		t.Fatalf("confirm = %d: %s", response.Code, response.Body)
	}
	l.wantRedemption(ctx, paid, 1, 12000)
	l.wantBalance(account, 12000)
}

func TestABondToppedUpFromATrackedAccountCannotBeClosedAsHistory(t *testing.T) {
	l := newLedger(t)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	account := l.account("Bank", "bank", 100000)
	bond := l.maturedBond(ctx, "Topped up", "")
	canClose := func() bool {
		var projection struct {
			CanCloseAsHistory bool `json:"canCloseAsHistory"`
		}
		if err := json.Unmarshal(l.send("GET", "/v1/bonds/"+bond+"/projection", "", nil).Body.Bytes(), &projection); err != nil {
			t.Fatal(err)
		}
		return projection.CanCloseAsHistory
	}
	if !canClose() {
		t.Error("a bond bought before tracking cannot be closed as history")
	}

	// The bond still names no account, but K50.00 of it left one we track.
	if _, err := store.NewBondStore(l.db).AddPurchase(ctx, l.userID, bond, store.AddBondPurchaseInput{
		CashAccountID: account, PrincipalMinor: 5000, PurchaseDate: "2019-01-01",
	}); err != nil {
		t.Fatal(err)
	}
	if canClose() {
		t.Error("closing as history is still offered after a purchase from a tracked account")
	}
	input := l.redemption("")
	input.AmountMinor, input.HistoricalBackfill = 17000, true
	if response := l.confirm(bond, input); response.Code != http.StatusBadRequest {
		t.Errorf("historical confirm = %d, want 400: %s", response.Code, response.Body)
	}

	input = l.redemption(account)
	input.AmountMinor = 17000
	if response := l.confirm(bond, input); response.Code != http.StatusCreated {
		t.Fatalf("confirm = %d: %s", response.Code, response.Body)
	}
	l.wantBalance(account, 100000-5000+17000)
}

func TestTheDashboardDayTurnsOverAtLusakaMidnight(t *testing.T) {
	justAfterMidnight := time.Date(2020, 1, 6, 22, 30, 0, 0, time.UTC)
	if got := dashboardAsOf(justAfterMidnight).Format("2006-01-02"); got != "2020-01-07" {
		t.Errorf("dashboard date = %s, want the date in Lusaka, or money confirmed today shows nowhere", got)
	}
}
