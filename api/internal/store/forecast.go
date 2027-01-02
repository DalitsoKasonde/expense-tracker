package store

import (
	"cmp"
	"context"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

const (
	forecastDays = 60
	// How far back says what is usually spent.
	everydayDays = 90
	// How long money that has not arrived, or a bond payment nobody confirmed,
	// is still counted on.
	lateDays = 7
	// The furthest a bill is suggested to wait.
	waitDays = 14
)

// Forecast is what there is likely to be to spend, day by day.
type Forecast struct {
	Date     string `json:"date"`
	Currency string `json:"currency"`
	// What can be spent now. Savings are not in it.
	StartMinor int64 `json:"startMinor"`
	// Taken off every day after this one.
	EverydayMinor      int64           `json:"everydayMinor"`
	UsualEverydayMinor int64           `json:"usualEverydayMinor"`
	EverydayIsSet      bool            `json:"everydayIsSet"`
	Days               []ForecastDay   `json:"days"`
	Events             []ForecastEvent `json:"events"`
	Lowest             ForecastDay     `json:"lowest"`
	Short              *ForecastShort  `json:"short"`
	// Bills that change each time and were never paid, so they are not in it.
	UnknownBills []string         `json:"unknownBills"`
	Income       []ExpectedIncome `json:"income"`
	Suggestion   *IncomeSeen      `json:"suggestion"`
	// Money to spend that is left out because it is in another currency.
	OtherCurrencies []string `json:"otherCurrencies"`
}

// ForecastDay is what is left at the end of a day.
type ForecastDay struct {
	Day          string `json:"day"`
	BalanceMinor int64  `json:"balanceMinor"`
}

type ForecastEvent struct {
	Day string `json:"day"`
	// "bill", "income", "bond", or "entry" for one already recorded with a later date.
	Kind string `json:"kind"`
	Name string `json:"name"`
	// Below zero for what goes out.
	AmountMinor int64 `json:"amountMinor"`
	// The day it was meant for, when that has gone by.
	WasDue *string `json:"wasDue"`
	// What was paid last time, for a bill that changes.
	Estimated bool `json:"estimated"`
}

// ForecastShort is when the money may run out.
type ForecastShort struct {
	// The first day below zero.
	From string `json:"from"`
	// The worst day, and by how much.
	Day        string `json:"day"`
	ShortMinor int64  `json:"shortMinor"`
	// When it is over and what arrives then, if it is in sight.
	UntilDay  *string      `json:"untilDay"`
	UntilName *string      `json:"untilName"`
	Advice    *BillCanWait `json:"advice"`
}

// BillCanWait is a bill that, paid later, would keep the money above zero.
type BillCanWait struct {
	Name string `json:"name"`
	Day  string `json:"day"`
	// What has arrived by then.
	After string `json:"after"`
}

type ExpectedIncome struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	AmountMinor int64  `json:"amountMinor"`
	Currency    string `json:"currency"`
	Frequency   string `json:"frequency"`
	StartsOn    string `json:"-"`
	// The next one that has not arrived. Nil when there are no more.
	NextOn *string `json:"nextOn"`
}

// IncomeSeen is an amount that has arrived month after month.
type IncomeSeen struct {
	Name        string `json:"name"`
	AmountMinor int64  `json:"amountMinor"`
	// The day of the month it last came on, and when it should come next.
	LastOn string `json:"lastOn"`
	NextOn string `json:"nextOn"`
}

type ExpectedIncomeInput struct {
	Name        *string `json:"name"`
	AmountMinor *int64  `json:"amountMinor"`
	Currency    *string `json:"currency"`
	Frequency   *string `json:"frequency"`
	NextOn      *string `json:"nextOn"`
}

// received is money that came in, or is recorded as coming.
type received struct {
	Day, Name   string
	AmountMinor int64
}

