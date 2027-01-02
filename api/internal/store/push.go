package store

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/dalitsokasonde/expense-tracker/api/internal/push"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	// More than anyone carries. The oldest gives way, as browsers that were
	// reset leave theirs behind.
	maxPushDevices = 10
	// A warning about a day this close to the last one is the same warning.
	sameShortageDays = 7
)

type PushDevice struct {
	ID     string `json:"id"`
	UserID string `json:"-"`
	Name   string `json:"name"`
	// The day it was turned on.
	Since string `json:"since"`
	// What the browser can tell its own by. The address itself stays here.
	Fingerprint string      `json:"fingerprint"`
	Device      push.Device `json:"-"`
}

type PushSettings struct {
	Bills        bool `json:"bills"`
	Tasks        bool `json:"tasks"`
	RunningShort bool `json:"runningShort"`
	Bonds        bool `json:"bonds"`
	Amounts      bool `json:"amounts"`
}

type PushSettingsInput struct {
	Bills        *bool `json:"bills"`
	Tasks        *bool `json:"tasks"`
	RunningShort *bool `json:"runningShort"`
	Bonds        *bool `json:"bonds"`
	Amounts      *bool `json:"amounts"`
}

type PushDeviceInput struct {
	Endpoint string `json:"endpoint"`
	P256dh   string `json:"p256dh"`
	Auth     string `json:"auth"`
	Name     string `json:"name"`
}

type PushStore struct{ db *pgxpool.Pool }

func NewPushStore(db *pgxpool.Pool) *PushStore { return &PushStore{db: db} }

// Key is made the first time it is asked for. Two askers at once get the same.
func (s *PushStore) Key(ctx context.Context) (string, error) {
	read := func() (key string, err error) {
		err = s.db.QueryRow(ctx, `select private_key from push_keys`).Scan(&key)
		return key, err
	}
	key, err := read()
	if !errors.Is(err, pgx.ErrNoRows) {
		return key, err
	}
	if key, err = push.NewKey(); err != nil {
		return "", err
	}
	if _, err := s.db.Exec(ctx, `insert into push_keys (private_key) values ($1) on conflict do nothing`, key); err != nil {
		return "", err
	}
	return read()
}

func (s *PushStore) Devices(ctx context.Context, userID string) ([]PushDevice, error) {
	rows, err := s.db.Query(ctx, `
		select id::text, user_id::text, name, (created_at at time zone 'Africa/Lusaka')::date::text, endpoint, p256dh, auth
		from push_devices where user_id = $1 order by created_at desc, id
	`, userID)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (one PushDevice, err error) {
		err = row.Scan(&one.ID, &one.UserID, &one.Name, &one.Since, &one.Device.Endpoint, &one.Device.P256dh, &one.Device.Auth)
		sum := sha256.Sum256([]byte(one.Device.Endpoint))
		one.Fingerprint = hex.EncodeToString(sum[:])
		return one, err
	})
}

func (s *PushStore) Settings(ctx context.Context, userID string) (PushSettings, error) {
	settings := PushSettings{Bills: true, Tasks: true, RunningShort: true, Bonds: true}
	err := s.db.QueryRow(ctx, `select bills, tasks, running_short, bonds, amounts from push_settings where user_id = $1`, userID).
		Scan(&settings.Bills, &settings.Tasks, &settings.RunningShort, &settings.Bonds, &settings.Amounts)
	if errors.Is(err, pgx.ErrNoRows) {
		err = nil
	}
	return settings, err
}

// SaveSettings changes only what was sent.
func (s *PushStore) SaveSettings(ctx context.Context, userID string, input PushSettingsInput) error {
	_, err := s.db.Exec(ctx, `
		insert into push_settings (user_id, bills, tasks, running_short, bonds, amounts)
		values ($1, coalesce($2, true), coalesce($3, true), coalesce($4, true), coalesce($5, true), coalesce($6, false))
		on conflict (user_id) do update set
		  bills = coalesce($2, push_settings.bills), tasks = coalesce($3, push_settings.tasks),
		  running_short = coalesce($4, push_settings.running_short), bonds = coalesce($5, push_settings.bonds),
		  amounts = coalesce($6, push_settings.amounts)
	`, userID, input.Bills, input.Tasks, input.RunningShort, input.Bonds, input.Amounts)
	return err
}

