package store

import (
	"context"
	"time"
)

// billReminderAhead is how many days before it is due a bill is first mailed
// about. Shorter than Today's week: an email interrupts, a list does not.
const billReminderAhead = 3

// BillReminderRecipient is someone who asked to be mailed about their bills.
type BillReminderRecipient struct{ UserID, Email, DisplayName string }

// remindOn is whether a day is one to send mail about this bill: three days
// before, the day itself, and then once a week for as long as it is late. It
// goes by the latest date not dealt with, so that one forgotten payment does
// not silence, or shift, the reminders for those after it.
func (b billSchedule) remindOn(day time.Time) bool {
	days := b.dueUntil(day.AddDate(0, 0, billReminderAhead).Format(time.DateOnly))
	for i := len(days) - 1; i >= 0; i-- {
		if b.isSettled(days[i]) {
			continue
		}
		due, err := time.Parse(time.DateOnly, days[i])
		if err != nil {
			return false
		}
		late := int(day.Sub(due).Hours() / 24)
		return late == -billReminderAhead || late >= 0 && late%7 == 0
	}
	return false
}

// BillsToRemind is what a day's email says: every bill late or due within three
// days if any of them has its reminder that day, and otherwise nothing.
func (s *PlanningStore) BillsToRemind(ctx context.Context, userID, date string) ([]Bill, error) {
	day, err := time.Parse(time.DateOnly, date)
	if err != nil {
		return nil, err
	}
	schedules, err := s.schedules(ctx, s.db, userID, "")
	if err != nil {
		return nil, err
	}
	remind := false
	for _, schedule := range schedules {
		remind = remind || schedule.remindOn(day)
	}
	if !remind {
		return nil, nil
	}
	return s.billsWithin(ctx, userID, date, billReminderAhead)
}

// ListBillReminderRecipients leaves out deactivated accounts, as the other
// scheduled emails do.
func (s *UserPreferenceStore) ListBillReminderRecipients(ctx context.Context) ([]BillReminderRecipient, error) {
	return collect[BillReminderRecipient](ctx, s.db, `
		select u.id::text as user_id, u.email, u.display_name
		from user_preferences p join users u on u.id = p.user_id
		where p.email_bill_reminder and u.is_active
		order by u.id
	`)
}
