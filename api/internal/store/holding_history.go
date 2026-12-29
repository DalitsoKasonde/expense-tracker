package store

import (
	"context"
	"math"
	"slices"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

/*
HoldingHistory is what is known about one investment over time, so that its value
can be read for any day.

Lots store only what remains of them now, so what was held earlier is worked out
backwards: shares sold after the day are put back, and lots bought after it are
left out. Starting from what remains means today always agrees with the record.

No price is ever invented. The rules are:

  - An investment that was never valued is carried at what it cost.
  - A valuation covers the purchases and sales it knew about, which makes it a
    price for each share. Selling some takes their part of it away, because that
    money is now in an account.
  - A purchase it did not know about is carried at cost until the next one.
  - A bond is carried at principal, and is worth nothing once that is repaid.
*/
type HoldingHistory struct {
	AssetID    string
	AssetClass string
	// Bonds only.
	principalMinor int64
	issuedOn       string
	bondPurchases  []datedAmount
	redeemedOn     string

	lots       []heldLot // oldest first, the order in which sales use them
	sales      []datedQuantity
	valuations []valuation // oldest first
}

// moment orders things on the same day by when they were recorded: a sale entered
// after a valuation was not part of it.
type moment struct {
	day      string
	recorded time.Time
}

func (m moment) after(other moment) bool {
	if m.day != other.day {
		return m.day > other.day
	}
	return m.recorded.After(other.recorded)
}

func endOf(day string) moment {
	return moment{day: day, recorded: time.Unix(1<<40, 0)}
}

type datedAmount struct {
	moment
	amountMinor int64
}

type valuation struct {
	datedAmount
	// A market price is multiplied by the shares held when it is fetched, but dated
	// by the market, which after a weekend is days earlier. So it covers whatever
	// had been recorded by then, not what was held on its date.
	fromMarket bool
}

// knew reports whether a valuation took a purchase or sale into account. One
// entered later, for an earlier day, was not part of the figure.
func (v valuation) knew(m moment) bool {
	return !m.recorded.After(v.recorded) && (v.fromMarket || m.day <= v.day)
}

type datedQuantity struct {
	moment
	quantity float64
}

type heldLot struct {
	moment
	quantity, remaining float64
	costMinor           int64
}

// ValueOn is what the investment was worth at the end of a day (YYYY-MM-DD).
func (h HoldingHistory) ValueOn(day string) int64 {
	now := endOf(day)
	var valued *valuation
	for index := range h.valuations {
		if h.valuations[index].day <= day {
			valued = &h.valuations[index]
		}
	}
	if h.AssetClass == "bond" {
		return h.bondValueOn(now, valued)
	}

	held := h.heldAt(now)
	if valued == nil {
		return h.costOf(held, nil)
	}
	knew, knewSale := valued.knew, valued.knew
	covered := h.quantityOf(knew, knewSale)
	if covered <= quantityDust {
		// Valued with nothing recorded as held, so its purchases may have been filled
		// in afterwards: the figure was for what was held on the day, whenever that
		// came to be recorded.
		knew = func(m moment) bool { return m.day <= valued.day }
		knewSale = func(m moment) bool { return !m.after(valued.moment) }
		covered = h.quantityOf(knew, knewSale)
	}
	value := h.costOf(held, func(lot heldLot) bool { return !knew(lot.moment) })
	if covered <= quantityDust {
		// Its purchase was never recorded at all.
		return value + valued.amountMinor
	}
	var kept float64
	for index, lot := range h.lots {
		if knew(lot.moment) {
			kept += held[index]
		}
	}
	return value + int64(math.Round(float64(valued.amountMinor)*kept/covered))
}

// quantityDust is less than any real holding, and more than adding up fractions
// of shares can leave behind.
const quantityDust = 1e-9

func (h HoldingHistory) quantityOf(lots, sales func(moment) bool) float64 {
	var total float64
	for _, lot := range h.lots {
		if lots(lot.moment) {
			total += lot.quantity
		}
	}
	for _, sale := range h.sales {
		if sales(sale.moment) {
			total -= sale.quantity
		}
	}
	return total
}

// CostOn is what was paid for the part still held at the end of a day. For a bond
// that is its principal, repaid or not.
func (h HoldingHistory) CostOn(day string) int64 {
	if h.AssetClass == "bond" {
		return h.principalOn(endOf(day))
	}
	return h.costOf(h.heldAt(endOf(day)), nil)
}

func (h HoldingHistory) principalOn(now moment) int64 {
	value := h.principalMinor
	for _, purchase := range h.bondPurchases {
		if purchase.after(now) {
			value -= purchase.amountMinor
		}
	}
	// Older bonds have no purchase entry; those count from their issue date.
	if h.issuedOn > now.day {
		value -= h.unexplainedPrincipal()
	}
	return max(value, 0)
}

func (h HoldingHistory) bondValueOn(now moment, valued *valuation) int64 {
	if h.redeemedOn != "" && h.redeemedOn <= now.day {
		return 0
	}
	if valued == nil {
		return h.principalOn(now)
	}
	value := valued.amountMinor
	for _, purchase := range h.bondPurchases {
		if !valued.knew(purchase.moment) && !purchase.after(now) {
			value += purchase.amountMinor
		}
	}
	return value
}

// unexplainedPrincipal is the part of a bond that no purchase entry accounts for.
func (h HoldingHistory) unexplainedPrincipal() int64 {
	left := h.principalMinor
	for _, purchase := range h.bondPurchases {
		left -= purchase.amountMinor
	}
	return max(left, 0)
}

// heldAt returns how much of each lot was held at a moment.
func (h HoldingHistory) heldAt(at moment) []float64 {
	held := make([]float64, len(h.lots))
	for index, lot := range h.lots {
		held[index] = lot.remaining
	}
	if used, ok := h.lotsUsed(); ok {
		for sale, lots := range used {
			if h.sales[sale].after(at) {
				for index, quantity := range lots {
					held[index] += quantity
				}
			}
		}
	} else {
		// The record does not add up, so which lots a sale used is not known. The
		// newest are the likeliest to have been used last.
		var sold float64
		for _, sale := range h.sales {
			if sale.after(at) {
				sold += sale.quantity
			}
		}
		for index := len(h.lots) - 1; index >= 0 && sold > 0; index-- {
			returned := math.Min(sold, h.lots[index].quantity-held[index])
			held[index] += returned
			sold -= returned
		}
	}
	for index, lot := range h.lots {
		if lot.after(at) {
			held[index] = 0
		}
	}
	return held
}

// lotsUsed works out how much each sale took from each lot, by going through them
// as they were recorded: a sale uses the oldest of the lots known by then, so one
// entered later for an earlier day was not used by it. It reports false if that
// does not end at what the lots say remains.
func (h HoldingHistory) lotsUsed() ([]map[int]float64, bool) {
	order := make([]int, len(h.sales))
	for index := range order {
		order[index] = index
	}
	slices.SortStableFunc(order, func(a, b int) int { return h.sales[a].recorded.Compare(h.sales[b].recorded) })
	left := make([]float64, len(h.lots))
	for index, lot := range h.lots {
		left[index] = lot.quantity
	}
	used := make([]map[int]float64, len(h.sales))
	for _, sale := range order {
		used[sale] = map[int]float64{}
		wanted := h.sales[sale].quantity
		for index, lot := range h.lots {
			if wanted <= 0 {
				break
			}
			if left[index] <= 0 || lot.recorded.After(h.sales[sale].recorded) {
				continue
			}
			taken := math.Min(wanted, left[index])
			used[sale][index] = taken
			left[index] -= taken
			wanted -= taken
		}
	}
	for index, lot := range h.lots {
		if math.Abs(left[index]-lot.remaining) > 1e-6 {
			return nil, false
		}
	}
	return used, true
}

func (h HoldingHistory) costOf(held []float64, include func(heldLot) bool) int64 {
	var total int64
	for index, lot := range h.lots {
		if lot.quantity > 0 && (include == nil || include(lot)) {
			total += int64(math.Round(float64(lot.costMinor) * held[index] / lot.quantity))
		}
	}
	return total
}

// LoadHoldingHistories reads every investment a person has in one currency, or
// only one of them when assetID is given.
func LoadHoldingHistories(ctx context.Context, db *pgxpool.Pool, userID, currency, assetID string) (map[string]HoldingHistory, error) {
	histories := map[string]HoldingHistory{}
	collect := func(query string, scan func(row pgx.CollectableRow) error) error {
		rows, err := db.Query(ctx, query, userID, currency, assetID)
		if err != nil {
			return err
		}
		_, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (struct{}, error) { return struct{}{}, scan(row) })
		return err
	}
	// Written out for each case: one condition covering both hides the id from the
	// planner, which then reads every lot again for each investment.
	wanted := ` a.user_id = $1 and a.currency = $2 and $3::text = '' `
	if assetID != "" {
		wanted = ` a.user_id = $1 and a.currency = $2 and a.id = $3::uuid `
	}

	if err := collect(`
		select a.id::text, a.asset_class, coalesce(bp.principal_minor, 0), coalesce(bp.issue_date::text, ''),
		       coalesce((
		         select coalesce(bc.payment_date, bc.scheduled_date)::text
		         from bond_cashflows bc
		         where bc.asset_id = a.id and bc.event_type = 'principal_redemption' and bc.status = 'posted'
		         limit 1
		       ), '')
		from assets a
		left join bond_positions bp on bp.asset_id = a.id
		where `+wanted, func(row pgx.CollectableRow) error {
		var h HoldingHistory
		err := row.Scan(&h.AssetID, &h.AssetClass, &h.principalMinor, &h.issuedOn, &h.redeemedOn)
		histories[h.AssetID] = h
		return err
	}); err != nil {
		return nil, err
	}

	if err := collect(`
		select a.id::text, l.acquisition_date::text, coalesce(t.created_at, l.created_at),
		       l.quantity::float8, l.remaining_quantity::float8, l.total_cost::bigint
		from asset_lots l
		join assets a on a.id = l.asset_id and a.user_id = l.user_id
		left join transactions t on t.id = l.transaction_id
		where `+wanted+`
		order by l.acquisition_date, l.created_at, l.id
	`, func(row pgx.CollectableRow) error {
		var id string
		var lot heldLot
		err := row.Scan(&id, &lot.day, &lot.recorded, &lot.quantity, &lot.remaining, &lot.costMinor)
		h := histories[id]
		h.lots = append(h.lots, lot)
		histories[id] = h
		return err
	}); err != nil {
		return nil, err
	}

	// A bond's purchases carry its principal as the unit price. One with a lot as
	// well is either such a purchase, given a lot by migration 026, or an ordinary
	// one that never became part of the principal. Those with lots come last, and
	// count only while there is principal left for them to explain.
	if err := collect(`
		select a.id::text, t.entry_kind, t.transaction_date::text, t.created_at,
		       coalesce(t.quantity, 0)::float8, coalesce(t.unit_price, t.amount - t.fees)::bigint,
		       exists (select 1 from asset_lots l where l.transaction_id = t.id) as has_lot
		from transactions t
		join assets a on a.id = t.asset_id and a.user_id = t.user_id
		where `+wanted+`
		  and t.deleted_at is null
		  and (t.entry_kind = 'investment_sell' or (t.entry_kind = 'investment_buy' and a.asset_class = 'bond'))
		order by has_lot, t.transaction_date, t.created_at, t.id
	`, func(row pgx.CollectableRow) error {
		var id, kind string
		var at moment
		var quantity float64
		var principal int64
		var hasLot bool
		err := row.Scan(&id, &kind, &at.day, &at.recorded, &quantity, &principal, &hasLot)
		h := histories[id]
		if kind == "investment_sell" {
			h.sales = append(h.sales, datedQuantity{at, quantity})
		} else if !hasLot || principal <= h.unexplainedPrincipal() {
			h.bondPurchases = append(h.bondPurchases, datedAmount{at, principal})
		}
		histories[id] = h
		return err
	}); err != nil {
		return nil, err
	}

	if err := collect(`
		select a.id::text, v.valuation_date::text, v.updated_at, v.current_value_minor, v.source = 'mansa_market'
		from asset_valuations v
		join assets a on a.id = v.asset_id and a.currency = v.currency
		where `+wanted, func(row pgx.CollectableRow) error {
		var id string
		var v valuation
		err := row.Scan(&id, &v.day, &v.recorded, &v.amountMinor, &v.fromMarket)
		h := histories[id]
		h.valuations = append(h.valuations, v)
		histories[id] = h
		return err
	}); err != nil {
		return nil, err
	}
	for _, h := range histories {
		slices.SortFunc(h.valuations, func(a, b valuation) int {
			if a.after(b.moment) {
				return 1
			}
			if b.after(a.moment) {
				return -1
			}
			return 0
		})
	}
	return histories, nil
}
