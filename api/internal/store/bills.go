package store

import (
	"cmp"
	"context"
	"errors"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
)

// billsAhead is how many days before it is due a bill shows on Today.
const billsAhead = 7

type Bill struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	// Nil when it is a different amount each time.
	AmountMinor *int64  `json:"amountMinor"`
	Currency    string  `json:"currency"`
	AccountID   *string `json:"accountId"`
	CategoryID  *string `json:"categoryId"`
	Frequency   string  `json:"frequency"`
	// The earliest due date that is neither paid nor skipped.
	NextDue string `json:"nextDue"`
	// How many have gone by unpaid, counting that one.
	OverdueCount int     `json:"overdueCount"`
	LastPaidOn   *string `json:"lastPaidOn"`
}

// CalendarBill is one due date of a bill.
type CalendarBill struct {
	BillID      string  `json:"billId"`
	Name        string  `json:"name"`
	Day         string  `json:"day"`
	AmountMinor *int64  `json:"amountMinor"`
	Currency    string  `json:"currency"`
	AccountID   *string `json:"accountId"`
	CategoryID  *string `json:"categoryId"`
	Paid        bool    `json:"paid"`
}

// BillInput leaves out what is not to change.
type BillInput struct {
	Name *string `json:"name"`
	// Zero for a bill that is a different amount each time.
	AmountMinor *int64    `json:"amountMinor"`
	Currency    *string   `json:"currency"`
	AccountID   Clearable `json:"accountId"`
	CategoryID  Clearable `json:"categoryId"`
	Frequency   *string   `json:"frequency"`
	NextDue     *string   `json:"nextDue"`
}

// billPayment is what became of one due date.
type billPayment struct {
	BillID, DueDate string
	// Nil when it was skipped.
	AmountMinor *int64
	Currency    *string
}

type billSchedule struct {
	Bill
	startsOn time.Time
	settled  map[string]billPayment
}

// billDue is the due date n periods after the first. A month too short for the
// day uses its last one.
func billDue(start time.Time, frequency string, n int) time.Time {
	months := map[string]int{"monthly": 1, "quarterly": 3, "termly": 4, "yearly": 12}[frequency] * n
	if months == 0 {
		return start.AddDate(0, 0, 7*n)
	}
	return monthsAfter(start, months)
}

// monthsAfter keeps to the month it is meant to be in: a month after 31 January
// is the last day of February, where AddDate would say 3 March.
func monthsAfter(start time.Time, months int) time.Time {
	first := time.Date(start.Year(), start.Month()+time.Month(months), 1, 0, 0, 0, 0, time.UTC)
	return first.AddDate(0, 0, min(start.Day(), first.AddDate(0, 1, -1).Day())-1)
}

// dueUntil is every due date up to and including a day.
func (b billSchedule) dueUntil(last string) []string {
	var days []string
	for n := 0; ; n++ {
		day := billDue(b.startsOn, b.Frequency, n).Format(time.DateOnly)
		if day > last {
			return days
		}
		days = append(days, day)
	}
}

func (b billSchedule) falls(day string) bool {
	// Anything else could be a day no due date ever comes after.
	if date, err := time.Parse(time.DateOnly, day); err != nil || date.Year() >= 2100 {
		return false
	}
	return slices.Contains(b.dueUntil(day), day)
}

// on is the bill as it stands on a day.
func (b billSchedule) on(date string) Bill {
	bill := b.Bill
	for n := 0; bill.NextDue == ""; n++ {
		if day := billDue(b.startsOn, b.Frequency, n).Format(time.DateOnly); !b.isSettled(day) {
			bill.NextDue = day
		}
	}
	for _, day := range b.dueUntil(date) {
		if day < date && !b.isSettled(day) {
			bill.OverdueCount++
		}
	}
	return bill
}

func (b billSchedule) isSettled(day string) bool {
	_, ok := b.settled[day]
	return ok
}

