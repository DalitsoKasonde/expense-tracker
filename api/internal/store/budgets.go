package store

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
)

// usualMonths is how many months before this one say what is usually spent.
const usualMonths = 3

type Budget struct {
	Date     string `json:"date"`
	Month    string `json:"month"`
	Currency string `json:"currency"`
	// These three are of the budgeted categories only.
	BudgetedMinor int64            `json:"budgetedMinor"`
	SpentMinor    int64            `json:"spentMinor"`
	BillsMinor    int64            `json:"billsMinor"`
	Categories    []BudgetCategory `json:"categories"`
	// What went to everything without a budget, and the bills still to come there.
	OtherSpentMinor int64 `json:"otherSpentMinor"`
	OtherBillsMinor int64 `json:"otherBillsMinor"`
	// Never added to the rest: there is no rate to add them at.
	OtherCurrencies []CurrencySpent `json:"otherCurrencies"`
	Choices         []BudgetChoice  `json:"choices"`
}

type BudgetCategory struct {
	CategoryID  string       `json:"categoryId"`
	Name        string       `json:"name"`
	AmountMinor int64        `json:"amountMinor"`
	SpentMinor  int64        `json:"spentMinor"`
	Essential   bool         `json:"essential"`
	Bills       []BudgetBill `json:"bills"`
}

// BudgetBill is a due date not dealt with yet.
type BudgetBill struct {
	Name        string `json:"name"`
	Day         string `json:"day"`
	AmountMinor *int64 `json:"amountMinor"`
}

type CurrencySpent struct {
	Currency   string `json:"currency"`
	SpentMinor int64  `json:"spentMinor"`
}

// BudgetChoice is a category that has a budget or could have one.
type BudgetChoice struct {
	CategoryID       string `json:"categoryId"`
	Name             string `json:"name"`
	HasSubcategories bool   `json:"hasSubcategories"`
	// The category whose budget its spending comes out of, if there is one.
	BudgetID *string `json:"budgetId"`
	// What a budget of its own would usually have to cover.
	UsualMinor int64 `json:"usualMinor"`
	// Leaving out its subcategories, so that these can be added up.
	OwnUsualMinor int64 `json:"ownUsualMinor"`
}

type BudgetAmountInput struct {
	CategoryID string `json:"categoryId"`
	// Zero removes the budget.
	AmountMinor int64 `json:"amountMinor"`
	// Left as it was when it is not sent.
	Essential *bool `json:"essential"`
}

type BudgetInput struct {
	// The one the amounts were typed in.
	Currency string              `json:"currency"`
	Amounts  []BudgetAmountInput `json:"amounts"`
}

type budgetAmount struct {
	CategoryID  string
	AmountMinor int64
	Essential   bool
}

type budgetSpending struct {
	CategoryID string
	Month      string
	Minor      int64
}

type budgetBill struct {
	BudgetBill
	CategoryID string
}

// budgetParts is everything a month's budget is worked out from, all of it in
// one currency.
type budgetParts struct {
	month      string
	categories []Category
	amounts    []budgetAmount
	// This month and the ones that say what is usual.
	spending []budgetSpending
	// How many of those the person was already keeping records in.
	monthsKept int64
	bills      []budgetBill
}

