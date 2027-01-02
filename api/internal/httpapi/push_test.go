package httpapi

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/dalitsokasonde/expense-tracker/api/internal/config"
	"github.com/dalitsokasonde/expense-tracker/api/internal/push"
	"github.com/dalitsokasonde/expense-tracker/api/internal/store"
)

// phones takes what would have gone to the notification services.
type phones struct {
	sent []pushNote
	to   []string
	ttl  time.Duration
	fail map[string]error
}

func (p *phones) PublicKey() string { return "key" }
func (p *phones) Send(_ context.Context, device push.Device, message push.Message) error {
	if err := p.fail[device.Endpoint]; err != nil {
		return err
	}
	var note pushNote
	if err := json.Unmarshal(message.Body, &note); err != nil {
		return err
	}
	p.sent, p.to, p.ttl = append(p.sent, note), append(p.to, device.Endpoint), message.TTL
	return nil
}

type pushTest struct {
	*ledger
	server *Server
	phones *phones
}

func newPushTest(t *testing.T) *pushTest {
	l := newLedger(t)
	// Someone left over from another test must not be sent to here.
	if _, err := l.db.Exec(context.Background(), `delete from push_devices`); err != nil {
		t.Fatal(err)
	}
	p := &pushTest{l, NewServer(config.Config{JWTSecret: "test-only", MaxBodyBytes: 1 << 20}, l.db), &phones{fail: map[string]error{}}}
	p.server.pusher = p.phones
	p.at("2026-12-28", 12)
	return p
}

func (p *pushTest) at(day string, hour int) {
	p.server.now = func() time.Time { return lusakaHour(day, hour) }
	p.handler = p.server.Handler()
}

// pass is what one pass of the scheduler sent.
func (p *pushTest) pass(day string, hour int) []pushNote {
	p.at(day, hour)
	p.phones.sent, p.phones.to = nil, nil
	p.server.runPushPass(context.Background(), lusakaHour(day, hour))
	return p.phones.sent
}

func address(name string) string { return "https://fcm.googleapis.com/fcm/send/" + name }

func (p *pushTest) turnOn(l *ledger, name string) pushState {
	p.t.Helper()
	return answer[pushState](l, l.send("POST", "/v1/push/devices", "", fields{"endpoint": address(name), "name": "Android, Chrome",
		"p256dh": "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", "auth": "BTBZMqHH6r4Tts7J_aSIgg"}), http.StatusOK)
}

func (p *pushTest) choose(body fields) pushState {
	p.t.Helper()
	return answer[pushState](p.ledger, p.send("PATCH", "/v1/push/settings", "", body), http.StatusOK)
}

func TestTheMorningIsOneMessageToEachDeviceOnce(t *testing.T) {
	p := newPushTest(t)
	wallet := p.account("Wallet", "mobile_money", 100000000)
	p.plan("bills", rent(wallet)) // Due 1 January.
	p.plan("tasks", fields{"title": "Call the bank", "dueDate": "2027-01-01", "remindDays": 0})
	if got := p.pass("2027-01-01", 7); got != nil {
		t.Fatalf("nobody turned it on: %+v", got)
	}
	p.turnOn(p.ledger, "phone")
	p.turnOn(p.ledger, "computer")

	for _, hour := range []int{6, 12, 20} {
		if got := p.pass("2027-01-01", hour); got != nil {
			t.Errorf("at %d: %+v", hour, got)
		}
	}
	got := p.pass("2027-01-01", 7)
	if len(got) != 2 || got[0] != (pushNote{"2 things for today", "Rent, due today\nTask: Call the bank, due today", "/today", "today"}) || p.phones.to[0] == p.phones.to[1] {
		t.Fatalf("sent %+v to %v", got, p.phones.to)
	}
	if p.phones.ttl != 17*time.Hour {
		t.Errorf("kept for %s, not until midnight", p.phones.ttl)
	}
	if got := p.pass("2027-01-01", 8); got != nil {
		t.Errorf("sent again: %+v", got)
	}
	if got := p.pass("2027-01-02", 7); got != nil {
		t.Errorf("nothing to say, said %+v", got)
	}
}

