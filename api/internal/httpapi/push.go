package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/push"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
	"github.com/go-chi/chi/v5"
)

const (
	// Past noon it is no longer a morning reminder. Someone who turns
	// notifications on in the evening first hears the next day.
	pushUntilHour = 12
	pushTick      = 5 * time.Minute
	// What fits on a locked screen once it is opened out.
	maxPushLines = 6
	shortTag     = "short"
)

// pushNote is what the service worker in the browser shows.
type pushNote struct {
	Title string `json:"title"`
	Body  string `json:"body"`
	// The page it opens.
	URL string `json:"url"`
	// One with the same tag replaces the last.
	Tag string `json:"tag"`
}

// pushSender is made when first needed, as its key may have to be.
func (s *Server) pushSender(ctx context.Context) (push.Sender, error) {
	s.pushing.Lock()
	defer s.pushing.Unlock()
	if s.pusher != nil {
		return s.pusher, nil
	}
	key, err := s.push.Key(ctx)
	if err != nil {
		return nil, err
	}
	service, err := push.NewService(key, s.config.AppPublicURL)
	if err != nil {
		return nil, err
	}
	s.pusher = service
	return service, nil
}

type pushState struct {
	PublicKey string             `json:"publicKey"`
	Settings  store.PushSettings `json:"settings"`
	Devices   []store.PushDevice `json:"devices"`
}

func (s *Server) pushState(ctx context.Context, userID string) (any, error) {
	sender, err := s.pushSender(ctx)
	if err != nil {
		return nil, err
	}
	state := pushState{PublicKey: sender.PublicKey()}
	if state.Settings, err = s.push.Settings(ctx, userID); err != nil {
		return nil, err
	}
	state.Devices, err = s.push.Devices(ctx, userID)
	return state, err
}

func (s *Server) registerPushRoutes(router chi.Router) {
	router.Get("/v1/push", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		return s.pushState(r.Context(), userID)
	}))
	router.Post("/v1/push/devices", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		input, err := readBody[store.PushDeviceInput](r)
		if err != nil {
			return nil, err
		}
		if err := s.push.AddDevice(r.Context(), userID, input); err != nil {
			return nil, err
		}
		return s.pushState(r.Context(), userID)
	}))
	router.Delete("/v1/push/devices/{id}", s.planningRoute(http.StatusOK, func(r *http.Request, userID, id string) (any, error) {
		if err := s.push.RemoveDevice(r.Context(), userID, id); err != nil {
			return nil, err
		}
		return s.pushState(r.Context(), userID)
	}))
	router.Patch("/v1/push/settings", s.planningRoute(http.StatusOK, func(r *http.Request, userID, _ string) (any, error) {
		input, err := readBody[store.PushSettingsInput](r)
		if err != nil {
			return nil, err
		}
		if err := s.push.SaveSettings(r.Context(), userID, input); err != nil {
			return nil, err
		}
		return s.pushState(r.Context(), userID)
	}))
	limiter := newAuthRateLimiter(10, 5*time.Minute)
	router.With(limiter.middleware).Post("/v1/push/test", s.planningRoute(http.StatusOK, s.sendTestPush))
}

// sendTestPush says how many devices it reached, as far as can be known: their
// service took it.
func (s *Server) sendTestPush(r *http.Request, userID, _ string) (any, error) {
	devices, err := s.push.Devices(r.Context(), userID)
	if err != nil {
		return nil, err
	}
	sent := 0
	for _, device := range devices {
		err := s.pushTo(r.Context(), device, pushNote{Title: "Notifications are working", Body: "Reminders will look like this.", URL: "/settings/notifications", Tag: "test"}, 10*time.Minute)
		if err == nil {
			sent++
		} else if !errors.Is(err, push.ErrGone) {
			log.Printf("push: test to device %s: %v", device.ID, err)
		}
	}
	return map[string]int{"sent": sent, "failed": len(devices) - sent}, nil
}