// spent is an ordinary expense that was not recorded as paying a bill.
type spent struct {
	Day, Note   string
	CategoryID  *string
	AmountMinor int64
}

// forecastParts is everything a forecast is worked out from, in one currency.
type forecastParts struct {
	date       string
	startMinor int64
	bills      []billSchedule
	income     []ExpectedIncome
	received   []received
	// Bond payments still to come, and entries recorded with a later date.
	bonds, entries []ForecastEvent
	spent          []spent
	everydayMinor  *int64
	declined       []int64
}

func dayAfter(day string, days int) string {
	date, _ := time.Parse(time.DateOnly, day)
	return date.AddDate(0, 0, days).Format(time.DateOnly)
}

func daysApart(a, b string) int {
	from, _ := time.Parse(time.DateOnly, a)
	to, _ := time.Parse(time.DateOnly, b)
	return int(math.Abs(to.Sub(from).Hours()) / 24)
}

// near is whether two amounts are within a share of each other.
func near(a, b int64, share float64) bool {
	return math.Abs(float64(a-b)) <= share*float64(max(a, b))
}

// incomeDue is every date of an income between two days.
func incomeDue(income ExpectedIncome, from, to string) []string {
	start, err := time.Parse(time.DateOnly, income.StartsOn)
	if err != nil {
		return nil
	}
	var days []string
	for n := 0; ; n++ {
		day := billDue(start, income.Frequency, n).Format(time.DateOnly)
		if day > to {
			return days
		}
		if day >= from {
			days = append(days, day)
		}
		if income.Frequency == "once" {
			return days
		}
	}
}

type incomeDate struct {
	index int
	day   string
}

// stillToArrive leaves out the dates that were met. Pay comes a few days early
// or late and is seldom the same to the ngwee, so an entry meets the date it is
// closest to in amount, and only one of them.
func (p forecastParts) stillToArrive(to string) []incomeDate {
	used := make([]bool, len(p.received))
	var waiting []incomeDate
	for i, income := range p.income {
		window := lateDays
		if income.Frequency == "weekly" {
			window = 3
		}
		// Those before the ones that count come first, to claim what paid them.
		for _, day := range incomeDue(income, dayAfter(p.date, -3*lateDays), to) {
			best := -1
			for j, one := range p.received {
				if used[j] || daysApart(one.Day, day) > window || !near(one.AmountMinor, income.AmountMinor, 0.3) {
					continue
				}
				if best < 0 || abs(one.AmountMinor-income.AmountMinor) < abs(p.received[best].AmountMinor-income.AmountMinor) {
					best = j
				}
			}
			if best >= 0 {
				used[best] = true
			} else if day >= dayAfter(p.date, -lateDays) {
				waiting = append(waiting, incomeDate{i, day})
			}
		}
	}
	return waiting
}

func abs(n int64) int64 { return max(n, -n) }

// usualEveryday is what goes each day on things that are not bills. Something
// that looks like one of the bills is left out even when it was not recorded as
// paying it, as it will not have been before the bill was set up: counted here
// too, it would come off twice.
func (p forecastParts) usualEveryday() int64 {
	total, first := int64(0), ""
	for _, one := range p.spent {
		if first == "" || one.Day < first {
			first = one.Day
		}
		if slices.ContainsFunc(p.bills, func(bill billSchedule) bool { return looksLike(one, bill) }) {
			continue
		}
		total += one.AmountMinor
	}
	if first == "" {
		return 0
	}
	// Someone who began this week has not spent a week's money every day.
	return total / int64(max(daysApart(first, p.date), lateDays))
}

func looksLike(one spent, bill billSchedule) bool {
	if strings.EqualFold(strings.TrimSpace(one.Note), strings.TrimSpace(bill.Name)) {
		return true
	}
	return bill.AmountMinor != nil && bill.CategoryID != nil && one.CategoryID != nil && *bill.CategoryID == *one.CategoryID && near(one.AmountMinor, *bill.AmountMinor, 0.1)
}

