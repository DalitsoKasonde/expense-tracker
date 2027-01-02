package store

import (
	"fmt"
	"testing"
	"time"
)

const forecastDay = "2027-01-18"

func owed(name, startsOn string, amount int64) billSchedule {
	start, _ := time.Parse(time.DateOnly, startsOn)
	bill := billSchedule{Bill: Bill{Name: name, Currency: "ZMW", Frequency: "monthly"}, startsOn: start, settled: map[string]billPayment{}}
	if amount > 0 {
		bill.AmountMinor = &amount
	}
	return bill
}

func salary(startsOn string) ExpectedIncome {
	return ExpectedIncome{ID: "pay", Name: "Salary", AmountMinor: 1200000, Frequency: "monthly", StartsOn: startsOn}
}

func (f Forecast) on(day string) int64 {
	for _, one := range f.Days {
		if one.Day == day {
			return one.BalanceMinor
		}
	}
	return -1
}

func (f Forecast) list() string {
	text := ""
	for _, event := range f.Events {
		text += fmt.Sprintf("%s %s %d; ", event.Day[5:], event.Name, event.AmountMinor)
	}
	return text
}

func everyday(amount int64) *int64 { return &amount }

func TestAForecastAddsUpDayByDay(t *testing.T) {
	parts := forecastParts{date: forecastDay, startMinor: 520000, everydayMinor: everyday(12000),
		bills: []billSchedule{owed("Internet", "2027-01-20", 45000), owed("Rent", "2027-01-28", 350000)}, income: []ExpectedIncome{salary("2027-01-25")},
		bonds: []ForecastEvent{{Day: "2027-02-12", Kind: "bond", Name: "Bond", AmountMinor: 185000}}}
	forecast := parts.build()
	if len(forecast.Days) != 61 || forecast.Days[60].Day != "2027-03-19" {
		t.Fatalf("%d days, to %s", len(forecast.Days), forecast.Days[len(forecast.Days)-1].Day)
	}
	for day, want := range map[string]int64{"2027-01-18": 520000, "2027-01-19": 508000, "2027-01-20": 451000, "2027-01-24": 403000, "2027-01-25": 1591000, "2027-01-28": 1205000} {
		if got := forecast.on(day); got != want {
			t.Errorf("%s = %d, want %d", day, got, want)
		}
	}
	if forecast.Lowest != (ForecastDay{"2027-01-24", 403000}) || forecast.Short != nil {
		t.Errorf("lowest %+v, short %+v", forecast.Lowest, forecast.Short)
	}
}

func TestRunningShortSaysWhenUntilWhenAndWhatCouldWait(t *testing.T) {
	parts := forecastParts{date: forecastDay, startMinor: 210000, everydayMinor: everyday(12000), bills: []billSchedule{owed("School fees", "2027-01-22", 250000)}, income: []ExpectedIncome{salary("2027-01-25")}}
	short := parts.build().Short
	if short == nil || short.From != "2027-01-22" || short.Day != "2027-01-24" || short.ShortMinor != 112000 || *short.UntilDay != "2027-01-25" || *short.UntilName != "Salary" {
		t.Fatalf("short: %+v", short)
	}
	if short.Advice == nil || *short.Advice != (BillCanWait{"School fees", "2027-01-25", "Salary"}) {
		t.Errorf("advice: %+v", short.Advice)
	}
	// Waiting would not be enough, so it is not suggested.
	parts.bills = []billSchedule{owed("School fees", "2027-01-22", 2500000)}
	if short = parts.build().Short; short == nil || short.Advice != nil {
		t.Errorf("too large to help: %+v", short)
	}
	parts.income = nil
	if short = parts.build().Short; short == nil || short.UntilDay != nil || short.Day != "2027-03-19" {
		t.Errorf("with nothing coming: %+v", short)
	}
}

func TestPayThatCameEarlyOrLateIsCountedOnce(t *testing.T) {
	for name, test := range map[string]struct {
		date     string
		received []received
		want     string
	}{
		"early":                    {"2027-01-24", []received{{"2027-01-22", "Pay", 1180000}}, "02-25 Salary 1200000; 03-25 Salary 1200000; "},
		"on the day":               {"2027-01-25", []received{{"2027-01-25", "Pay", 1200000}}, "02-25 Salary 1200000; 03-25 Salary 1200000; "},
		"due today and not yet":    {"2027-01-25", nil, "01-25 Salary 1200000; 02-25 Salary 1200000; 03-25 Salary 1200000; "},
		"late":                     {"2027-01-28", nil, "01-28 Salary 1200000; 02-25 Salary 1200000; 03-25 Salary 1200000; "},
		"late, and then it came":   {"2027-01-30", []received{{"2027-01-29", "Pay", 1200000}}, "02-25 Salary 1200000; 03-25 Salary 1200000; "},
		"too late to count on":     {"2027-02-03", nil, "02-25 Salary 1200000; 03-25 Salary 1200000; "},
		"something else came":      {"2027-01-25", []received{{"2027-01-25", "Gift", 50000}}, "01-25 Salary 1200000; 02-25 Salary 1200000; 03-25 Salary 1200000; "},
		"last month's is not this": {"2027-01-20", []received{{"2026-12-24", "Pay", 1200000}}, "01-25 Salary 1200000; 02-25 Salary 1200000; "},
	} {
		forecast := forecastParts{date: test.date, income: []ExpectedIncome{salary("2026-11-25")}, received: test.received}.build()
		if got := forecast.list(); got != test.want {
			t.Errorf("%s: %s, want %s", name, got, test.want)
		}
	}
	late := forecastParts{date: "2027-01-28", income: []ExpectedIncome{salary("2026-11-25")}}.build()
	if due := late.Events[0].WasDue; due == nil || *due != "2027-01-25" {
		t.Errorf("late pay was due %v", due)
	}
}