// pushTo forgets a device that is no longer there.
func (s *Server) pushTo(ctx context.Context, device store.PushDevice, note pushNote, ttl time.Duration) error {
	sender, err := s.pushSender(ctx)
	if err != nil {
		return err
	}
	body, err := json.Marshal(note)
	if err != nil {
		return err
	}
	err = sender.Send(ctx, device.Device, push.Message{Body: body, TTL: ttl, Topic: note.Tag})
	if errors.Is(err, push.ErrGone) {
		if removed := s.push.RemoveDevice(ctx, device.UserID, device.ID); removed != nil && !errors.Is(removed, store.ErrNotFound) {
			log.Printf("push: could not remove device %s: %v", device.ID, removed)
		}
	}
	return err
}

// StartPushScheduler runs apart from the emails: it needs no mail server, and
// has to be on time.
func (s *Server) StartPushScheduler(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(pushTick)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				s.runPushPass(ctx, time.Now())
			}
		}
	}()
}

func (s *Server) runPushPass(ctx context.Context, now time.Time) {
	local := now.In(lusakaLocation)
	if local.Hour() < billReminderHour || local.Hour() >= pushUntilHour {
		return
	}
	people, err := s.push.Recipients(ctx)
	if err != nil {
		log.Printf("push: could not list recipients: %v", err)
		return
	}
	for _, userID := range people {
		if err := s.sendMorningPush(ctx, userID, local); err != nil {
			// One person's failure must not stop everybody else's.
			log.Printf("push: could not send to user %s: %v", userID, err)
		}
	}
	if err := s.push.Sweep(ctx, local.AddDate(0, 0, -7).Format(time.DateOnly)); err != nil {
		log.Printf("push: could not sweep: %v", err)
	}
}

// sendMorningPush claims each device's morning before working anything out, so
// that the rest of the morning's passes cost next to nothing. One that fails is
// released, and tried again on the next pass.
func (s *Server) sendMorningPush(ctx context.Context, userID string, local time.Time) error {
	today := local.Format(time.DateOnly)
	devices, err := s.push.Devices(ctx, userID)
	if err != nil {
		return err
	}
	var claimed []store.PushDevice
	release := func(device store.PushDevice) {
		if err := s.push.Release(ctx, device.ID, today); err != nil {
			log.Printf("push: could not release device %s: %v", device.ID, err)
		}
	}
	for _, device := range devices {
		mine, err := s.push.Claim(ctx, device.ID, today)
		if err != nil {
			return err
		}
		if mine {
			claimed = append(claimed, device)
		}
	}
	if len(claimed) == 0 {
		return nil
	}
	notes, short, err := s.morningNotes(ctx, userID, today)
	if err != nil {
		for _, device := range claimed {
			release(device)
		}
		return err
	}
	// It is no use tomorrow.
	year, month, day := local.Date()
	ttl := time.Date(year, month, day+1, 0, 0, 0, 0, local.Location()).Sub(local)
	warned := false
	var failed error
	for _, device := range claimed {
		for _, note := range notes {
			err := s.pushTo(ctx, device, note, ttl)
			if errors.Is(err, push.ErrGone) {
				break
			}
			if err != nil {
				failed = err
				// Sent again, the first is replaced by its like and not doubled.
				release(device)
				break
			}
			warned = warned || note.Tag == shortTag
		}
	}
	if warned {
		if err := s.push.NoteShortage(ctx, userID, short); err != nil {
			return err
		}
	}
	return failed
}