func TestEachKindCanBeTurnedOffAndAmountsOn(t *testing.T) {
	p := newPushTest(t)
	bank := p.account("Bank", "bank", 100000000)
	p.plan("bills", rent(bank))
	p.newBond(fields{"cashAccountId": bank, "issueDate": "2026-07-01", "maturityDate": "2041-07-01"})
	p.turnOn(p.ledger, "phone")
	if got := p.choose(fields{"amounts": true}).Settings; got != (store.PushSettings{Bills: true, Tasks: true, RunningShort: true, Bonds: true, Amounts: true}) {
		t.Errorf("settings: %+v", got)
	}
	if got := p.pass("2027-01-01", 7); len(got) != 1 || got[0].Body != "Rent, ZMW 3500.00, due today\nBond ZM1000007659, ZMW 1153.71, payment expected today" {
		t.Fatalf("%+v", got)
	}
	p.choose(fields{"bills": false, "bonds": false})
	if _, err := p.db.Exec(context.Background(), `delete from push_sent`); err != nil {
		t.Fatal(err)
	}
	if got := p.pass("2027-01-01", 8); got != nil {
		t.Errorf("turned off, sent %+v", got)
	}
}

func TestRunningShortIsSaidOnceUntilItIsAnotherTime(t *testing.T) {
	p := newPushTest(t)
	wallet := p.account("Wallet", "mobile_money", 100000)
	bill := rent(wallet)
	bill["nextDue"] = "2027-01-20"
	p.plan("bills", bill)
	p.expect("Salary", "2027-01-25", 1200000)
	p.turnOn(p.ledger, "phone")
	p.choose(fields{"bills": false})

	p.phones.fail[address("phone")] = errors.New("busy")
	if got := p.pass("2027-01-10", 7); got != nil {
		t.Fatal(got)
	}
	delete(p.phones.fail, address("phone"))
	// Not delivered, so not yet said.
	got := p.pass("2027-01-10", 8)
	if len(got) != 1 || got[0] != (pushNote{"You may run short on Wed 20 Jan", "Until Salary arrives on Mon 25 Jan. Tap to see the forecast.", "/forecast", "short"}) {
		t.Fatalf("%+v", got)
	}
	// It goes on, first short a day later each day, and is still the same one.
	for day := 11; day <= 24; day++ {
		date := time.Date(2027, 1, day, 0, 0, 0, 0, time.UTC).Format(time.DateOnly)
		if got := p.pass(date, 7); got != nil {
			t.Fatalf("on %s again: %+v", date, got)
		}
	}
	ctx := context.Background()
	for from, want := range map[string]bool{"2027-01-26": false, "2027-02-20": true} {
		if got, err := p.server.push.NewShortage(ctx, p.userID(), from); err != nil || got != want {
			t.Errorf("short from %s is new: %v %v", from, got, err)
		}
	}
}

func (p *pushTest) userID() (id string) {
	if err := p.db.QueryRow(context.Background(), `select user_id::text from push_settings where short_from is not null order by short_from desc limit 1`).Scan(&id); err != nil {
		p.t.Fatal(err)
	}
	return id
}

func TestADeviceThatIsGoneIsForgottenAndOneThatFailedIsTriedAgain(t *testing.T) {
	p := newPushTest(t)
	p.plan("bills", rent(p.account("Wallet", "mobile_money", 100000000)))
	for _, name := range []string{"old", "busy", "fine"} {
		p.turnOn(p.ledger, name)
	}
	p.phones.fail = map[string]error{address("old"): push.ErrGone, address("busy"): errors.New("try later")}
	if got := p.pass("2027-01-01", 7); len(got) != 1 || p.phones.to[0] != address("fine") {
		t.Fatalf("%v", p.phones.to)
	}
	p.phones.fail = nil
	if got := p.pass("2027-01-01", 8); len(got) != 1 || p.phones.to[0] != address("busy") {
		t.Fatalf("%v", p.phones.to)
	}
	if got := answer[pushState](p.ledger, p.send("GET", "/v1/push", "", nil), http.StatusOK).Devices; len(got) != 2 {
		t.Errorf("devices: %+v", got)
	}
}

