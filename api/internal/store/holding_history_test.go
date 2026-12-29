package store

import (
	"cmp"
	"math/rand/v2"
	"slices"
	"testing"
	"time"
)

func on(day string) moment { return onAt(day, 0) }

func onAt(day string, hour int) moment {
	return moment{day: day, recorded: time.Date(2026, 1, 1, hour, 0, 0, 0, time.UTC)}
}

func byHand(at moment, amountMinor int64) valuation {
	return valuation{datedAmount: datedAmount{at, amountMinor}}
}

// recordedOn is for something dated one day but entered on another.
func recordedOn(day, entered string) moment {
	recorded, err := time.Parse(time.DateOnly, entered)
	if err != nil {
		panic(err)
	}
	return moment{day: day, recorded: recorded}
}

// 100 shares bought at 100 each in January, and what happened around a valuation
// at 150 each.
func TestAValuationCoversWhatItKnewAbout(t *testing.T) {
	first := heldLot{recordedOn("2026-01-10", "2026-01-10"), 100, 100, 10_000}
	half := first
	half.remaining = 50
	market := func(amountMinor int64) []valuation {
		return []valuation{{datedAmount{recordedOn("2026-03-06", "2026-03-09"), amountMinor}, true}}
	}
	manual := []valuation{byHand(recordedOn("2026-03-06", "2026-03-09"), 15_000)}

	for name, test := range map[string]struct {
		holding HoldingHistory
		day     string
		want    int64
	}{
		// Bought or sold on Monday, then priced with Friday's market price.
		"priced after buying more": {HoldingHistory{
			lots:       []heldLot{first, {recordedOn("2026-03-09", "2026-03-09"), 100, 100, 15_000}},
			valuations: market(30_000),
		}, "2026-03-09", 30_000},
		"that price on Friday itself": {HoldingHistory{
			lots:       []heldLot{first, {recordedOn("2026-03-09", "2026-03-09"), 100, 100, 15_000}},
			valuations: market(30_000),
		}, "2026-03-06", 15_000},
		"priced after selling half": {HoldingHistory{
			lots: []heldLot{half}, sales: []datedQuantity{{recordedOn("2026-03-09", "2026-03-09"), 50}},
			valuations: market(7_500),
		}, "2026-03-09", 7_500},
		"that price, before the sale": {HoldingHistory{
			lots: []heldLot{half}, sales: []datedQuantity{{recordedOn("2026-03-09", "2026-03-09"), 50}},
			valuations: market(7_500),
		}, "2026-03-08", 15_000},
		"bought after it was priced": {HoldingHistory{
			lots:       []heldLot{first, {recordedOn("2026-03-10", "2026-03-10"), 100, 100, 16_000}},
			valuations: market(15_000),
		}, "2026-03-10", 31_000},
		// Entered in April, for a day before the valuation.
		"an earlier sale entered later": {HoldingHistory{
			lots: []heldLot{half}, sales: []datedQuantity{{recordedOn("2026-02-01", "2026-04-01"), 50}},
			valuations: manual,
		}, "2026-04-02", 7_500},
		"an earlier purchase entered later": {HoldingHistory{
			lots:       []heldLot{first, {recordedOn("2026-02-01", "2026-04-01"), 100, 100, 12_000}},
			valuations: manual,
		}, "2026-04-02", 27_000},
		// Valued before any purchase was recorded.
		"its purchase filled in afterwards": {HoldingHistory{
			lots:       []heldLot{{recordedOn("2026-01-10", "2026-04-01"), 100, 100, 10_000}},
			valuations: manual,
		}, "2026-04-02", 15_000},
		"only a new purchase recorded": {HoldingHistory{
			lots:       []heldLot{{recordedOn("2026-04-01", "2026-04-01"), 100, 100, 10_000}},
			valuations: manual,
		}, "2026-04-02", 25_000},
		"valued again after everything was sold": {HoldingHistory{
			lots:       []heldLot{{on("2026-01-10"), 100, 0, 10_000}},
			sales:      []datedQuantity{{on("2026-02-10"), 100}},
			valuations: manual,
		}, "2026-03-09", 15_000},
		"and then the new purchase filled in": {HoldingHistory{
			lots:       []heldLot{{on("2026-01-10"), 100, 0, 10_000}, {recordedOn("2026-03-01", "2026-04-01"), 100, 100, 12_000}},
			sales:      []datedQuantity{{on("2026-02-10"), 100}},
			valuations: manual,
		}, "2026-04-02", 15_000},
		"its purchase filled in for the same day": {HoldingHistory{
			lots:       []heldLot{{recordedOn("2026-03-06", "2026-04-01"), 100, 100, 10_000}},
			valuations: manual,
		}, "2026-04-02", 15_000},
		"two valuations for one day, the later counts": {HoldingHistory{
			lots: []heldLot{first},
			valuations: []valuation{
				{datedAmount{recordedOn("2026-03-06", "2026-03-07"), 14_000}, true}, byHand(recordedOn("2026-03-06", "2026-03-09"), 15_000),
			},
		}, "2026-03-09", 15_000},
		"a valued bond, before it was added to": {HoldingHistory{
			AssetClass: "bond", principalMinor: 15_000, valuations: manual,
			bondPurchases: []datedAmount{{on("2026-01-10"), 10_000}, {on("2026-05-10"), 5_000}},
		}, "2026-04-02", 15_000},
		"sales use the oldest shares first": {HoldingHistory{
			lots:  []heldLot{{on("2026-01-10"), 10, 0, 100}, {on("2026-02-10"), 10, 5, 900}},
			sales: []datedQuantity{{on("2026-03-10"), 5}, {on("2026-04-10"), 10}},
		}, "2026-03-10", 950},
	} {
		if got := test.holding.ValueOn(test.day); got != test.want {
			t.Errorf("%s: %d, want %d", name, got, test.want)
		}
	}
}

