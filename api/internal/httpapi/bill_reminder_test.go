package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/dalitsokasonde/expense-tracker/api/internal/config"
	"github.com/dalitsokasonde/expense-tracker/api/internal/mail"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

func TestBillReminderSaysWhatIsDueAndWhen(t *testing.T) {
	amount := int64(350000)
	rent := store.Bill{Name: "Rent", AmountMinor: &amount, Currency: "ZMW", NextDue: "2027-01-04"}
	power := store.Bill{Name: "ZESCO", Currency: "ZMW", NextDue: "2026-11-01", OverdueCount: 3}
	for today, want := range map[string]string{
		"2027-01-01": "Rent is due Monday 4 January",
		"2027-01-04": "Rent is due today",
		"2027-01-11": "Rent was due Monday 4 January",
	} {
		if got := billReminderSubject([]store.Bill{rent}, today); got != want {
			t.Errorf("on %s: %q, want %q", today, got, want)
		}
	}
	bills := []store.Bill{power, rent}
	document := buildBillReminderDocument(store.BillReminderRecipient{DisplayName: "Mary Banda"}, bills, "2027-01-04", "https://app.example")
	_, text := document.Render()
	for _, want := range []string{"Hello Mary,", "2 bills to pay", "ZESCO, was due Sunday 1 November, and 2 more since", "Amount varies", "Rent, due today", "ZMW 3500.00", "https://app.example/bills", "Settings › Preferences"} {
		if !strings.Contains(text, want) {
			t.Errorf("the email does not contain %q:\n%s", want, text)
		}
	}
}

// failingOnce is a mail server that is down for the first message.
type failingOnce struct {
	outbox
	failed bool
}

func (f *failingOnce) Send(ctx context.Context, message mail.Message) error {
	if !f.failed {
		f.failed = true
		return errors.New("down")
	}
	return f.outbox.Send(ctx, message)
}

func TestBillRemindersAreSentOnceToThoseWhoAskedUntilPaid(t *testing.T) {
	l := newLedger(t)
	l.on("2026-12-28")
	ctx := context.Background()
	// Someone left over from another test must not be counted here.
	if _, err := l.db.Exec(ctx, `update user_preferences set email_bill_reminder = false`); err != nil {
		t.Fatal(err)
	}
	server := NewServer(config.Config{AppPublicURL: "https://app.example.test"}, l.db)
	post := &failingOnce{}
	server.mailer.sender = post
	wallet := l.account("Wallet", "mobile_money", 1000000)
	bill := l.plan("bills", rent(wallet)) // Due 1 January.
	at := func(day string, hour, want int) {
		t.Helper()
		server.runBillReminderPass(ctx, lusakaHour(day, hour))
		if len(post.sent) != want {
			t.Fatalf("%s at %d: %d emails, want %d", day, hour, len(post.sent), want)
		}
	}

	at("2026-12-29", 7, 0) // Nobody asked.
	l.prefer(fields{"emailBillReminder": true})
	l.prefer(nil) // An older copy of the app does not switch it off.
	at("2026-12-29", 6, 0)
	at("2026-12-29", 7, 0) // The mail server is down, so it is tried again.
	at("2026-12-29", 8, 1)
	at("2026-12-29", 9, 1)
	at("2026-12-30", 9, 1)
	at("2027-01-01", 7, 2)
	if got := post.sent[1].Subject; got != "Rent is due today" {
		t.Errorf("subject: %q", got)
	}

	l.id(l.send("POST", "/v1/transactions", "k1", paying(wallet, bill, "2027-01-01", 350000, 0)), http.StatusCreated)
	at("2027-01-08", 9, 2)
	at("2027-01-29", 9, 3) // Three days before the next one.
	l.prefer(fields{"emailBillReminder": false})
	at("2027-02-01", 9, 3)
}