func TestABrowserBelongsToWhoeverTurnedItOnLast(t *testing.T) {
	p := newPushTest(t)
	first := p.turnOn(p.ledger, "shared")
	if again := p.turnOn(p.ledger, "shared"); len(again.Devices) != 1 || again.Devices[0].ID != first.Devices[0].ID || len(again.Devices[0].Fingerprint) != 64 {
		t.Errorf("turned on twice: %+v", again.Devices)
	}
	other := newLedger(t)
	other.handler = p.handler
	p.wantNothingOf(other, first.Devices[0].ID)
	p.turnOn(other, "shared")
	if got := answer[pushState](p.ledger, p.send("GET", "/v1/push", "", nil), http.StatusOK).Devices; len(got) != 0 {
		t.Errorf("the first still has %+v", got)
	}
	mine := answer[pushState](other, other.send("GET", "/v1/push", "", nil), http.StatusOK).Devices[0]
	if got := answer[pushState](other, other.send("DELETE", "/v1/push/devices/"+mine.ID, "", nil), http.StatusOK).Devices; len(got) != 0 {
		t.Errorf("turned off: %+v", got)
	}
}

func (p *pushTest) wantNothingOf(other *ledger, id string) {
	p.t.Helper()
	other.wantRefused("DELETE", "/v1/push/devices/"+id, nil, http.StatusNotFound, "")
}

func TestATestReachesEveryDeviceAndBadOnesAreRefused(t *testing.T) {
	p := newPushTest(t)
	p.turnOn(p.ledger, "phone")
	p.turnOn(p.ledger, "computer")
	p.phones.fail[address("computer")] = errors.New("busy")
	if got := answer[map[string]int](p.ledger, p.send("POST", "/v1/push/test", "", nil), http.StatusOK); got["sent"] != 1 || got["failed"] != 1 {
		t.Errorf("%v", got)
	}
	p.wantRefused("POST", "/v1/push/devices", fields{"endpoint": "https://127.0.0.1/x", "p256dh": "a", "auth": "b", "name": "x"}, http.StatusBadRequest, "not supported")
	response := p.send("GET", "/v1/push", "", nil)
	if strings.Contains(response.Body.String(), "fcm.googleapis") {
		t.Errorf("the address of a phone was given out: %s", response.Body)
	}
}

func TestTheServerKeepsOneKey(t *testing.T) {
	l := newLedger(t)
	pushes := store.NewPushStore(l.db)
	first, err := pushes.Key(context.Background())
	second, again := pushes.Key(context.Background())
	if err != nil || again != nil || first == "" || first != second {
		t.Error(err, again, first == second)
	}
	if _, err := push.NewService(first, "https://app.example"); err != nil {
		t.Error(err)
	}
}

func TestALongMorningStillFits(t *testing.T) {
	lines := make([]string, 40)
	for i := range lines {
		lines[i] = pushLine(strings.Repeat("长", 200), nil, "", "due today", false)
	}
	note := morningNote(lines)
	body, _ := json.Marshal(note)
	if !strings.HasSuffix(note.Body, "and 34 more") || note.Title != "40 things for today" || len(body) > 3900 {
		t.Errorf("%d bytes, %q", len(body), note.Title)
	}
	bill := store.Bill{Name: "ZESCO", NextDue: "2026-12-01", OverdueCount: 3}
	if got := pushBillDue(bill, "2027-01-04"); got != "was due Tue 1 Dec and 2 more since" {
		t.Error(got)
	}
}