// lastPaid is what a bill cost the last time, in its own currency.
func (b billSchedule) lastPaid() *int64 {
	latest := ""
	var amount *int64
	for day, payment := range b.settled {
		if payment.AmountMinor != nil && *payment.Currency == b.Currency && day > latest {
			latest, amount = day, payment.AmountMinor
		}
	}
	return amount
}

// regularIncome finds an amount that came in each of the last three months and
// that nobody has said anything about yet. The largest is asked about first.
func (p forecastParts) regularIncome() *IncomeSeen {
	var found *IncomeSeen
	earlier := func(from received) (received, bool) {
		for _, one := range p.received {
			if one.Day < from.Day && daysApart(one.Day, from.Day) >= 25 && daysApart(one.Day, from.Day) <= 36 && near(one.AmountMinor, from.AmountMinor, 0.15) {
				return one, true
			}
		}
		return received{}, false
	}
	for _, last := range p.received {
		if last.Day > p.date || daysApart(last.Day, p.date) > 31+lateDays {
			continue
		}
		before, ok := earlier(last)
		if !ok {
			continue
		}
		if _, ok = earlier(before); !ok {
			continue
		}
		known := slices.ContainsFunc(p.income, func(one ExpectedIncome) bool { return near(one.AmountMinor, last.AmountMinor, 0.25) }) ||
			slices.ContainsFunc(p.declined, func(amount int64) bool { return near(amount, last.AmountMinor, 0.25) })
		if known || found != nil && found.AmountMinor >= last.AmountMinor {
			continue
		}
		day, _ := time.Parse(time.DateOnly, last.Day)
		found = &IncomeSeen{Name: last.Name, AmountMinor: last.AmountMinor, LastOn: last.Day, NextOn: monthsAfter(day, 1).Format(time.DateOnly)}
	}
	return found
}

// events is what will move the money, in order. Anything late is put on today:
// it has still to happen.
func (p forecastParts) events(last string) (events []ForecastEvent, unknown []string) {
	add := func(event ForecastEvent) {
		if event.Day < p.date {
			due := event.Day
			event.WasDue, event.Day = &due, p.date
		}
		events = append(events, event)
	}
	for _, bill := range p.bills {
		amount := bill.AmountMinor
		if amount == nil {
			amount = bill.lastPaid()
		}
		for _, day := range bill.dueUntil(last) {
			if bill.isSettled(day) {
				continue
			}
			if amount == nil {
				unknown = append(unknown, bill.Name)
				break
			}
			add(ForecastEvent{Day: day, Kind: "bill", Name: bill.Name, AmountMinor: -*amount, Estimated: bill.AmountMinor == nil})
		}
	}
	for _, one := range p.stillToArrive(last) {
		add(ForecastEvent{Day: one.day, Kind: "income", Name: p.income[one.index].Name, AmountMinor: p.income[one.index].AmountMinor})
	}
	for _, event := range append(slices.Clone(p.bonds), p.entries...) {
		add(event)
	}
	slices.SortStableFunc(events, func(a, b ForecastEvent) int {
		return cmp.Or(cmp.Compare(a.Day, b.Day), cmp.Compare(b.AmountMinor, a.AmountMinor))
	})
	return events, unknown
}

// balances is what is left at the end of each day. Today's own spending is
// already in the balance, so the everyday amount starts tomorrow.
func (p forecastParts) balances(events []ForecastEvent, everyday int64) []ForecastDay {
	days := make([]ForecastDay, forecastDays+1)
	balance := p.startMinor
	for n := range days {
		day := dayAfter(p.date, n)
		if n > 0 {
			balance -= everyday
		}
		for _, event := range events {
			if event.Day == day {
				balance += event.AmountMinor
			}
		}
		days[n] = ForecastDay{day, balance}
	}
	return days
}

