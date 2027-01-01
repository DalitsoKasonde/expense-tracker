package store

import (
	"context"
	"time"
)

// BondPayment is money a bond is expected to pay that nobody has confirmed.
type BondPayment struct {
	ID             string `json:"id"`
	AssetID        string `json:"assetId"`
	Name           string `json:"name"`
	Currency       string `json:"currency"`
	EventType      string `json:"eventType"`
	ScheduledDate  string `json:"scheduledDate"`
	NetAmountMinor int64  `json:"netAmountMinor"`
	// Due is false for what comes next, which is there to be looked forward to.
	Due bool `json:"due"`
}

// Payments is everything due by a day, oldest first, and after that the next
// payment of each bond. Two fall on one day when a last coupon is paid with the
// principal. A coupon of nothing is left out: it cannot be confirmed.
func (s *BondStore) Payments(ctx context.Context, userID string, asOf time.Time) ([]BondPayment, error) {
	return collect[BondPayment](ctx, s.db, `
		select bc.id::text, bc.asset_id::text, a.name, a.currency, bc.event_type,
		       bc.scheduled_date::text, bc.net_amount_minor, bc.scheduled_date <= $2::date as due
		from bond_cashflows bc
		join assets a on a.id = bc.asset_id
		where a.user_id = $1 and bc.status = 'projected' and bc.net_amount_minor > 0
		  and (bc.scheduled_date <= $2::date or bc.scheduled_date = (
		    select min(later.scheduled_date) from bond_cashflows later
		    where later.asset_id = bc.asset_id and later.status = 'projected'
		      and later.net_amount_minor > 0 and later.scheduled_date > $2::date
		  ))
		order by bc.scheduled_date, a.name, bc.event_type
	`, userID, asOf.Format(dateLayout))
}
