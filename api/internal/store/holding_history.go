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
  - A valuation covers what was held when it was made. Selling part of that takes
    the same part of the valuation away, because its money is now in an account.
  - Anything bought after the valuation is carried at cost until the next one.
  - A bond is carried at principal, and is worth nothing once that is repaid.
*/
type HoldingHistory struct {
	AssetID    string
	AssetClass string
	// Bonds only.
	principalMinor int64
	bondPurchases  []datedAmount
	redeemedOn     string

	lots       []heldLot // oldest first, the order in which sales use them
	sales      []datedQuantity
	valuations []datedAmount // oldest first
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
	var valued *datedAmount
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
	if len(h.lots) == 0 {
		// Something valued without its purchases ever being recorded.
		return valued.amountMinor
	}
	covered := h.heldAt(valued.moment)
	var before, kept float64
	for index := range covered {
		before += covered[index]
		kept += math.Min(covered[index], held[index])
	}
	value := h.costOf(held, func(lot heldLot) bool { return lot.after(valued.moment) })
	if before > 0 {
		value += int64(math.Round(float64(valued.amountMinor) * kept / before))
	}
	return value
}

func (h HoldingHistory) bondValueOn(now moment, valued *datedAmount) int64 {
	if h.redeemedOn != "" && h.redeemedOn <= now.day {
		return 0
	}
	value := h.principalMinor
	for _, purchase := range h.bondPurchases {
		if purchase.after(now) {
			value -= purchase.amountMinor
		}
	}
	if valued == nil {
		return max(value, 0)
	}
	value = valued.amountMinor
	for _, purchase := range h.bondPurchases {
		if purchase.after(valued.moment) && !purchase.after(now) {
			value += purchase.amountMinor
		}
	}
	return value
}

// heldAt returns how much of each lot was held at a moment.
func (h HoldingHistory) heldAt(at moment) []float64 {
	held := make([]float64, len(h.lots))
	for index, lot := range h.lots {
		held[index] = lot.remaining
	}
	var sold float64
	for _, sale := range h.sales {
		if sale.after(at) {
			sold += sale.quantity
		}
	}
	// Sales use the oldest lots first, so the newest are the last ones they used.
	for index := len(h.lots) - 1; index >= 0 && sold > 0; index-- {
		returned := math.Min(sold, h.lots[index].quantity-held[index])
		held[index] += returned
		sold -= returned
	}
	for index, lot := range h.lots {
		if lot.after(at) {
			held[index] = 0
		}
	}
	return held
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
	const wanted = ` a.user_id = $1 and a.currency = $2 and ($3 = '' or a.id::text = $3) `

	if err := collect(`
		select a.id::text, a.asset_class, coalesce(bp.principal_minor, 0),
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
		err := row.Scan(&h.AssetID, &h.AssetClass, &h.principalMinor, &h.redeemedOn)
		histories[h.AssetID] = h
		return err
	}); err != nil {
		return nil, err
	}

	if err := collect(`
		select a.id::text, l.acquisition_date::text, l.created_at,
		       l.quantity::float8, l.remaining_quantity::float8, l.total_cost::bigint
		from asset_lots l
		join assets a on a.id = l.asset_id and a.user_id = l.user_id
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

	// A bond's purchases carry its principal as the unit price. One recorded as an
	// ordinary purchase has a lot instead, and never became part of the principal.
	if err := collect(`
		select a.id::text, t.entry_kind, t.transaction_date::text, t.created_at,
		       coalesce(t.quantity, 0)::float8, coalesce(t.unit_price, t.amount - t.fees)::bigint
		from transactions t
		join assets a on a.id = t.asset_id and a.user_id = t.user_id
		where `+wanted+`
		  and t.deleted_at is null
		  and (t.entry_kind = 'investment_sell' or (
		    t.entry_kind = 'investment_buy' and a.asset_class = 'bond'
		    and not exists (select 1 from asset_lots l where l.transaction_id = t.id)
		  ))
	`, func(row pgx.CollectableRow) error {
		var id, kind string
		var at moment
		var quantity float64
		var principal int64
		err := row.Scan(&id, &kind, &at.day, &at.recorded, &quantity, &principal)
		h := histories[id]
		if kind == "investment_sell" {
			h.sales = append(h.sales, datedQuantity{at, quantity})
		} else {
			h.bondPurchases = append(h.bondPurchases, datedAmount{at, principal})
		}
		histories[id] = h
		return err
	}); err != nil {
		return nil, err
	}

	if err := collect(`
		select a.id::text, v.valuation_date::text, v.updated_at, v.current_value_minor
		from asset_valuations v
		join assets a on a.id = v.asset_id and a.currency = v.currency
		where `+wanted, func(row pgx.CollectableRow) error {
		var id string
		var valuation datedAmount
		err := row.Scan(&id, &valuation.day, &valuation.recorded, &valuation.amountMinor)
		h := histories[id]
		h.valuations = append(h.valuations, valuation)
		histories[id] = h
		return err
	}); err != nil {
		return nil, err
	}
	for _, h := range histories {
		slices.SortFunc(h.valuations, func(a, b datedAmount) int {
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
