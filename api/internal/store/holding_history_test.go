package store

import (
	"testing"
	"time"
)

func on(day string) moment { return onAt(day, 0) }

func onAt(day string, hour int) moment {
	return moment{day: day, recorded: time.Date(2026, 1, 1, hour, 0, 0, 0, time.UTC)}
}

func TestAnInvestmentKeepsItsPastValue(t *testing.T) {
	// 100 shares for 1,000 in January and 100 for 3,000 in March; 150 sold in May.
	traded := HoldingHistory{
		AssetClass: "stock",
		lots:       []heldLot{{on("2026-01-10"), 100, 0, 1_000}, {on("2026-03-10"), 100, 50, 3_000}},
		sales:      []datedQuantity{{on("2026-05-10"), 150}},
	}
	valued := traded
	valued.valuations = []datedAmount{{on("2026-02-01"), 1_200}, {on("2026-04-01"), 5_000}}
	soldOut := HoldingHistory{
		AssetClass: "stock",
		lots:       []heldLot{{on("2026-01-10"), 10, 0, 1_000}},
		sales:      []datedQuantity{{on("2026-05-10"), 4}, {on("2026-06-10"), 6}},
		valuations: []datedAmount{{on("2026-04-01"), 2_000}},
	}
	sameDay := HoldingHistory{
		AssetClass: "stock",
		lots:       []heldLot{{on("2026-01-10"), 10, 5, 1_000}},
		sales:      []datedQuantity{{onAt("2026-05-10", 12), 5}},
	}
	valuedFirst, valuedAfter := sameDay, sameDay
	valuedFirst.valuations = []datedAmount{{onAt("2026-05-10", 9), 2_000}}
	valuedAfter.valuations = []datedAmount{{onAt("2026-05-10", 15), 1_000}}
	bond := HoldingHistory{
		AssetClass: "bond", principalMinor: 15_000, redeemedOn: "2026-06-02",
		bondPurchases: []datedAmount{{on("2026-01-10"), 10_000}, {on("2026-03-10"), 5_000}},
	}
	valuedBond := bond
	valuedBond.valuations = []datedAmount{{on("2026-02-01"), 11_000}}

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
		"valued without its purchases being recorded": {HoldingHistory{AssetClass: "other", valuations: []datedAmount{{on("2026-02-01"), 700}}}, "2026-03-01", 700},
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