func lowestDay(days []ForecastDay) ForecastDay {
	return slices.MinFunc(days, func(a, b ForecastDay) int { return cmp.Compare(a.BalanceMinor, b.BalanceMinor) })
}

// short says when the money runs out and whether one bill waiting would stop it.
func (p forecastParts) short(events []ForecastEvent, days []ForecastDay, everyday int64) *ForecastShort {
	first := slices.IndexFunc(days, func(day ForecastDay) bool { return day.BalanceMinor < 0 })
	if first < 0 {
		return nil
	}
	rest := days[first:]
	length := slices.IndexFunc(rest, func(day ForecastDay) bool { return day.BalanceMinor >= 0 })
	if length < 0 {
		length = len(rest)
	}
	worst := lowestDay(rest[:length])
	short := &ForecastShort{From: days[first].Day, Day: worst.Day, ShortMinor: -worst.BalanceMinor}
	// The largest that arrives on a day, which is the first one in it.
	arrives := func(day string) *ForecastEvent {
		for i := range events {
			if events[i].Day == day && events[i].AmountMinor > 0 {
				return &events[i]
			}
		}
		return nil
	}
	if length < len(rest) {
		if event := arrives(rest[length].Day); event != nil {
			short.UntilDay, short.UntilName = &rest[length].Day, &event.Name
		}
	}
	for wait := 1; wait <= waitDays && short.Advice == nil; wait++ {
		for i, bill := range events {
			later := dayAfter(bill.Day, wait)
			if bill.Kind != "bill" || bill.Day > worst.Day || later > days[len(days)-1].Day {
				continue
			}
			event := arrives(later)
			if event == nil {
				continue
			}
			moved := slices.Clone(events)
			moved[i].Day = later
			if lowestDay(p.balances(moved, everyday)).BalanceMinor >= 0 {
				short.Advice = &BillCanWait{Name: bill.Name, Day: later, After: event.Name}
				break
			}
		}
	}
	return short
}

func (p forecastParts) build() Forecast {
	last := dayAfter(p.date, forecastDays)
	usual := p.usualEveryday()
	everyday := usual
	if p.everydayMinor != nil {
		everyday = *p.everydayMinor
	}
	events, unknown := p.events(last)
	days := p.balances(events, everyday)
	forecast := Forecast{
		Date: p.date, StartMinor: p.startMinor, EverydayMinor: everyday, UsualEverydayMinor: usual, EverydayIsSet: p.everydayMinor != nil,
		Days: days, Events: events, Lowest: lowestDay(days), Short: p.short(events, days, everyday), UnknownBills: unknown, Income: p.income, Suggestion: p.regularIncome(),
	}
	if forecast.Events == nil {
		forecast.Events = []ForecastEvent{}
	}
	if forecast.UnknownBills == nil {
		forecast.UnknownBills = []string{}
	}
	return forecast
}

// withNext says when each income is next expected, looking past the forecast
// for one that comes once a year.
func (p forecastParts) withNext() []ExpectedIncome {
	income := slices.Clone(p.income)
	for _, one := range p.stillToArrive(dayAfter(p.date, 6*366)) {
		if income[one.index].NextOn == nil {
			income[one.index].NextOn = &one.day
		}
	}
	return income
}

func (s *PlanningStore) defaultCurrency(ctx context.Context, userID string) (currency string, err error) {
	err = s.db.QueryRow(ctx, `select coalesce((select default_currency from user_preferences where user_id = $1), 'ZMW')`, userID).Scan(&currency)
	return currency, err
}

// What can be spent, as the available balance counts it.
const spendableSQL = `a.user_id = $1 and a.archived_at is null and a.account_class = 'asset' and a.account_type in ('cash', 'mobile_money', 'bank')`