// schedules reads all of a person's bills, or one of them.
func (s *PlanningStore) schedules(ctx context.Context, db planningDB, userID, id string) ([]billSchedule, error) {
	rows, err := collect[struct {
		ID, Name              string
		AmountMinor           *int64
		Currency              string
		AccountID, CategoryID *string
		Frequency             string
		StartsOn              time.Time
		LastPaidOn            *string
	}](ctx, db, `
		select b.id::text, b.name, b.amount_minor, b.currency, b.account_id::text, b.category_id::text, b.frequency, b.starts_on,
		       (select max(t.transaction_date)::text from bill_payments p join transactions t on t.id = p.transaction_id
		        where p.bill_id = b.id and t.deleted_at is null)
		from bills b where b.user_id = $1 and ($2 = '' or b.id::text = lower($2))
		order by b.created_at, b.id
	`, userID, id)
	if err != nil {
		return nil, err
	}
	payments, err := collect[billPayment](ctx, db, `
		select p.bill_id::text, p.due_date::text, t.amount::bigint, t.currency
		from bill_payments p left join transactions t on t.id = p.transaction_id
		where p.user_id = $1 and ($2 = '' or p.bill_id::text = lower($2)) and (p.transaction_id is null or t.deleted_at is null)
	`, userID, id)
	if err != nil {
		return nil, err
	}
	bills := make([]billSchedule, len(rows))
	for i, row := range rows {
		bills[i] = billSchedule{
			Bill: Bill{ID: row.ID, Name: row.Name, AmountMinor: row.AmountMinor, Currency: row.Currency, AccountID: row.AccountID,
				CategoryID: row.CategoryID, Frequency: row.Frequency, LastPaidOn: row.LastPaidOn},
			startsOn: row.StartsOn, settled: map[string]billPayment{},
		}
		for _, payment := range payments {
			if payment.BillID == row.ID {
				bills[i].settled[payment.DueDate] = payment
			}
		}
	}
	return bills, nil
}

// Bills are in the order they have to be paid.
func (s *PlanningStore) Bills(ctx context.Context, userID, date string) ([]Bill, error) {
	schedules, err := s.schedules(ctx, s.db, userID, "")
	if err != nil {
		return nil, err
	}
	bills := make([]Bill, len(schedules))
	for i, schedule := range schedules {
		bills[i] = schedule.on(date)
	}
	slices.SortStableFunc(bills, func(a, b Bill) int { return cmp.Compare(a.NextDue, b.NextDue) })
	return bills, nil
}

func (s *PlanningStore) billsSoon(ctx context.Context, userID, date string) ([]Bill, error) {
	return s.billsWithin(ctx, userID, date, billsAhead)
}

// billsWithin are those that are late or due within so many days.
func (s *PlanningStore) billsWithin(ctx context.Context, userID, date string, ahead int) ([]Bill, error) {
	bills, err := s.Bills(ctx, userID, date)
	if err != nil {
		return nil, err
	}
	day, err := time.Parse(time.DateOnly, date)
	if err != nil {
		return nil, err
	}
	last := day.AddDate(0, 0, ahead).Format(time.DateOnly)
	return slices.DeleteFunc(bills, func(bill Bill) bool { return bill.NextDue > last }), nil
}

// calendarBills leaves out what was skipped: there is nothing to do or to look
// back on.
func (s *PlanningStore) calendarBills(ctx context.Context, userID, from, to string) ([]CalendarBill, error) {
	schedules, err := s.schedules(ctx, s.db, userID, "")
	if err != nil {
		return nil, err
	}
	found := []CalendarBill{}
	for _, bill := range schedules {
		one := CalendarBill{BillID: bill.ID, Name: bill.Name, AmountMinor: bill.AmountMinor, Currency: bill.Currency, AccountID: bill.AccountID, CategoryID: bill.CategoryID}
		for _, day := range bill.dueUntil(to) {
			if day >= from && !bill.isSettled(day) {
				one.Day = day
				found = append(found, one)
			}
		}
		// From the payments and not the schedule, which may have changed since.
		for day, payment := range bill.settled {
			if from <= day && day <= to && payment.AmountMinor != nil {
				paid := one
				paid.Day, paid.Paid, paid.AmountMinor, paid.Currency = day, true, payment.AmountMinor, *payment.Currency
				found = append(found, paid)
			}
		}
	}
	slices.SortFunc(found, func(a, b CalendarBill) int {
		return cmp.Or(cmp.Compare(a.Day, b.Day), cmp.Compare(a.Name, b.Name), cmp.Compare(a.BillID, b.BillID))
	})
	return found, nil
}

func (s *PlanningStore) Bill(ctx context.Context, userID, id, date string) (Bill, error) {
	schedule, err := s.schedule(ctx, s.db, userID, id)
	if err != nil {
		return Bill{}, err
	}
	return schedule.on(date), nil
}