// morningNotes is what there is to say today, and the day money runs short when
// that is among it.
func (s *Server) morningNotes(ctx context.Context, userID, today string) (notes []pushNote, short string, err error) {
	settings, err := s.push.Settings(ctx, userID)
	if err != nil {
		return nil, "", err
	}
	var lines []string
	if settings.Bills {
		bills, err := s.planning.BillsToRemind(ctx, userID, today)
		if err != nil {
			return nil, "", err
		}
		for _, bill := range bills {
			lines = append(lines, pushLine(bill.Name, bill.AmountMinor, bill.Currency, pushBillDue(bill, today), settings.Amounts))
		}
	}
	if settings.Bonds {
		payments, err := s.planning.BondPaymentsOn(ctx, userID, today)
		if err != nil {
			return nil, "", err
		}
		for _, payment := range payments {
			lines = append(lines, pushLine("Bond "+payment.Name, &payment.AmountMinor, payment.Currency, "payment expected today", settings.Amounts))
		}
	}
	if settings.Tasks {
		tasks, err := s.planning.TasksToRemind(ctx, userID, today)
		if err != nil {
			return nil, "", err
		}
		for _, task := range tasks {
			lines = append(lines, "Task: "+pushLine(task.Title, nil, "", pushDue(*task.DueDate, today), false))
		}
	}
	if len(lines) > 0 {
		notes = append(notes, morningNote(lines))
	}
	if settings.RunningShort {
		found, err := s.planning.RunningShort(ctx, userID, today)
		if err != nil {
			return nil, "", err
		}
		if found != nil {
			isNew, err := s.push.NewShortage(ctx, userID, found.From)
			if err != nil {
				return nil, "", err
			}
			if isNew {
				short = found.From
				notes = append(notes, shortNote(*found, today, settings.Amounts))
			} else if err := s.push.NoteShortage(ctx, userID, found.From); err != nil {
				return nil, "", err
			}
		}
	}
	return notes, short, nil
}

func morningNote(lines []string) pushNote {
	title := "One thing for today"
	if len(lines) > 1 {
		title = fmt.Sprintf("%d things for today", len(lines))
	}
	if more := len(lines) - maxPushLines; more > 0 {
		lines = append(lines[:maxPushLines:maxPushLines], fmt.Sprintf("and %d more", more))
	}
	return pushNote{Title: title, Body: strings.Join(lines, "\n"), URL: "/today", Tag: "today"}
}

func pushLine(name string, amount *int64, currency, when string, showAmount bool) string {
	parts := []string{shortTitle(name)}
	if showAmount && amount != nil {
		parts = append(parts, formatMinorAsMoney(*amount, currency))
	}
	return strings.Join(append(parts, when), ", ")
}

// pushDay is "Thu 21 Jan": a locked screen has little room.
func pushDay(date string) string {
	day, err := time.Parse(time.DateOnly, date)
	if err != nil {
		return date
	}
	return day.Format("Mon 2 Jan")
}

func pushDue(date, today string) string {
	switch {
	case date == today:
		return "due today"
	case date < today:
		return "was due " + pushDay(date)
	}
	return "due " + pushDay(date)
}

func pushBillDue(bill store.Bill, today string) string {
	due := pushDue(bill.NextDue, today)
	if bill.OverdueCount > 1 && bill.NextDue < today {
		return fmt.Sprintf("%s and %d more since", due, bill.OverdueCount-1)
	}
	return due
}

func shortNote(short store.RunningShort, today string, showAmount bool) pushNote {
	title := "You may run short today"
	if short.From != today {
		title = "You may run short on " + pushDay(short.From)
	}
	until := ""
	if short.UntilDay != nil && short.UntilName != nil {
		until = fmt.Sprintf("until %s arrives on %s", shortTitle(*short.UntilName), pushDay(*short.UntilDay))
	}
	body := "Tap to see the forecast."
	switch {
	case showAmount:
		body = "By up to " + formatMinorAsMoney(short.ShortMinor, short.Currency)
		if until != "" {
			body += ", " + until
		}
		body += ". Tap to see the forecast."
	case until != "":
		body = strings.ToUpper(until[:1]) + until[1:] + ". Tap to see the forecast."
	}
	return pushNote{Title: title, Body: body, URL: "/forecast", Tag: shortTag}
}
