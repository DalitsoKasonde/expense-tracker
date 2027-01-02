package store

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// noReminder is what a client sends to have no email: zero is the day itself.
const noReminder = -1

func (input *TaskInput) checkRepeat() error {
	if input.RemindDays != nil {
		switch *input.RemindDays {
		case noReminder, 0, 1, 3, 7:
		default:
			return invalid("a reminder can be on the day, or 1, 3 or 7 days before")
		}
	}
	if input.Repeats != nil && *input.Repeats != "" {
		return checkChoice("repeats", input.Repeats, "weekly", "fortnightly", "monthly", "quarterly", "half_yearly", "yearly")
	}
	return nil
}

// repeatAfter is the first date of a schedule that comes after a day.
func repeatAfter(from time.Time, repeats string, day time.Time) time.Time {
	weeks := map[string]int{"weekly": 1, "fortnightly": 2}[repeats]
	months := map[string]int{"monthly": 1, "quarterly": 3, "half_yearly": 6, "yearly": 12}[repeats]
	for n := 1; ; n++ {
		next := from.AddDate(0, 0, 7*weeks*n)
		if weeks == 0 {
			next = monthsAfter(from, max(months, 1)*n)
		}
		if next.After(day) {
			return next
		}
	}
}

// carryOn follows a repeating task that has just been finished with the next
// one, or takes that back when it was not finished after all. It is called with
// the board locked, so that two devices cannot both add one.
func carryOn(ctx context.Context, tx pgx.Tx, userID, id, before, date string) error {
	task, err := one[struct {
		Status      string
		Repeats     *string
		RepeatsFrom *time.Time
		DueDate     *time.Time
		NextID      *string
	}](ctx, tx, `select status, repeats, repeats_from, due_date, next_id::text from tasks where user_id = $1 and id = $2`, userID, id)
	if err != nil {
		return err
	}
	// Only the moment it is finished counts. Someone who deleted the next one
	// to end the schedule does not get it back by correcting a word here.
	if task.Repeats == nil || (before == "done") == (task.Status == "done") {
		return nil
	}
	if task.Status != "done" {
		return takeBack(ctx, tx, userID, id, task.NextID)
	}
	day, err := time.Parse(time.DateOnly, date)
	if err != nil {
		return err
	}
	// Finished early, the date it was for is still used up; finished late, the
	// ones that went by are not made up for.
	if task.DueDate.After(day) {
		day = *task.DueDate
	}
	if _, err := tx.Exec(ctx, `
		with added as (
		  insert into tasks (user_id, project_id, title, details, due_date, repeats, repeats_from, remind_days, area, position)
		  select user_id, project_id, title, details, $3::date, repeats, repeats_from, remind_days, area,
		         (select coalesce(max(position), 0) + 1 from tasks where user_id = $1 and status = 'todo')
		  from tasks where user_id = $1 and id = $2
		  returning id
		)
		update tasks set next_id = (select id from added) where user_id = $1 and id = $2
	`, userID, id, repeatAfter(*task.RepeatsFrom, *task.Repeats, day)); err != nil {
		return planningError(err)
	}
	// Subtasks are shown in the order they were written, so each is written a
	// moment after the last.
	_, err = tx.Exec(ctx, `
		insert into tasks (user_id, parent_id, title, details, position, created_at, updated_at)
		select c.user_id, c.follower, c.title, c.details, c.position, c.at, c.at
		from (
		  select s.*, t.next_id as follower, now() + row_number() over (order by s.created_at, s.id) * interval '1 microsecond' as at
		  from tasks s join tasks t on t.id = s.parent_id
		  where t.user_id = $1 and t.id = $2
		) c
	`, userID, id)
	return planningError(err)
}

// takeBack removes the next task, unless something was done with it since. Then
// that one carries the schedule on and this one does not, or there would be two.
func takeBack(ctx context.Context, tx pgx.Tx, userID, id string, next *string) error {
	if next == nil {
		return nil
	}
	tag, err := tx.Exec(ctx, `
		delete from tasks n
		where n.user_id = $1 and n.id = $2 and n.updated_at = n.created_at
		  and not exists (select 1 from tasks c where c.parent_id = n.id and (c.updated_at <> c.created_at or c.created_at > n.created_at + interval '1 second'))
	`, userID, next)
	if err != nil || tag.RowsAffected() > 0 {
		return planningError(err)
	}
	_, err = tx.Exec(ctx, `update tasks set repeats = null, repeats_from = null, next_id = null where user_id = $1 and id = $2`, userID, id)
	return planningError(err)
}

// taskStatus also says whether the task is there at all.
func taskStatus(ctx context.Context, tx pgx.Tx, userID, id string) (string, error) {
	task, err := one[struct{ Status string }](ctx, tx, `select status from tasks where user_id = $1 and id = $2`, userID, id)
	return task.Status, err
}

// TaskReminderRecipient is someone with a task to be mailed about today.
type TaskReminderRecipient struct{ UserID, Email, DisplayName string }

// remindedOn is whether a task has an email on day $1: the day chosen for it
// and, as long as it is not done, the day it is due.
const remindedOn = `t.remind_days is not null and t.status <> 'done' and $1::date in (t.due_date, t.due_date - t.remind_days) and ` + stillWanted

func (s *PlanningStore) TaskReminderRecipients(ctx context.Context, date string) ([]TaskReminderRecipient, error) {
	return collect[TaskReminderRecipient](ctx, s.db, `
		select distinct u.id::text, u.email, u.display_name
		from tasks t
		join users u on u.id = t.user_id
		left join tasks parent on parent.id = t.parent_id
		left join projects project on project.id = coalesce(parent.project_id, t.project_id)
		where u.is_active and `+remindedOn+`
		order by 1
	`, date)
}

func (s *PlanningStore) TasksToRemind(ctx context.Context, userID, date string) ([]Task, error) {
	return collect[Task](ctx, s.db, taskSelect+`where `+remindedOn+` and t.user_id = $2 order by t.due_date, t.position, t.created_at, t.id`, date, userID)
}
