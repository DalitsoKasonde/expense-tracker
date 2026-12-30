package httpapi

import (
	"net/http"
	"strings"
	"testing"

	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

func (l *ledger) bills() []store.Bill {
	l.t.Helper()
	return answer[struct{ Bills []store.Bill }](l, l.send("GET", "/v1/bills", "", nil), http.StatusOK).Bills
}

func rent(account string) fields {
	return fields{"name": "Rent", "amountMinor": 350000, "currency": "ZMW", "accountId": account, "frequency": "monthly", "nextDue": "2027-01-01"}
}

func paying(account, bill, due string, amount, fee int64) map[string]any {
	entry := spending(account, amount, fee)
	entry["billId"], entry["billDueDate"] = bill, due
	return entry
}

func TestPayingABillIsAnEntryAndMovesItOn(t *testing.T) {
	l := newLedger(t)
	l.on("2026-12-30")
	wallet := l.account("Wallet", "mobile_money", 1000000)
	id := l.plan("bills", rent(wallet))
	if today := answer[store.Today](l, l.send("GET", "/v1/today", "", nil), http.StatusOK); len(today.Bills) != 1 || today.Bills[0].NextDue != "2027-01-01" {
		t.Fatalf("Today has %+v", today.Bills)
	}

	entry := l.id(l.send("POST", "/v1/transactions", "k1", paying(wallet, id, "2027-01-01", 350000, 1500)), http.StatusCreated)
	l.wantBalance(wallet, 1000000-351500)
	if bill := l.bills()[0]; bill.NextDue != "2027-02-01" || bill.LastPaidOn == nil {
		t.Errorf("after paying: %+v", bill)
	}
	if today := answer[store.Today](l, l.send("GET", "/v1/today", "", nil), http.StatusOK); len(today.Bills) != 0 {
		t.Errorf("Today still has %+v", today.Bills)
	}
	// The same payment sent again is the same payment. Another one is refused
	// whole, fee and all.
	if again := l.id(l.send("POST", "/v1/transactions", "k1", paying(wallet, id, "2027-01-01", 350000, 1500)), http.StatusCreated); again != entry {
		t.Error("sent again, it was recorded twice")
	}
	if response := l.send("POST", "/v1/transactions", "k2", paying(wallet, id, "2027-01-01", 350000, 1500)); response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), "already recorded as paid") {
		t.Errorf("paid twice: %d %s", response.Code, response.Body)
	}
	l.wantBalance(wallet, 1000000-351500)

	if response := l.send("DELETE", "/v1/transactions/"+entry, "", nil); response.Code != http.StatusNoContent {
		t.Fatal(response.Code, response.Body)
	}
	if bill := l.bills()[0]; bill.NextDue != "2027-01-01" || bill.LastPaidOn != nil {
		t.Errorf("its entry deleted, the bill is still paid: %+v", bill)
	}
	l.id(l.send("POST", "/v1/transactions", "k3", paying(wallet, id, "2027-01-01", 340000, 0)), http.StatusCreated)
	if bill := l.bills()[0]; bill.NextDue != "2027-02-01" {
		t.Errorf("it could not be paid again: %+v", bill)
	}
}

func TestMoneySpentOnABillThatIsGoneIsStillRecorded(t *testing.T) {
	l := newLedger(t)
	l.on("2026-12-30")
	wallet := l.account("Wallet", "mobile_money", 1000000)
	moved, gone := l.plan("bills", rent(wallet)), l.plan("bills", rent(wallet))
	if response := l.send("DELETE", "/v1/bills/"+gone, "", nil); response.Code != http.StatusNoContent {
		t.Fatal(response.Code, response.Body)
	}
	for _, entry := range []map[string]any{paying(wallet, gone, "2027-01-01", 1000, 0), paying(wallet, moved, "2027-01-02", 1000, 0), paying(wallet, "nonsense", "soon", 1000, 0)} {
		l.id(l.send("POST", "/v1/transactions", "", entry), http.StatusCreated)
	}
	l.wantBalance(wallet, 997000)
	if bill := l.bills()[0]; bill.NextDue != "2027-01-01" {
		t.Errorf("paid by an entry for another day: %+v", bill)
	}
}

