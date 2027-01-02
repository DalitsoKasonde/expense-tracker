package store

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
)

func (input *ExpectedIncomeInput) check(date string) error {
	if err := errors.Join(
		checkText("name", input.Name, 200, true),
		checkChoice("frequency", input.Frequency, "once", "weekly", "monthly", "quarterly", "termly", "yearly"),
	); err != nil {
		return err
	}
	if input.AmountMinor != nil && (*input.AmountMinor <= 0 || *input.AmountMinor > maxBillMinor) {
		return invalid("enter an amount above zero")
	}
	if input.NextOn != nil {
		next, err := time.Parse(time.DateOnly, *input.NextOn)
		if err != nil || next.Year() < 2000 || *input.NextOn < dayAfter(date, -lateDays) || *input.NextOn > dayAfter(date, 5*366) {
			return invalid("the next date must be within the last week or the next five years")
		}
	}
	return nil
}

// ExpectedIncome is one as it stands on a day.
func (s *PlanningStore) ExpectedIncome(ctx context.Context, userID, id, date string) (ExpectedIncome, error) {
	if !IsID(id) {
		return ExpectedIncome{}, ErrNotFound
	}
	found, err := one[ExpectedIncome](ctx, s.db, `
		select id::text, name, amount_minor, currency, frequency, starts_on::text, null::text from expected_income where user_id = $1 and id = $2
	`, userID, id)
	if err != nil {
		return found, err
	}
	// With the others, because an entry can only be one of them arriving.
	parts, err := s.forecastParts(ctx, userID, found.Currency, date)
	if err != nil {
		return found, err
	}
	for _, income := range parts.withNext() {
		if income.ID == found.ID {
			return income, nil
		}
	}
	return found, ErrNotFound
}

func (s *PlanningStore) CreateExpectedIncome(ctx context.Context, tx pgx.Tx, userID, date string, input ExpectedIncomeInput) (string, error) {
	if input.Name == nil || input.AmountMinor == nil || input.Currency == nil || input.Frequency == nil || input.NextOn == nil {
		return "", invalid("name, amount, currency, frequency and next date are required")
	}
	if err := input.check(date); err != nil {
		return "", err
	}
	id := ""
	err := tx.QueryRow(ctx, `
		insert into expected_income (user_id, name, amount_minor, currency, frequency, starts_on) values ($1, $2, $3, $4, $5, $6::date) returning id::text
	`, userID, input.Name, input.AmountMinor, input.Currency, input.Frequency, input.NextOn).Scan(&id)
	return id, planningError(err)
}

func (s *PlanningStore) UpdateExpectedIncome(ctx context.Context, userID, id, date string, input ExpectedIncomeInput) (ExpectedIncome, error) {
	now, err := s.ExpectedIncome(ctx, userID, id, date)
	if err != nil {
		return ExpectedIncome{}, err
	}
	// Saying the same date again keeps the day it is counted from: one that comes
	// on the 31st would otherwise stay on the 28th after February.
	startsOn := now.StartsOn
	if now.NextOn != nil && input.Frequency != nil && *input.Frequency != now.Frequency {
		startsOn = *now.NextOn
	}
	if input.NextOn != nil && (now.NextOn == nil || *input.NextOn != *now.NextOn) {
		startsOn = *input.NextOn
	} else {
		input.NextOn = nil
	}
	if err := input.check(date); err != nil {
		return ExpectedIncome{}, err
	}
	tag, err := s.db.Exec(ctx, `
		update expected_income set name = coalesce($3, name), amount_minor = coalesce($4, amount_minor), currency = coalesce($5, currency),
		  frequency = coalesce($6, frequency), starts_on = $7::date
		where user_id = $1 and id = $2
	`, userID, id, input.Name, input.AmountMinor, input.Currency, input.Frequency, startsOn)
	if err != nil {
		return ExpectedIncome{}, planningError(err)
	}
	if tag.RowsAffected() == 0 {
		return ExpectedIncome{}, ErrNotFound
	}
	return s.ExpectedIncome(ctx, userID, id, date)
}

func (s *PlanningStore) DeleteExpectedIncome(ctx context.Context, userID, id string) error {
	return s.change(ctx, `delete from expected_income where user_id = $1 and id = $2`, userID, id)
}
