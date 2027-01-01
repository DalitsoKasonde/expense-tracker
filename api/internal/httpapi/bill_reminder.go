package httpapi

import (
	"context"
	"errors"
	"fmt"
	"log"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/mail"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

// billReminderHour is morning in Lusaka, while there is still a day to pay in.
const billReminderHour = 7

// billReminderDue is "due today", "due Monday 4 January" or "was due Friday 1
// January, and 2 more since".
func billReminderDue(bill store.Bill, today string) string {
	due, err := time.Parse(time.DateOnly, bill.NextDue)
	if err != nil {
		return "due " + bill.NextDue
	}
	name := due.Format("Monday 2 January")
	switch {
	case bill.NextDue == today:
		return "due today"
	case bill.NextDue > today:
		return "due " + name
	case bill.OverdueCount > 1:
		return fmt.Sprintf("was due %s, and %d more since", name, bill.OverdueCount-1)
	default:
		return "was due " + name
	}
}

func billReminderSubject(bills []store.Bill, today string) string {
	if len(bills) != 1 {
		return fmt.Sprintf("%d bills to pay", len(bills))
	}
	if bills[0].NextDue < today {
		return bills[0].Name + " " + billReminderDue(bills[0], today)
	}
	return bills[0].Name + " is " + billReminderDue(bills[0], today)
}

func buildBillReminderDocument(recipient store.BillReminderRecipient, bills []store.Bill, today, publicURL string) mail.Document {
	list := mail.FactList{}
	for _, bill := range bills {
		amount := "Amount varies"
		if bill.AmountMinor != nil {
			amount = formatMinorAsMoney(*bill.AmountMinor, bill.Currency)
		}
		list = append(list, mail.Fact{Label: bill.Name + ", " + billReminderDue(bill, today), Value: amount})
	}
	return mail.Document{
		Preheader: "Late, or due in the next few days.",
		Heading:   billReminderSubject(bills, today),
		Style:     mail.Letter,
		Blocks: []mail.Block{
			mail.Paragraph(greeting(recipient.DisplayName)),
			mail.Paragraph("Not recorded as paid yet:"),
			list,
			mail.Paragraph("If you have already paid, tap Pay in the app to record it and the reminders for it stop."),
			mail.Button{Label: "Open your bills", URL: publicURL + "/bills"},
		},
		FooterNote: "You receive this because bill reminders are on. Turn them off in Settings › Preferences.",
	}
}

// runBillReminderPass sends the morning's reminders. Like the evening ones it
// runs on every tick after the hour, and the dedupe key keeps it to one email.
func (s *Server) runBillReminderPass(ctx context.Context, now time.Time) {
	local := now.In(lusakaLocation)
	if local.Hour() < billReminderHour {
		return
	}
	today := local.Format(time.DateOnly)
	recipients, err := s.userPreferences.ListBillReminderRecipients(ctx)
	if err != nil {
		log.Printf("bill reminder: could not list recipients: %v", err)
		return
	}
	for _, recipient := range recipients {
		// One person's failure must not stop everybody else's mail.
		if err := s.sendBillReminder(ctx, recipient, today); err != nil && !errors.Is(err, store.ErrEmailAlreadySent) {
			log.Printf("bill reminder: could not send to user %s: %v", recipient.UserID, err)
		}
	}
}

func (s *Server) sendBillReminder(ctx context.Context, recipient store.BillReminderRecipient, today string) error {
	bills, err := s.planning.BillsToRemind(ctx, recipient.UserID, today)
	if err != nil || len(bills) == 0 {
		return err
	}
	return s.mailer.send(ctx, outgoing{
		UserID:          &recipient.UserID,
		Recipient:       recipient.Email,
		Kind:            store.EmailKindBillReminder,
		Subject:         billReminderSubject(bills, today),
		DedupeKey:       fmt.Sprintf("bills:%s:%s", recipient.UserID, today),
		Document:        buildBillReminderDocument(recipient, bills, today, s.config.AppPublicURL),
		ListUnsubscribe: s.mailer.link("/settings/preferences"),
	})
}