// build shares out the month's spending. Each entry comes out of the budget of
// its own category, or else the nearest category above it that has one, so that
// nothing is counted twice when both a category and its parent have a budget.
func (p budgetParts) build() Budget {
	parents, above := map[string]string{}, map[string]bool{}
	for _, category := range p.categories {
		if category.ParentID != nil {
			parents[category.ID] = *category.ParentID
			above[*category.ParentID] = true
		}
	}
	budget := Budget{Month: p.month, Categories: []BudgetCategory{}, Choices: []BudgetChoice{}}
	rows := map[string]*BudgetCategory{}
	for _, amount := range p.amounts {
		if amount.AmountMinor > 0 {
			rows[amount.CategoryID] = &BudgetCategory{CategoryID: amount.CategoryID, AmountMinor: amount.AmountMinor, Essential: amount.Essential, Bills: []BudgetBill{}}
		}
	}
	// Also stops at one more category, to ask what that one would cover.
	covering := func(id, also string) string {
		// Parents cannot go round in a circle, but one that did would never end.
		for range len(p.categories) {
			if id == "" || id == also || rows[id] != nil {
				break
			}
			id = parents[id]
		}
		if id == also || rows[id] != nil {
			return id
		}
		return ""
	}

	earlier := map[string]int64{}
	for _, spent := range p.spending {
		if spent.Month != p.month {
			earlier[spent.CategoryID] += spent.Minor
		} else if row := rows[covering(spent.CategoryID, "")]; row != nil {
			row.SpentMinor += spent.Minor
			budget.SpentMinor += spent.Minor
		} else {
			budget.OtherSpentMinor += spent.Minor
		}
	}
	for _, bill := range p.bills {
		amount := int64(0)
		if bill.AmountMinor != nil {
			amount = *bill.AmountMinor
		}
		if row := rows[covering(bill.CategoryID, "")]; row != nil {
			row.Bills = append(row.Bills, bill.BudgetBill)
			budget.BillsMinor += amount
		} else {
			budget.OtherBillsMinor += amount
		}
	}

	for _, category := range p.categories {
		if row := rows[category.ID]; row != nil {
			row.Name = category.Name
			budget.BudgetedMinor += row.AmountMinor
			budget.Categories = append(budget.Categories, *row)
		}
		if category.CategoryGroup != "expense" {
			continue
		}
		choice := BudgetChoice{CategoryID: category.ID, Name: category.Name, HasSubcategories: above[category.ID], OwnUsualMinor: usual(earlier[category.ID], p.monthsKept)}
		if id := covering(category.ID, ""); id != "" {
			choice.BudgetID = &id
		}
		total := int64(0)
		for id, minor := range earlier {
			if covering(id, category.ID) == category.ID {
				total += minor
			}
		}
		choice.UsualMinor = usual(total, p.monthsKept)
		budget.Choices = append(budget.Choices, choice)
	}
	// The largest first: that is where there is most to watch.
	slices.SortStableFunc(budget.Categories, func(a, b BudgetCategory) int {
		return cmp.Or(cmp.Compare(b.AmountMinor, a.AmountMinor), cmp.Compare(a.Name, b.Name))
	})
	return budget
}

// usual is a month's share, rounded up to a whole kwacha: it is a suggestion,
// and nobody budgets in ngwee.
func usual(total, months int64) int64 {
	if months < 1 || total <= 0 {
		return 0
	}
	whole := months * 100
	return (total + whole - 1) / whole * 100
}

