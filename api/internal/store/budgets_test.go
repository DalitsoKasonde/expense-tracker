package store

import "testing"

func category(id, parent string) Category {
	one := Category{ID: id, Name: id, CategoryGroup: "expense"}
	if parent != "" {
		one.ParentID = &parent
	}
	return one
}

func (b Budget) choice(id string) BudgetChoice {
	for _, one := range b.Choices {
		if one.CategoryID == id {
			return one
		}
	}
	return BudgetChoice{}
}

func TestSpendingComesOutOfTheNearestBudgetAboveItAndOnlyOnce(t *testing.T) {
	budget := budgetParts{
		month:      "2027-01",
		categories: []Category{category("food", ""), category("groceries", "food"), category("snacks", "groceries"), category("lunch", "food"), category("gifts", "")},
		amounts:    []budgetAmount{{CategoryID: "food", AmountMinor: 1000}, {CategoryID: "groceries", AmountMinor: 5000}, {CategoryID: "gifts", AmountMinor: 0}},
		spending: []budgetSpending{
			{"food", "2027-01", 100}, {"lunch", "2027-01", 200}, {"groceries", "2027-01", 1000}, {"snacks", "2027-01", 4001}, {"gifts", "2027-01", 30}, {"", "2027-01", 7},
			{"lunch", "2026-12", 99999},
		},
	}.build()
	if len(budget.Categories) != 2 || budget.Categories[0].Name != "groceries" || budget.Categories[0].SpentMinor != 5001 || budget.Categories[1].SpentMinor != 300 {
		t.Errorf("categories: %+v", budget.Categories)
	}
	// Removed, a budget is not one of nothing.
	if budget.BudgetedMinor != 6000 || budget.SpentMinor != 5301 || budget.OtherSpentMinor != 37 {
		t.Errorf("budgeted %d, spent %d, other %d", budget.BudgetedMinor, budget.SpentMinor, budget.OtherSpentMinor)
	}
	if id := budget.choice("snacks").BudgetID; id == nil || *id != "groceries" {
		t.Errorf("snacks come out of %v", id)
	}
	if id := budget.choice("gifts").BudgetID; id != nil {
		t.Errorf("gifts come out of %v", *id)
	}
}

func TestWhatIsUsualIsAMonthsShareInWholeKwacha(t *testing.T) {
	parts := budgetParts{
		month:      "2027-01",
		categories: []Category{category("food", ""), category("lunch", "food")},
		spending:   []budgetSpending{{"food", "2026-11", 10000}, {"lunch", "2026-12", 20001}, {"food", "2027-01", 900000}},
		monthsKept: 2,
	}
	budget := parts.build()
	if food := budget.choice("food"); food.OwnUsualMinor != 5000 || food.UsualMinor != 15100 {
		t.Errorf("food: %+v", food)
	}
	// With a budget of its own, lunch is no longer something food has to cover.
	parts.amounts = []budgetAmount{{CategoryID: "lunch", AmountMinor: 1}}
	if food := parts.build().choice("food"); food.UsualMinor != 5000 {
		t.Errorf("food beside a lunch budget: %+v", food)
	}
	parts.monthsKept = 0
	if food := parts.build().choice("food"); food.UsualMinor != 0 {
		t.Errorf("nothing to go by: %+v", food)
	}
}

func TestParentsInACircleEnd(t *testing.T) {
	budget := budgetParts{month: "2027-01", categories: []Category{category("a", "b"), category("b", "a")}, spending: []budgetSpending{{"a", "2027-01", 5}}}.build()
	if budget.OtherSpentMinor != 5 {
		t.Errorf("%+v", budget)
	}
}