func TestOneEntryCannotBeTwoIncomesArriving(t *testing.T) {
	rent := ExpectedIncome{Name: "Rent", AmountMinor: 1100000, Frequency: "monthly", StartsOn: "2027-01-25"}
	parts := forecastParts{date: "2027-01-25", income: []ExpectedIncome{salary("2027-01-25"), rent}, received: []received{{"2027-01-25", "Pay", 1200000}}}
	if got := parts.build().list(); got != "01-25 Rent 1100000; 02-25 Salary 1200000; 02-25 Rent 1100000; 03-25 Salary 1200000; 03-25 Rent 1100000; " {
		t.Error(got)
	}
}

func TestABillThatIsLateIsStillToPay(t *testing.T) {
	bill := owed("Rent", "2026-12-28", 350000)
	bill.settled["2027-01-28"] = billPayment{}
	parts := forecastParts{date: forecastDay, startMinor: 400000, bills: []billSchedule{bill}}
	forecast := parts.build()
	if got := forecast.list(); got != "01-18 Rent -350000; 02-28 Rent -350000; " || *forecast.Events[0].WasDue != "2026-12-28" || forecast.Days[0].BalanceMinor != 50000 {
		t.Errorf("%s %+v", got, forecast.Days[0])
	}
}

func TestABillThatChangesUsesWhatWasPaidLast(t *testing.T) {
	bill := owed("ZESCO", "2026-12-20", 0)
	if forecast := (forecastParts{date: forecastDay, bills: []billSchedule{bill}}).build(); len(forecast.Events) != 0 || len(forecast.UnknownBills) != 1 {
		t.Errorf("never paid: %+v", forecast.Events)
	}
	amount, kwacha := int64(38000), "ZMW"
	bill.settled["2026-12-20"] = billPayment{AmountMinor: &amount, Currency: &kwacha}
	events := forecastParts{date: forecastDay, bills: []billSchedule{bill}}.build().Events
	if len(events) != 2 || events[0].AmountMinor != -38000 || !events[0].Estimated {
		t.Errorf("paid before: %+v", events)
	}
}

func TestEverydaySpendingLeavesOutWhatLooksLikeABill(t *testing.T) {
	home := "home"
	rent := owed("Rent", "2027-01-28", 350000)
	rent.CategoryID = &home
	parts := forecastParts{date: forecastDay, bills: []billSchedule{rent}, spent: []spent{
		// Paid before the bill was set up, or without saying it was the bill.
		{"2026-11-28", "November", &home, 345000}, {"2026-12-28", " rent ", nil, 400000},
		{"2026-12-19", "Curtains", &home, 60000}, {"2027-01-10", "Food", nil, 30000},
	}}
	// From 28 November, which is 51 days.
	if got := parts.usualEveryday(); got != 90000/51 {
		t.Errorf("usual = %d, want %d", got, 90000/51)
	}
	if got := (forecastParts{date: forecastDay, spent: []spent{{"2027-01-17", "Food", nil, 7000}}}).usualEveryday(); got != 1000 {
		t.Errorf("after one day = %d, want 1000", got)
	}
	if got := (forecastParts{date: forecastDay}).usualEveryday(); got != 0 {
		t.Errorf("with no records = %d", got)
	}
}

func TestPaySeenThreeMonthsRunningIsAskedAboutOnce(t *testing.T) {
	pay := []received{{"2026-12-24", "December pay", 1210000}, {"2026-12-10", "Gift", 90000}, {"2026-11-25", "Pay", 1200000}, {"2026-10-26", "Pay", 1150000}}
	seen := forecastParts{date: forecastDay, received: pay}.build().Suggestion
	if seen == nil || *seen != (IncomeSeen{"December pay", 1210000, "2026-12-24", "2027-01-24"}) {
		t.Fatalf("seen: %+v", seen)
	}
	for name, parts := range map[string]forecastParts{
		"two months are not enough": {received: pay[:3]},
		"already expected":          {received: pay, income: []ExpectedIncome{salary("2027-01-25")}},
		"already declined":          {received: pay, declined: []int64{1200000}},
	} {
		parts.date = forecastDay
		if seen := parts.build().Suggestion; seen != nil {
			t.Errorf("%s: %+v", name, seen)
		}
	}
	if seen := (forecastParts{date: "2027-03-18", received: pay}).build().Suggestion; seen != nil {
		t.Errorf("stopped coming: %+v", seen)
	}
}

func TestPayOnTheLastDayOfTheMonthKeepsToIt(t *testing.T) {
	if got := fmt.Sprint(incomeDue(salary("2027-01-31"), forecastDay, "2027-04-01")); got != "[2027-01-31 2027-02-28 2027-03-31]" {
		t.Error(got)
	}
	bonus := salary("2027-01-31")
	bonus.Frequency = "once"
	if got := fmt.Sprint(incomeDue(bonus, forecastDay, "2027-04-01")); got != "[2027-01-31]" {
		t.Error(got)
	}
}