func (s *PlanningStore) Budget(ctx context.Context, userID, month, date string) (Budget, error) {
	first, err := time.Parse("2006-01", month)
	if err != nil || first.Year() < 2000 {
		return Budget{}, invalid("a month is written as YYYY-MM")
	}
	current := date[:len("2006-01")]
	if month > current {
		return Budget{}, invalid("that month has not come yet")
	}
	currency := ""
	if err := s.db.QueryRow(ctx, `select coalesce((select default_currency from user_preferences where user_id = $1), 'ZMW')`, userID).Scan(&currency); err != nil {
		return Budget{}, err
	}
	from, next := first.AddDate(0, -usualMonths, 0), first.AddDate(0, 1, 0)
	parts := budgetParts{month: month}

	if parts.categories, err = (&CategoryStore{db: s.db}).ListByUser(ctx, userID); err != nil {
		return Budget{}, err
	}
	if parts.amounts, err = collect[budgetAmount](ctx, s.db, `
		select distinct on (category_id) category_id::text, amount_minor, essential from budget_amounts
		where user_id = $1 and currency = $2 and month <= $3 order by category_id, month desc
	`, userID, currency, first); err != nil {
		return Budget{}, err
	}
	// The same entries Reports lists by category. A fee is one of them, in a
	// category of its own.
	if parts.spending, err = collect[budgetSpending](ctx, s.db, `
		select coalesce(category_id::text, ''), to_char(transaction_date, 'YYYY-MM'), sum(amount)::bigint from transactions
		where user_id = $1 and currency = $2 and deleted_at is null and entry_kind = 'expense_living'
		  and transaction_date >= $3 and transaction_date < $4
		group by 1, 2
	`, userID, currency, from, next); err != nil {
		return Budget{}, err
	}
	// Someone who began last month has one month to go by, not a third of it.
	for n := range usualMonths {
		began := from.AddDate(0, n, 0).Format("2006-01")
		if slices.ContainsFunc(parts.spending, func(one budgetSpending) bool { return one.Month == began }) {
			parts.monthsKept = int64(usualMonths - n)
			break
		}
	}
	// What is still to pay only says something about the month it is now.
	if month == current {
		schedules, err := s.schedules(ctx, s.db, userID, "")
		if err != nil {
			return Budget{}, err
		}
		last := next.AddDate(0, 0, -1).Format(time.DateOnly)
		for _, bill := range schedules {
			if bill.Currency != currency {
				continue
			}
			for _, day := range bill.dueUntil(last) {
				if bill.isSettled(day) {
					continue
				}
				one := budgetBill{BudgetBill: BudgetBill{Name: bill.Name, Day: day, AmountMinor: bill.AmountMinor}}
				if bill.CategoryID != nil {
					one.CategoryID = *bill.CategoryID
				}
				parts.bills = append(parts.bills, one)
			}
		}
		slices.SortStableFunc(parts.bills, func(a, b budgetBill) int { return cmp.Compare(a.Day, b.Day) })
	}

	budget := parts.build()
	budget.Date, budget.Currency = date, currency
	budget.OtherCurrencies, err = collect[CurrencySpent](ctx, s.db, `
		select currency, sum(amount)::bigint from transactions
		where user_id = $1 and currency <> $2 and deleted_at is null and entry_kind = 'expense_living'
		  and transaction_date >= $3 and transaction_date < $4
		group by currency order by currency
	`, userID, currency, first, next)
	return budget, err
}

// SaveBudget sets amounts from this month on. All of them are saved or none.
func (s *PlanningStore) SaveBudget(ctx context.Context, userID, date string, input BudgetInput) (Budget, error) {
	if len(input.Amounts) == 0 || len(input.Amounts) > 500 {
		return Budget{}, invalid("enter an amount for at least one category")
	}
	// Two saves at once take the categories in the same order.
	slices.SortStableFunc(input.Amounts, func(a, b BudgetAmountInput) int { return cmp.Compare(a.CategoryID, b.CategoryID) })
	month := date[:len("2006-01")]
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Budget{}, err
	}
	defer tx.Rollback(ctx)
	for _, amount := range input.Amounts {
		if amount.AmountMinor < 0 || amount.AmountMinor > maxBillMinor {
			return Budget{}, invalid("enter an amount above zero, or leave it empty")
		}
		if !IsID(amount.CategoryID) {
			return Budget{}, invalid("that category no longer exists")
		}
		var group string
		err := tx.QueryRow(ctx, `select category_group from categories where user_id = $1 and id = $2 for key share`, userID, amount.CategoryID).Scan(&group)
		if errors.Is(err, pgx.ErrNoRows) {
			return Budget{}, invalid("that category no longer exists")
		} else if err != nil {
			return Budget{}, err
		}
		if group != "expense" && amount.AmountMinor > 0 {
			return Budget{}, invalid("a budget is for a spending category")
		}
		if _, err := tx.Exec(ctx, `
			insert into budget_amounts (user_id, category_id, currency, month, amount_minor, essential)
			values ($1, $2, $3, $4::date, $5, coalesce($6, (
			  select essential from budget_amounts where category_id = $2 and currency = $3 and month <= $4::date order by month desc limit 1), false))
			on conflict (category_id, currency, month) do update set amount_minor = excluded.amount_minor, essential = excluded.essential
		`, userID, amount.CategoryID, input.Currency, month+"-01", amount.AmountMinor, amount.Essential); err != nil {
			return Budget{}, planningError(err)
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return Budget{}, err
	}
	return s.Budget(ctx, userID, month, date)
}