func (s *PlanningStore) schedule(ctx context.Context, db planningDB, userID, id string) (billSchedule, error) {
	// An empty id would read them all.
	if !IsID(id) {
		return billSchedule{}, ErrNotFound
	}
	bills, err := s.schedules(ctx, db, userID, id)
	if err != nil {
		return billSchedule{}, err
	}
	if len(bills) == 0 {
		return billSchedule{}, ErrNotFound
	}
	return bills[0], nil
}

const maxBillMinor = 1_000_000_000_000

func (input *BillInput) check(date string) error {
	if err := errors.Join(
		checkText("name", input.Name, 200, true),
		checkLink("account", input.AccountID),
		checkLink("category", input.CategoryID),
		checkChoice("frequency", input.Frequency, "weekly", "monthly", "quarterly", "termly", "yearly"),
	); err != nil {
		return err
	}
	if input.AmountMinor != nil && (*input.AmountMinor < 0 || *input.AmountMinor > maxBillMinor) {
		return invalid("enter an amount above zero, or leave it empty")
	}
	if input.NextDue != nil {
		due, err := time.Parse(time.DateOnly, *input.NextDue)
		if err != nil {
			return invalid("the next due date must be a date written as YYYY-MM-DD")
		}
		today, err := time.Parse(time.DateOnly, date)
		if err != nil {
			return err
		}
		// Further back, a weekly bill would arrive with a year of them unpaid.
		if due.Before(today.AddDate(0, -3, 0)) || due.After(today.AddDate(5, 0, 0)) {
			return invalid("the next due date must be within the last three months or the next five years")
		}
	}
	return nil
}

// billLinks checks that the account and category are the person's own, and
// answers with the account's currency, which is the one the bill is paid in.
func billLinks(ctx context.Context, tx pgx.Tx, userID string, input BillInput) (string, error) {
	currency := ""
	if input.AccountID.set() {
		err := tx.QueryRow(ctx, `select currency from accounts where user_id = $1 and id = $2 and archived_at is null for key share`, userID, input.AccountID.value).Scan(&currency)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", invalid("that account no longer exists or is closed")
		} else if err != nil {
			return "", err
		}
	}
	if input.CategoryID.set() {
		var id string
		err := tx.QueryRow(ctx, `select id::text from categories where user_id = $1 and id = $2 for key share`, userID, input.CategoryID.value).Scan(&id)
		if errors.Is(err, pgx.ErrNoRows) {
			return "", invalid("that category no longer exists")
		} else if err != nil {
			return "", err
		}
	}
	return currency, nil
}

func (s *PlanningStore) CreateBill(ctx context.Context, tx pgx.Tx, userID, date string, input BillInput) (string, error) {
	if input.Name == nil || input.Frequency == nil || input.NextDue == nil || input.Currency == nil {
		return "", invalid("name, frequency, next due date and currency are required")
	}
	if err := input.check(date); err != nil {
		return "", err
	}
	currency, err := billLinks(ctx, tx, userID, input)
	if err != nil {
		return "", err
	}
	id := ""
	err = tx.QueryRow(ctx, `
		insert into bills (user_id, name, amount_minor, currency, account_id, category_id, frequency, starts_on)
		values ($1, $2, nullif($3::bigint, 0), $4, nullif($5, '')::uuid, nullif($6, '')::uuid, $7, $8::date) returning id::text
	`, userID, input.Name, input.AmountMinor, cmp.Or(currency, *input.Currency), input.AccountID.value, input.CategoryID.value, input.Frequency, input.NextDue).Scan(&id)
	return id, planningError(err)
}