// AddDevice takes the browser over from whoever had it before: the two share
// it, and only the one now signed in should be told things on it.
func (s *PushStore) AddDevice(ctx context.Context, userID string, input PushDeviceInput) error {
	device := push.Device{Endpoint: input.Endpoint, P256dh: input.P256dh, Auth: input.Auth}
	if err := device.Check(); err != nil {
		return invalid("%s", err)
	}
	name := strings.Join(strings.Fields(input.Name), " ")
	if name == "" {
		name = "A browser"
	}
	if utf8.RuneCountInString(name) > 60 {
		return invalid("the name of a device can be up to 60 letters")
	}
	return pgx.BeginFunc(ctx, s.db, func(tx pgx.Tx) error {
		// Someone else's mornings are not this person's.
		if _, err := tx.Exec(ctx, `delete from push_devices where endpoint = $1 and user_id <> $2`, device.Endpoint, userID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
			insert into push_devices (user_id, endpoint, p256dh, auth, name) values ($1, $2, $3, $4, $5)
			on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, name = excluded.name
		`, userID, device.Endpoint, device.P256dh, device.Auth, name); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `
			delete from push_devices where id in (select id from push_devices where user_id = $1 order by created_at desc, id offset $2)
		`, userID, maxPushDevices)
		return err
	})
}

func (s *PushStore) RemoveDevice(ctx context.Context, userID, id string) error {
	tag, err := s.db.Exec(ctx, `delete from push_devices where user_id = $1 and id::text = $2`, userID, id)
	if err == nil && tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return err
}

// Recipients are the people with somewhere to send to.
func (s *PushStore) Recipients(ctx context.Context) ([]string, error) {
	rows, err := s.db.Query(ctx, `select u.id::text from users u where u.is_active and exists (select 1 from push_devices d where d.user_id = u.id) order by u.id`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// Claim is true for the one caller who may send a device its morning message.
func (s *PushStore) Claim(ctx context.Context, deviceID, day string) (bool, error) {
	tag, err := s.db.Exec(ctx, `insert into push_sent (device_id, day) select id, $2::date from push_devices where id = $1 on conflict do nothing`, deviceID, day)
	return err == nil && tag.RowsAffected() == 1, err
}

// Release lets one that failed be tried again.
func (s *PushStore) Release(ctx context.Context, deviceID, day string) error {
	_, err := s.db.Exec(ctx, `delete from push_sent where device_id = $1 and day = $2::date`, deviceID, day)
	return err
}

// Sweep forgets the mornings that no longer matter.
func (s *PushStore) Sweep(ctx context.Context, before string) error {
	_, err := s.db.Exec(ctx, `delete from push_sent where day < $1::date`, before)
	return err
}

// NewShortage is whether this is not the one already warned about.
func (s *PushStore) NewShortage(ctx context.Context, userID, from string) (bool, error) {
	var told *string
	err := s.db.QueryRow(ctx, `select short_from::text from push_settings where user_id = $1`, userID).Scan(&told)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return false, err
	}
	return told == nil || daysApart(*told, from) > sameShortageDays, nil
}

// NoteShortage moves with the shortage: one that goes on is first short on a
// later day each morning, and is still the same one.
func (s *PushStore) NoteShortage(ctx context.Context, userID, from string) error {
	_, err := s.db.Exec(ctx, `
		insert into push_settings (user_id, short_from) values ($1, $2::date)
		on conflict (user_id) do update set short_from = excluded.short_from
	`, userID, from)
	return err
}

// BondPaymentDue is a payment from a bond that should arrive on a day.
type BondPaymentDue struct {
	Name        string
	AmountMinor int64
	Currency    string
}

func (s *PlanningStore) BondPaymentsOn(ctx context.Context, userID, date string) ([]BondPaymentDue, error) {
	return collect[BondPaymentDue](ctx, s.db, `
		select b.name, sum(f.net_amount_minor)::bigint, b.currency
		from bond_cashflows f join assets b on b.id = f.asset_id
		where b.user_id = $1 and f.status = 'projected' and f.net_amount_minor > 0 and f.scheduled_date = $2::date
		group by b.id order by b.name, b.id
	`, userID, date)
}

// RunningShort is when the forecast made on a day says money may run out, or nil.
func (s *PlanningStore) RunningShort(ctx context.Context, userID, date string) (*RunningShort, error) {
	return s.runningShort(ctx, userID, date)
}