func (s *PlanningStore) forecastParts(ctx context.Context, userID, currency, date string) (forecastParts, error) {
	parts := forecastParts{date: date}
	last := dayAfter(date, forecastDays)
	err := s.db.QueryRow(ctx, `
		select (coalesce((select sum(a.opening_balance) from accounts a where `+spendableSQL+` and a.currency = $2), 0)
		  + coalesce((select sum(`+accountMovementSQL+`) from accounts a
		      join transactions t on t.user_id = a.user_id and t.currency = a.currency and (t.account_id = a.id or t.destination_account_id = a.id)
		      where `+spendableSQL+` and a.currency = $2 and t.deleted_at is null and t.transaction_date <= $3::date), 0))::bigint
	`, userID, currency, date).Scan(&parts.startMinor)
	if err != nil {
		return parts, err
	}
	schedules, err := s.schedules(ctx, s.db, userID, "")
	if err != nil {
		return parts, err
	}
	parts.bills = slices.DeleteFunc(schedules, func(bill billSchedule) bool { return bill.Currency != currency })
	if parts.income, err = collect[ExpectedIncome](ctx, s.db, `
		select id::text, name, amount_minor, currency, frequency, starts_on::text, null::text from expected_income
		where user_id = $1 and currency = $2 order by amount_minor desc, created_at, id
	`, userID, currency); err != nil {
		return parts, err
	}
	if parts.received, err = collect[received](ctx, s.db, `
		select t.transaction_date::text, coalesce(nullif(btrim(t.note), ''), c.name, 'Income'), t.amount::bigint
		from transactions t left join categories c on c.id = t.category_id and c.user_id = t.user_id
		where t.user_id = $1 and t.currency = $2 and t.deleted_at is null and t.entry_kind = 'income_earned'
		  and t.transaction_date between $3::date and $4::date
		order by t.transaction_date desc, t.created_at desc, t.id
	`, userID, currency, dayAfter(date, -115), last); err != nil {
		return parts, err
	}
	// One that will buy more of the bond, or go to savings, is not to spend.
	if parts.bonds, err = collect[ForecastEvent](ctx, s.db, `
		select f.scheduled_date::text, 'bond', b.name, f.net_amount_minor, null::text, false
		from bond_cashflows f join assets b on b.id = f.asset_id
		where b.user_id = $1 and b.currency = $2 and f.status = 'projected' and f.disposition <> 'reinvest' and f.net_amount_minor > 0
		  and f.scheduled_date between $3::date and $4::date
		  and (f.cash_account_id is null or exists (select 1 from accounts a where a.id = f.cash_account_id and `+spendableSQL+`))
		order by f.scheduled_date, f.id
	`, userID, currency, dayAfter(date, -lateDays), last); err != nil {
		return parts, err
	}
	// A transfer between two accounts that are both for spending comes to nothing.
	if parts.entries, err = collect[ForecastEvent](ctx, s.db, `
		select t.transaction_date::text, 'entry', coalesce(nullif(btrim(t.note), ''), max(c.name), 'Recorded entry'), sum(`+accountMovementSQL+`)::bigint, null::text, false
		from accounts a
		join transactions t on t.user_id = a.user_id and t.currency = a.currency and (t.account_id = a.id or t.destination_account_id = a.id)
		left join categories c on c.id = t.category_id and c.user_id = t.user_id
		where `+spendableSQL+` and a.currency = $2 and t.deleted_at is null and t.transaction_date > $3::date and t.transaction_date <= $4::date
		group by t.id having sum(`+accountMovementSQL+`) <> 0
		order by t.transaction_date, t.created_at, t.id
	`, userID, currency, date, last); err != nil {
		return parts, err
	}
	if parts.spent, err = collect[spent](ctx, s.db, `
		select t.transaction_date::text, t.note, t.category_id::text, t.amount::bigint from transactions t
		where t.user_id = $1 and t.currency = $2 and t.deleted_at is null and t.entry_kind = 'expense_living'
		  and t.transaction_date >= $3::date and t.transaction_date < $4::date
		  and not exists (select 1 from bill_payments p where p.transaction_id = t.id)
	`, userID, currency, dayAfter(date, -everydayDays), date); err != nil {
		return parts, err
	}
	settings, err := collect[struct {
		EverydayMinor *int64
		Declined      []int64
	}](ctx, s.db, `select everyday_minor, declined_minor from forecast_settings where user_id = $1 and currency = $2`, userID, currency)
	if err != nil {
		return parts, err
	}
	if len(settings) > 0 {
		parts.everydayMinor, parts.declined = settings[0].EverydayMinor, settings[0].Declined
	}
	return parts, nil
}