func TestADueDateCanBeSkippedAndTakenBack(t *testing.T) {
	l := newLedger(t)
	l.on("2026-12-30")
	id := l.plan("bills", rent(l.account("Wallet", "mobile_money", 0)))
	skip := func(date string, skipped bool, want int) store.Bill {
		t.Helper()
		response := l.send("POST", "/v1/bills/"+id+"/skip", "", fields{"date": date, "skipped": skipped})
		if want != http.StatusOK {
			if response.Code != want {
				t.Errorf("%s: %d %s", date, response.Code, response.Body)
			}
			return store.Bill{}
		}
		return answer[store.Bill](l, response, want)
	}
	if bill := skip("2027-01-01", true, http.StatusOK); bill.NextDue != "2027-02-01" {
		t.Errorf("skipped: %+v", bill)
	}
	// January's last week ends on the 31st, so nothing else is on it.
	if found := l.calendar("2027-01").Bills; len(found) != 0 {
		t.Errorf("the calendar has %+v", found)
	}
	if bill := skip("2027-01-01", false, http.StatusOK); bill.NextDue != "2027-01-01" {
		t.Errorf("taken back: %+v", bill)
	}
	skip("2027-01-02", true, http.StatusBadRequest)
	skip("soon", true, http.StatusBadRequest)
}

func TestChangingWhenABillIsDueKeepsWhatWasPaid(t *testing.T) {
	l := newLedger(t)
	l.on("2027-01-10")
	wallet := l.account("Wallet", "mobile_money", 1000000)
	id := l.plan("bills", rent(wallet))
	l.id(l.send("POST", "/v1/transactions", "", paying(wallet, id, "2027-01-01", 345000, 0)), http.StatusCreated)
	bill := answer[store.Bill](l, l.send("PATCH", "/v1/bills/"+id, "", fields{"nextDue": "2027-01-28", "amountMinor": 0}), http.StatusOK)
	if bill.NextDue != "2027-01-28" || bill.AmountMinor != nil || bill.Name != "Rent" {
		t.Errorf("changed to %+v", bill)
	}
	found := l.calendar("2027-01").Bills
	if len(found) != 2 || !found[0].Paid || found[0].Day != "2027-01-01" || *found[0].AmountMinor != 345000 || found[1].Paid || found[1].Day != "2027-01-28" {
		t.Errorf("the calendar has %+v", found)
	}
	// Only its name: the dates stay as they were.
	if bill = answer[store.Bill](l, l.send("PATCH", "/v1/bills/"+id, "", fields{"name": "House rent"}), http.StatusOK); bill.NextDue != "2027-01-28" || bill.Name != "House rent" {
		t.Errorf("renamed to %+v", bill)
	}
}

func TestABillBelongsToOnePersonAndTakesItsAccountsCurrency(t *testing.T) {
	l, other := newLedger(t), newLedger(t)
	l.on("2026-12-30")
	other.on("2026-12-30")
	dollars := l.id(l.send("POST", "/v1/accounts", "", fields{"name": "Dollars", "accountType": "bank", "accountClass": "asset", "currency": "USD"}), http.StatusCreated)
	id := l.plan("bills", rent(dollars))
	if bill := l.bills()[0]; bill.Currency != "USD" {
		t.Errorf("paid from a dollar account in %s", bill.Currency)
	}
	for _, response := range []int{
		other.send("PATCH", "/v1/bills/"+id, "", fields{"name": "Mine"}).Code,
		other.send("DELETE", "/v1/bills/"+id, "", nil).Code,
		other.send("POST", "/v1/bills/"+id+"/skip", "", fields{"date": "2027-01-01", "skipped": true}).Code,
	} {
		if response != http.StatusNotFound {
			t.Errorf("someone else's bill answered %d", response)
		}
	}
	if response := other.send("POST", "/v1/bills", "", rent(dollars)); response.Code != http.StatusBadRequest {
		t.Errorf("a bill from someone else's account: %d", response.Code)
	}
	wallet := other.account("Wallet", "mobile_money", 10000)
	other.id(other.send("POST", "/v1/transactions", "", paying(wallet, id, "2027-01-01", 1000, 0)), http.StatusCreated)
	if bill := l.bills()[0]; bill.NextDue != "2027-01-01" || len(other.bills()) != 0 {
		t.Errorf("someone else paid it: %+v", bill)
	}
}

func TestABillThatCannotBeSavedSaysWhy(t *testing.T) {
	l := newLedger(t)
	l.on("2026-12-30")
	for want, change := range map[string]fields{
		"name is required":        {"name": " "},
		"above zero":              {"amountMinor": -1},
		"frequency must be":       {"frequency": "daily"},
		"last three months":       {"nextDue": "2026-01-01"},
		"written as":              {"nextDue": "soon"},
		"account no longer":       {"accountId": "00000000-0000-0000-0000-000000000000"},
		"category no longer":      {"categoryId": "00000000-0000-0000-0000-000000000000"},
		"currency must be a 3-le": {"currency": "KWACHA"},
	} {
		bill := rent("")
		for name, value := range change {
			bill[name] = value
		}
		if response := l.send("POST", "/v1/bills", "", bill); response.Code != http.StatusBadRequest || !strings.Contains(response.Body.String(), want) {
			t.Errorf("%v: %d %s", change, response.Code, response.Body)
		}
	}
}