func (s *PlanningStore) UpdateBill(ctx context.Context, userID, id, date string, input BillInput) (Bill, error) {
	if err := input.check(date); err != nil {
		return Bill{}, err
	}
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Bill{}, err
	}
	defer tx.Rollback(ctx)
	bill, err := s.lockBill(ctx, tx, userID, id)
	if err != nil {
		return Bill{}, err
	}
	currency, err := billLinks(ctx, tx, userID, input)
	if err != nil {
		return Bill{}, err
	}
	if currency == "" && input.Currency != nil {
		currency = *input.Currency
	}
	// Counted afresh from the next one when the schedule changes. What was paid
	// before that keeps the dates it was due on.
	var startsOn *string
	next := bill.on(date).NextDue
	if input.Frequency != nil && *input.Frequency != bill.Frequency {
		startsOn = &next
	}
	if input.NextDue != nil && *input.NextDue != next {
		startsOn = input.NextDue
	}
	if _, err := tx.Exec(ctx, `
		update bills set name = coalesce($3, name),
		  amount_minor = case when $4::bigint is null then amount_minor else nullif($4::bigint, 0) end,
		  currency = coalesce(nullif($5, ''), currency),
		  account_id = case when $6::text is null then account_id else nullif($6, '')::uuid end,
		  category_id = case when $7::text is null then category_id else nullif($7, '')::uuid end,
		  frequency = coalesce($8, frequency), starts_on = coalesce($9::date, starts_on)
		where user_id = $1 and id = $2
	`, userID, id, input.Name, input.AmountMinor, currency, input.AccountID.value, input.CategoryID.value, input.Frequency, startsOn); err != nil {
		return Bill{}, planningError(err)
	}
	// Asked for by name, a date that was skipped is wanted after all.
	if startsOn != nil {
		if _, err := tx.Exec(ctx, `delete from bill_payments where bill_id = $1 and due_date >= $2::date and transaction_id is null`, bill.ID, startsOn); err != nil {
			return Bill{}, planningError(err)
		}
	}
	if bill, err = s.schedule(ctx, tx, userID, id); err != nil {
		return Bill{}, err
	}
	return bill.on(date), tx.Commit(ctx)
}

// lockBill lets one payment or change through at a time.
func (s *PlanningStore) lockBill(ctx context.Context, tx pgx.Tx, userID, id string) (billSchedule, error) {
	if !IsID(id) {
		return billSchedule{}, ErrNotFound
	}
	var locked string
	if err := tx.QueryRow(ctx, `select id::text from bills where user_id = $1 and id = $2 for update`, userID, id).Scan(&locked); err != nil {
		return billSchedule{}, planningError(err)
	}
	return s.schedule(ctx, tx, userID, locked)
}

func (s *PlanningStore) DeleteBill(ctx context.Context, userID, id string) error {
	return s.change(ctx, `delete from bills where user_id = $1 and id = $2`, userID, id)
}

const settleBill = `
	insert into bill_payments (bill_id, user_id, due_date, transaction_id) values ($1, $2, $3::date, $4)
	on conflict (bill_id, due_date) do update set transaction_id = excluded.transaction_id`

// SkipBill passes over one due date, or takes that back.
func (s *PlanningStore) SkipBill(ctx context.Context, userID, id, date, due string, skipped bool) (Bill, error) {
	tx, err := s.db.Begin(ctx)
	if err != nil {
		return Bill{}, err
	}
	defer tx.Rollback(ctx)
	bill, err := s.lockBill(ctx, tx, userID, id)
	if err != nil {
		return Bill{}, err
	}
	if payment, ok := bill.settled[due]; ok && payment.AmountMinor != nil {
		return Bill{}, errBillPaid
	}
	if skipped {
		if !bill.falls(due) {
			return Bill{}, invalid("this bill is not due on that day")
		}
		_, err = tx.Exec(ctx, settleBill, bill.ID, userID, due, nil)
	} else {
		_, err = tx.Exec(ctx, `delete from bill_payments where bill_id = $1 and due_date::text = $2 and transaction_id is null`, bill.ID, due)
	}
	if err != nil {
		return Bill{}, planningError(err)
	}
	if bill, err = s.schedule(ctx, tx, userID, id); err != nil {
		return Bill{}, err
	}
	return bill.on(date), tx.Commit(ctx)
}

var errBillPaid = invalid("this bill is already recorded as paid for that date")

// PayBill says which bill an entry just recorded has paid. A bill deleted or
// rescheduled since, on another device or while this one was offline, is no
// reason to refuse the entry: the money was still spent.
func (s *PlanningStore) PayBill(ctx context.Context, tx pgx.Tx, userID, id, due, transactionID string) error {
	bill, err := s.lockBill(ctx, tx, userID, id)
	if errors.Is(err, ErrNotFound) {
		return nil
	} else if err != nil {
		return err
	}
	if payment, ok := bill.settled[due]; ok && payment.AmountMinor != nil {
		return errBillPaid
	} else if !ok && !bill.falls(due) {
		return nil
	}
	_, err = tx.Exec(ctx, settleBill, bill.ID, userID, due, transactionID)
	return err
}