func (s *PlanningStore) Forecast(ctx context.Context, userID, date string) (Forecast, error) {
	currency, err := s.defaultCurrency(ctx, userID)
	if err != nil {
		return Forecast{}, err
	}
	parts, err := s.forecastParts(ctx, userID, currency, date)
	if err != nil {
		return Forecast{}, err
	}
	forecast := parts.build()
	forecast.Currency, forecast.Income = currency, parts.withNext()
	forecast.OtherCurrencies, err = s.currencies(ctx, `
		select distinct a.currency from accounts a where `+spendableSQL+` and a.currency <> $2
		union select currency from expected_income where user_id = $1 and currency <> $2
		union select currency from bills where user_id = $1 and currency <> $2 order by 1
	`, userID, currency)
	return forecast, err
}

func (s *PlanningStore) currencies(ctx context.Context, sql string, args ...any) ([]string, error) {
	rows, err := s.db.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// runningShort is for Today. Without any money expected, a forecast only ever
// goes down, and saying so every day would help nobody.
func (s *PlanningStore) runningShort(ctx context.Context, userID, date string) (*RunningShort, error) {
	currency, err := s.defaultCurrency(ctx, userID)
	if err != nil {
		return nil, err
	}
	parts, err := s.forecastParts(ctx, userID, currency, date)
	if err != nil || len(parts.income) == 0 {
		return nil, err
	}
	if short := parts.build().Short; short != nil {
		return &RunningShort{*short, currency}, nil
	}
	return nil, nil
}

type RunningShort struct {
	ForecastShort
	Currency string `json:"currency"`
}

// SetEveryday says how much to take off each day. Nil goes back to what is usual.
func (s *PlanningStore) SetEveryday(ctx context.Context, userID, date string, amount *int64) (Forecast, error) {
	if amount != nil && (*amount < 0 || *amount > maxBillMinor) {
		return Forecast{}, invalid("enter an amount for each day, or zero")
	}
	currency, err := s.defaultCurrency(ctx, userID)
	if err != nil {
		return Forecast{}, err
	}
	if _, err := s.db.Exec(ctx, `
		insert into forecast_settings (user_id, currency, everyday_minor) values ($1, $2, $3)
		on conflict (user_id, currency) do update set everyday_minor = excluded.everyday_minor
	`, userID, currency, amount); err != nil {
		return Forecast{}, err
	}
	return s.Forecast(ctx, userID, date)
}

// DeclineIncome stops asking about a regular amount.
func (s *PlanningStore) DeclineIncome(ctx context.Context, userID, date string, amount int64) (Forecast, error) {
	if amount <= 0 || amount > maxBillMinor {
		return Forecast{}, invalid("say which amount is not income")
	}
	currency, err := s.defaultCurrency(ctx, userID)
	if err != nil {
		return Forecast{}, err
	}
	if _, err := s.db.Exec(ctx, `
		insert into forecast_settings (user_id, currency, declined_minor) values ($1, $2, array[$3::bigint])
		on conflict (user_id, currency) do update set declined_minor = (array_append(array_remove(forecast_settings.declined_minor, $3), $3))[greatest(1, cardinality(forecast_settings.declined_minor) - 48):]
	`, userID, currency, amount); err != nil {
		return Forecast{}, err
	}
	return s.Forecast(ctx, userID, date)
}
