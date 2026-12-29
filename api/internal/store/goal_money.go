package store

import (
	"context"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"
)

// GoalSaving is a savings goal in Money that a goal is paid for with.
type GoalSaving struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	AccountID  string `json:"accountId"`
	Currency   string `json:"currency"`
	SavedMinor int64  `json:"savedMinor"`
	// Some savings were started without one.
	TargetMinor *int64 `json:"targetMinor"`
}

// GoalSavingInput attaches a savings goal the person already has, or starts one.
type GoalSavingInput struct {
	GoalID    *string `json:"goalId,omitempty"`
	SavingsID *string `json:"savingsId,omitempty"`

	Name              *string `json:"name,omitempty"`
	TargetMinor       *int64  `json:"targetMinor,omitempty"`
	AlreadySavedMinor int64   `json:"alreadySavedMinor,omitempty"`
	Currency          string  `json:"currency,omitempty"`
}

type GoalSavingChange struct {
	// The goal it was seen on. It may have moved to another since.
	GoalID      string `json:"goalId"`
	TargetMinor *int64 `json:"targetMinor"`
}

func checkTarget(target *int64) error {
	if target == nil || *target <= 0 {
		return invalid("enter how much you need, more than zero")
	}
	return nil
}

// goalSavings finds what pays for one goal, or for each of them when goalID is
// empty.
func (s *PlanningStore) goalSavings(ctx context.Context, userID, goalID string) (map[string][]GoalSaving, error) {
	type row struct {
		GoalID string
		GoalSaving
	}
	rows, err := collect[row](ctx, s.db, `
		select sg.goal_id::text, sg.id::text, sg.name, a.id::text, a.currency, `+accountBalance+`, sg.target_minor
		from savings_groups sg
		join accounts a on a.id = sg.account_id and a.user_id = sg.user_id
		`+accountEntries+`
		where sg.user_id = $1 and sg.goal_id is not null and ($2 = '' or sg.goal_id::text = lower($2))
		group by sg.id, a.id
		order by sg.created_at, sg.id
	`, userID, goalID)
	if err != nil {
		return nil, err
	}
	savings := map[string][]GoalSaving{}
	for _, one := range rows {
		savings[one.GoalID] = append(savings[one.GoalID], one.GoalSaving)
	}
	return savings, nil
}

// CreateGoalSaving answers with the id of the savings goal.
func (s *PlanningStore) CreateGoalSaving(ctx context.Context, tx pgx.Tx, userID, date string, input GoalSavingInput) (string, error) {
	if input.GoalID == nil || !IsID(*input.GoalID) {
		return "", invalid("that goal no longer exists")
	}
	// Held until this is saved, so the goal cannot be deleted meanwhile.
	var goal string
	if err := tx.QueryRow(ctx, `select id::text from goals where user_id = $1 and id = $2 for key share`, userID, input.GoalID).Scan(&goal); errors.Is(err, pgx.ErrNoRows) {
		return "", invalid("that goal no longer exists")
	} else if err != nil {
		return "", err
	}
	id := ""
	if input.SavingsID != nil {
		if !IsID(*input.SavingsID) {
			return "", invalid("those savings no longer exist")
		}
		var shared, elsewhere, closed bool
		err := tx.QueryRow(ctx, `
			select sg.id::text, sg.is_shareout_group, coalesce(sg.goal_id <> $3, false), a.archived_at is not null
			from savings_groups sg join accounts a on a.id = sg.account_id and a.user_id = sg.user_id
			where sg.user_id = $1 and sg.id = $2 for update of sg
		`, userID, input.SavingsID, goal).Scan(&id, &shared, &elsewhere, &closed)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			return "", invalid("those savings no longer exist")
		case err != nil:
			return "", err
		case shared:
			return "", invalid("a savings group is shared, so it cannot pay for one goal")
		case elsewhere:
			return "", invalid("those savings are already part of another goal")
		case closed:
			return "", invalid("the account those savings are in is closed")
		}
	} else {
		if input.Name == nil {
			return "", invalid("name is required")
		}
		if err := errors.Join(checkText("name", input.Name, 200, true), checkTarget(input.TargetMinor)); err != nil {
			return "", err
		}
		if input.AlreadySavedMinor < 0 {
			return "", invalid("what you have already saved cannot be less than zero")
		}
		group, err := createSavingsGroup(ctx, tx, userID, CreateSavingsGroupInput{
			Name: *input.Name, TargetMinor: input.TargetMinor, OpeningContributionMinor: input.AlreadySavedMinor,
			Currency: input.Currency, CycleStart: date, CycleLengthMonths: 12,
		})
		if errors.Is(err, ErrConflict) {
			return "", invalid("you already have an account called %q; choose another name, or attach the savings you have", strings.TrimSpace(*input.Name))
		}
		if err != nil {
			return "", err
		}
		id = group.ID
	}
	_, err := tx.Exec(ctx, `update savings_groups set goal_id = $3, updated_at = now() where user_id = $1 and id = $2`, userID, id, goal)
	return id, err
}

// GoalOfSaving is the whole goal some savings are part of.
func (s *PlanningStore) GoalOfSaving(ctx context.Context, userID, id string) (GoalDetail, error) {
	var goal string
	if err := s.db.QueryRow(ctx, `select goal_id::text from savings_groups where user_id = $1 and id = $2 and goal_id is not null`, userID, id).Scan(&goal); err != nil {
		return GoalDetail{}, planningError(err)
	}
	return s.Goal(ctx, userID, goal)
}

func (s *PlanningStore) UpdateGoalSaving(ctx context.Context, userID, id string, input GoalSavingChange) (GoalDetail, error) {
	if err := checkTarget(input.TargetMinor); err != nil {
		return GoalDetail{}, err
	}
	if err := s.change(ctx, `update savings_groups set target_minor = $3, updated_at = now() where user_id = $1 and id = $2 and goal_id::text = lower($4)`, userID, id, input.TargetMinor, input.GoalID); err != nil {
		return GoalDetail{}, err
	}
	return s.GoalOfSaving(ctx, userID, id)
}

// DetachGoalSaving takes savings off that goal, leaving them and their money as
// they are.
func (s *PlanningStore) DetachGoalSaving(ctx context.Context, userID, id, goalID string) error {
	return s.change(ctx, `update savings_groups set goal_id = null, updated_at = now() where user_id = $1 and id = $2 and goal_id::text = lower($3)`, userID, id, goalID)
}
