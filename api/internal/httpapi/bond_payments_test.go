package httpapi

import (
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

func (l *ledger) newBond(extra fields) store.BondPosition {
	l.t.Helper()
	body := fields{"symbol": "ZM1000007659", "currency": "ZMW", "principalMinor": 1000000, "couponAmountMinor": 115371,
		"couponFrequencyPerYear": 2, "issueDate": "2027-01-04", "maturityDate": "2042-01-04"}
	for key, value := range extra {
		body[key] = value
	}
	return answer[store.BondPosition](l, l.send("POST", "/v1/bonds", "", body), http.StatusCreated)
}

func TestABondNeedsOnlyItsCodeItsCouponAndItsDates(t *testing.T) {
	l := newLedger(t)
	bond := l.newBond(fields{"cashAccountId": l.account("Bank", "bank", 5000000)})
	if bond.Name != "ZM1000007659" || bond.CouponRateBps != 2307 {
		t.Errorf("bond: %+v", bond)
	}
	projection := answer[store.BondProjection](l, l.send("GET", "/v1/bonds/"+bond.AssetID+"/projection", "", nil), http.StatusOK)
	if len(projection.Cashflows) != 31 || projection.TotalReinvestedMinor != 0 {
		t.Errorf("%d payments, %d of it reinvested by itself", len(projection.Cashflows), projection.TotalReinvestedMinor)
	}
	// Worked back from 23.07% it would be 115350.
	if got := projection.Cashflows[0].GrossAmountMinor; got != 115371 {
		t.Errorf("the coupon typed as 1153.71 became %d", got)
	}
}

func TestACouponAsLargeAsTheBondIsRefused(t *testing.T) {
	l := newLedger(t)
	body := fields{"symbol": "ZM1", "currency": "ZMW", "cashAccountId": l.account("Bank", "bank", 5000000), "principalMinor": 1000000,
		"couponAmountMinor": 1000000, "couponFrequencyPerYear": 2, "issueDate": "2027-01-04", "maturityDate": "2042-01-04"}
	if response := l.send("POST", "/v1/bonds", "", body); response.Code != http.StatusBadRequest {
		t.Errorf("%d %s", response.Code, response.Body)
	}
}

func TestBondPaymentsAreWhatIsDueAndThenTheNextOne(t *testing.T) {
	l := newLedger(t)
	today := dashboardAsOf(time.Now())
	account := l.account("Bank", "bank", 5000000)
	day := func(months int) string { return today.AddDate(0, months, -3).Format(time.DateOnly) }
	// Monthly, so the coupons so far were due about two months, one month and days ago.
	bond := l.newBond(fields{"cashAccountId": account, "couponFrequencyPerYear": 12, "issueDate": day(-3), "maturityDate": day(9)})

	payments := answer[[]store.BondPayment](l, l.send("GET", "/v1/bonds/payments", "", nil), http.StatusOK)
	due := 0
	for _, payment := range payments {
		if payment.Due {
			due++
		}
	}
	if len(payments) != due+1 || payments[len(payments)-1].Due || due < 2 {
		t.Fatalf("payments: %+v", payments)
	}
	// Only what fell due in the last month is worth a line on Today.
	dashboard := answer[store.UnifiedDashboard](l, l.send("GET", "/v1/dashboard/unified", "", nil), http.StatusOK)
	if dashboard.BondPaymentsDue != 1 {
		t.Errorf("Today counts %d", dashboard.BondPaymentsDue)
	}

	confirm := fields{"cashAccountId": account, "grossAmountMinor": 115371, "taxAmountMinor": 17306, "paymentDate": payments[0].ScheduledDate, "destination": "cash"}
	if response := l.send("POST", "/v1/bonds/"+bond.AssetID+"/cashflows/"+payments[0].ID+"/confirm", "", confirm); response.Code >= 300 {
		t.Fatal(response.Code, response.Body)
	}
	if after := answer[[]store.BondPayment](l, l.send("GET", "/v1/bonds/payments", "", nil), http.StatusOK); len(after) != len(payments)-1 {
		t.Errorf("confirmed, and still there: %+v", after)
	}
	if other := newLedger(t); len(answer[[]store.BondPayment](other, other.send("GET", "/v1/bonds/payments", "", nil), http.StatusOK)) != 0 {
		t.Error("someone else can see them")
	}
}

func TestTheSameBondBoughtAgainIsAddedToTheOneHeld(t *testing.T) {
	l := newLedger(t)
	account := l.account("Bank", "bank", 5000000)
	bond := l.newBond(fields{"cashAccountId": account, "issueDate": "2026-01-10", "maturityDate": "2031-01-10"})

	again := fields{"symbol": "ZM1000007659", "currency": "ZMW", "cashAccountId": account, "principalMinor": 1000000, "couponAmountMinor": 115371,
		"issueDate": "2026-02-10", "maturityDate": "2031-01-10"}
	if response := l.send("POST", "/v1/bonds", "", again); response.Code != http.StatusConflict {
		t.Errorf("a second bond with the same code: %d %s", response.Code, response.Body)
	}

	path := "/v1/bonds/" + bond.AssetID
	for _, purchase := range []fields{
		{"principalMinor": 1000000, "purchaseDate": "2026-02-10", "purchaseFeeMinor": 500, "cashAccountId": account},
		// After the July coupon, which it can no longer share in.
		{"principalMinor": 500000, "purchaseDate": "2026-08-10", "cashAccountId": account},
	} {
		if response := l.send("POST", path+"/purchases", "", purchase); response.Code >= 300 {
			t.Fatal(response.Code, response.Body)
		}
	}

	projection := answer[store.BondProjection](l, l.send("GET", path+"/projection", "", nil), http.StatusOK)
	if projection.Bond.PrincipalMinor != 2500000 || len(projection.Cashflows) != 11 {
		t.Errorf("principal %d, %d payments", projection.Bond.PrincipalMinor, len(projection.Cashflows))
	}
	// Twice and then two and a half times what was typed, to the ngwee.
	if july, january := projection.Cashflows[0].GrossAmountMinor, projection.Cashflows[1].GrossAmountMinor; july != 230742 || january != 288428 {
		t.Errorf("coupons: July %d, January %d", july, january)
	}
	want := []store.BondPurchase{{Date: "2026-08-10", AmountMinor: 500000}, {Date: "2026-02-10", AmountMinor: 1000000}, {Date: "2026-01-10", AmountMinor: 1000000}}
	if !slices.Equal(projection.Purchases, want) {
		t.Errorf("purchases: %+v", projection.Purchases)
	}
}