// Whatever was entered late or out of order, selling more now is about now.
func TestALaterSaleNeverChangesAnEarlierDay(t *testing.T) {
	random := rand.New(rand.NewPCG(1, 2))
	start := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	day := func(n int) string { return start.AddDate(0, 0, n).Format(time.DateOnly) }
	for round := range 3_000 {
		h := HoldingHistory{AssetClass: "stock"}
		held := 0.0
		// Takes from the oldest lot first, as recording a sale does.
		sell := func(at moment, quantity float64) {
			h.sales = append(h.sales, datedQuantity{at, quantity})
			held -= quantity
			for index := range h.lots {
				taken := min(quantity, h.lots[index].remaining)
				h.lots[index].remaining -= taken
				quantity -= taken
			}
		}
		for entered := 10; entered < 40; entered += 1 + random.IntN(5) {
			at := moment{day: day(entered - random.IntN(10)), recorded: start.AddDate(0, 0, entered)}
			switch amount := float64(1 + random.IntN(20)); {
			case random.IntN(4) == 0:
				h.valuations = append(h.valuations, valuation{datedAmount{at, int64(amount * 1_000)}, random.IntN(2) == 0})
			case held >= amount && random.IntN(2) == 0:
				sell(at, amount)
			default:
				h.lots = append(h.lots, heldLot{at, amount, amount, int64(amount * 100)})
				slices.SortStableFunc(h.lots, func(a, b heldLot) int {
					return cmp.Or(cmp.Compare(a.day, b.day), a.recorded.Compare(b.recorded))
				})
				held += amount
			}
		}
		if held == 0 {
			continue
		}
		slices.SortStableFunc(h.valuations, func(a, b valuation) int {
			return cmp.Or(cmp.Compare(a.day, b.day), a.recorded.Compare(b.recorded))
		})
		var before []int64
		for n := range 45 {
			before = append(before, h.ValueOn(day(n)))
		}
		sell(moment{day: day(45), recorded: start.AddDate(0, 0, 45)}, float64(1+random.IntN(int(held))))
		for n, want := range before {
			if got := h.ValueOn(day(n)); got != want {
				t.Fatalf("round %d: %s was %d and is now %d", round, day(n), want, got)
			}
		}
	}
}

