package store

import (
	"context"
	"time"
)

type CalendarTask struct {
	Task
	Day string `json:"day"`
}

type CalendarProject struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Day  string `json:"day"`
}

// CalendarMoney is a payment from a bond.
type CalendarMoney struct {
	ID          string `json:"id"`
	AssetID     string `json:"assetId"`
	Name        string `json:"name"`
	Kind        string `json:"kind"`
	Day         string `json:"day"`
	AmountMinor int64  `json:"amountMinor"`
	Currency    string `json:"currency"`
	// Expected until the person confirms that it came.
	Received bool `json:"received"`
}

// Calendar is one month, with the days of other months that share its first and
// last weeks.
type Calendar struct {
	Date         string            `json:"date"`
	Month        string            `json:"month"`
	Tasks        []CalendarTask    `json:"tasks"`
	HasMoreTasks bool              `json:"hasMoreTasks"`
	Projects     []CalendarProject `json:"projects"`
	Money        []CalendarMoney   `json:"money"`
	Bills        []CalendarBill    `json:"bills"`
}

// monthDays is the Monday a month's first week starts on, and the Sunday its
// last one ends on.
func monthDays(month string) (string, string, error) {
	first, err := time.Parse("2006-01", month)
	if err != nil || first.Year() < 2000 || first.Year() > 2099 {
		return "", "", invalid("a month is written like 2026-12")
	}
	last := first.AddDate(0, 1, -1)
	from := first.AddDate(0, 0, -(int(first.Weekday())+6)%7)
	to := last.AddDate(0, 0, (7-int(last.Weekday()))%7)
	return from.Format(time.DateOnly), to.Format(time.DateOnly), nil
}

// calendarDay is the day a task is shown on: the one chosen for it, or else the
// one it is due. A chosen day that went by without the task being done no longer
// says when it will be, so the due date does. Unlike in the week ahead, what is
// overdue stays on the day it was due.
func calendarDay(today string, task Task) string {
	switch {
	case task.FocusDate != nil && (task.Status == "done" || task.DueDate == nil || *task.FocusDate >= today):
		return *task.FocusDate
	case task.DueDate != nil:
		return *task.DueDate
	}
	return ""
}

func (s *PlanningStore) Calendar(ctx context.Context, userID, month, date string) (Calendar, error) {
	from, to, err := monthDays(month)
	if err != nil {
		return Calendar{}, err
	}
	calendar := Calendar{Date: date, Month: month, Tasks: []CalendarTask{}}
	// Work put away before it was finished is left out, but what was finished
	// still happened.
	tasks, err := collect[Task](ctx, s.db, taskSelect+`
		where t.user_id = $1 and (t.focus_date between $2::date and $3::date or t.due_date between $2::date and $3::date)
		  and (t.status = 'done' or (`+stillWanted+`))
		order by t.status = 'done', t.due_date nulls last, t.position, t.created_at, t.id
		limit $4
	`, userID, from, to, todayLimit+1)
	if err != nil {
		return Calendar{}, err
	}
	tasks, calendar.HasMoreTasks = cut(tasks, todayLimit)
	for _, task := range tasks {
		// Either date brought it here, and the other may be the one that counts.
		if day := calendarDay(date, task); from <= day && day <= to {
			calendar.Tasks = append(calendar.Tasks, CalendarTask{task, day})
		}
	}
	if calendar.Projects, err = collect[CalendarProject](ctx, s.db, `
		select id::text, name, due_date::text from projects
		where user_id = $1 and status = 'active' and due_date between $2::date and $3::date
		order by due_date, name, id
	`, userID, from, to); err != nil {
		return Calendar{}, err
	}
	if calendar.Bills, err = s.calendarBills(ctx, userID, from, to); err != nil {
		return Calendar{}, err
	}
	calendar.Money, err = collect[CalendarMoney](ctx, s.db, `
		select paid.id::text, paid.asset_id::text, a.name, paid.event_type, paid.day::text, paid.net_amount_minor, a.currency, paid.status = 'posted'
		from (
		  select *, case when status = 'posted' then coalesce(payment_date, scheduled_date) else scheduled_date end as day
		  from bond_cashflows where status <> 'cancelled'
		) paid
		join assets a on a.id = paid.asset_id
		where a.user_id = $1 and paid.day between $2::date and $3::date
		order by paid.day, a.name, paid.event_type, paid.id
	`, userID, from, to)
	return calendar, err
}
