package httpapi

import (
	"context"
	"errors"
	"fmt"
	"log"
	"strings"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/mail"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

// taskReminderDue is "due today", "due tomorrow, Friday 8 January" or "due
// Friday 15 January".
func taskReminderDue(task store.Task, today string) string {
	due, err := time.Parse(time.DateOnly, *task.DueDate)
	day, dayErr := time.Parse(time.DateOnly, today)
	if err != nil || dayErr != nil {
		return "due " + *task.DueDate
	}
	switch name := due.Format("Monday 2 January"); {
	case due.Equal(day):
		return "due today"
	case due.Equal(day.AddDate(0, 0, 1)):
		return "due tomorrow, " + name
	default:
		return "due " + name
	}
}

// shortTitle fits a title on the one line a subject has.
func shortTitle(title string) string {
	title = strings.Join(strings.Fields(title), " ")
	if letters := []rune(title); len(letters) > 80 {
		return strings.TrimSpace(string(letters[:79])) + "…"
	}
	return title
}

func taskReminderSubject(tasks []store.Task, today string) string {
	if len(tasks) != 1 {
		return fmt.Sprintf("%d tasks to do", len(tasks))
	}
	return shortTitle(tasks[0].Title) + " is " + taskReminderDue(tasks[0], today)
}

func buildTaskReminderDocument(recipient store.TaskReminderRecipient, tasks []store.Task, today, publicURL string) mail.Document {
	blocks := []mail.Block{
		mail.Paragraph(greeting(recipient.DisplayName)),
		mail.Paragraph("Not ticked off yet:"),
	}
	// Not a FactList: that is laid out for amounts, and squeezes a long title
	// into a narrow column beside its date.
	for _, task := range tasks {
		due := taskReminderDue(task, today)
		blocks = append(blocks, mail.Alert{Title: task.Title, Body: strings.ToUpper(due[:1]) + due[1:]})
	}
	button := mail.Button{Label: "Open your tasks", URL: publicURL + "/tasks"}
	if len(tasks) == 1 {
		button = mail.Button{Label: "Open the task", URL: publicURL + "/tasks/" + tasks[0].ID}
	}
	return mail.Document{
		Preheader:  "You asked to be reminded.",
		Heading:    taskReminderSubject(tasks, today),
		Style:      mail.Letter,
		Blocks:     append(blocks, button),
		FooterNote: "You receive this because you asked to be reminded. To stop, open the task and change “Remind me”.",
	}
}

// runTaskReminderPass goes out in the morning beside the one about bills, and
// like it is kept to one email a day by its dedupe key.
func (s *Server) runTaskReminderPass(ctx context.Context, now time.Time) {
	local := now.In(lusakaLocation)
	if local.Hour() < billReminderHour {
		return
	}
	today := local.Format(time.DateOnly)
	recipients, err := s.planning.TaskReminderRecipients(ctx, today)
	if err != nil {
		log.Printf("task reminder: could not list recipients: %v", err)
		return
	}
	for _, recipient := range recipients {
		if err := s.sendTaskReminder(ctx, recipient, today); err != nil && !errors.Is(err, store.ErrEmailAlreadySent) {
			log.Printf("task reminder: could not send to user %s: %v", recipient.UserID, err)
		}
	}
}

func (s *Server) sendTaskReminder(ctx context.Context, recipient store.TaskReminderRecipient, today string) error {
	tasks, err := s.planning.TasksToRemind(ctx, recipient.UserID, today)
	if err != nil || len(tasks) == 0 {
		return err
	}
	return s.mailer.send(ctx, outgoing{
		UserID:          &recipient.UserID,
		Recipient:       recipient.Email,
		Kind:            store.EmailKindTaskReminder,
		Subject:         taskReminderSubject(tasks, today),
		DedupeKey:       fmt.Sprintf("tasks:%s:%s", recipient.UserID, today),
		Document:        buildTaskReminderDocument(recipient, tasks, today, s.config.AppPublicURL),
		ListUnsubscribe: s.mailer.link("/tasks"),
	})
}