func TestAnInvestmentKeepsItsPastValue(t *testing.T) {
	// 100 shares for 1,000 in January and 100 for 3,000 in March; 150 sold in May.
	traded := HoldingHistory{
		AssetClass: "stock",
		lots:       []heldLot{{on("2026-01-10"), 100, 0, 1_000}, {on("2026-03-10"), 100, 50, 3_000}},
		sales:      []datedQuantity{{on("2026-05-10"), 150}},
	}
	valued := traded
	valued.valuations = []valuation{byHand(on("2026-02-01"), 1_200), byHand(on("2026-04-01"), 5_000)}
	soldOut := HoldingHistory{
		AssetClass: "stock",
		lots:       []heldLot{{on("2026-01-10"), 10, 0, 1_000}},
		sales:      []datedQuantity{{on("2026-05-10"), 4}, {on("2026-06-10"), 6}},
		valuations: []valuation{byHand(on("2026-04-01"), 2_000)},
	}
	sameDay := HoldingHistory{
		AssetClass: "stock",
		lots:       []heldLot{{on("2026-01-10"), 10, 5, 1_000}},
		sales:      []datedQuantity{{onAt("2026-05-10", 12), 5}},
	}
	valuedFirst, valuedAfter := sameDay, sameDay
	valuedFirst.valuations = []valuation{byHand(onAt("2026-05-10", 9), 2_000)}
	valuedAfter.valuations = []valuation{byHand(onAt("2026-05-10", 15), 1_000)}
	bond := HoldingHistory{
		AssetClass: "bond", principalMinor: 15_000, redeemedOn: "2026-06-02",
		bondPurchases: []datedAmount{{on("2026-01-10"), 10_000}, {on("2026-03-10"), 5_000}},
	}
	valuedBond := bond
	valuedBond.valuations = []valuation{byHand(on("2026-02-01"), 11_000)}

	for name, test := range map[string]struct {
		holding HoldingHistory
		day     string
		want    int64
	}{
		"before buying anything":                    {traded, "2026-01-09", 0},
		"a later purchase is not counted early":     {traded, "2026-02-28", 1_000},
		"a later sale does not shrink the past":     {traded, "2026-04-30", 4_000},
		"after the sale, what is left at cost":      {traded, "2026-05-10", 1_500},
		"a valuation, before anything else happens": {valued, "2026-02-28", 1_200},
		"bought since the valuation, so at cost":    {valued, "2026-03-31", 4_200},
		"a sale takes its share of the valuation":   {valued, "2026-05-31", 1_250},
		"partly sold": {soldOut, "2026-05-31", 1_200},
		"sold out is worth nothing, whatever was it":  {soldOut, "2026-06-10", 0},
		"valued in the morning, half sold later":      {valuedFirst, "2026-05-10", 1_000},
		"half sold, then the rest valued":             {valuedAfter, "2026-05-10", 1_000},
		"valued without its purchases being recorded": {HoldingHistory{AssetClass: "other", valuations: []valuation{byHand(on("2026-02-01"), 700)}}, "2026-03-01", 700},
		"a bond with no purchase entry, before issue": {HoldingHistory{AssetClass: "bond", principalMinor: 12_000, issuedOn: "2026-03-01"}, "2026-02-28", 0},
		"a bond with no purchase entry, from issue":   {HoldingHistory{AssetClass: "bond", principalMinor: 12_000, issuedOn: "2026-03-01"}, "2026-03-01", 12_000},
		"a bond before it was bought":                 {bond, "2026-01-09", 0},
		"a bond before it was added to":               {bond, "2026-02-28", 10_000},
		"a bond held in full":                         {bond, "2026-06-01", 15_000},
		"a repaid bond":                               {bond, "2026-06-02", 0},
		"a valued bond, added to since":               {valuedBond, "2026-04-01", 16_000},
		"a valued bond, repaid":                       {valuedBond, "2026-07-01", 0},
	} {
		if got := test.holding.ValueOn(test.day); got != test.want {
			t.Errorf("%s: %d, want %d", name, got, test.want)
		}
	}
}
