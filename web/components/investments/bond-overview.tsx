"use client";

import type { Route } from "next";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { Badge, Button, Money, SummaryMetric } from "@/components/ui";
import { termBetween } from "@/lib/bond-form";
import { shortDate } from "./highlights";

export type BondCashflow = {
  id: string;
  cashAccountId?: string;
  eventType: string;
  disposition: string;
  scheduledDate: string;
  paymentDate?: string | null;
  grossAmountMinor: number;
  taxAmountMinor: number;
  netAmountMinor: number;
  status: string;
  destinationAssetId?: string | null;
};

export type BondProjection = {
  bond: {
    cashAccountId: string;
    principalMinor: number;
    purchaseFeeMinor: number;
    couponRateBps?: number;
    issueDate: string;
    maturityDate: string;
  };
  couponNetReceivedMinor?: number;
  couponsReceivedCount?: number;
  cashflows: BondCashflow[];
  /** Each time it was bought, newest first. Missing from an API from before it was sent. */
  purchases?: { date: string; amountMinor: number }[];
  canCloseAsHistory?: boolean;
};

/** A payment as the lists that span several bonds have it, from /v1/bonds/payments. */
export type BondPayment = Pick<BondCashflow, "id" | "eventType" | "scheduledDate" | "netAmountMinor"> & {
  assetId: string;
  name: string;
  currency: string;
  due: boolean;
};

export const isCoupon = ({ eventType }: { eventType: string }) => eventType === "coupon";

/** Where a payment is confirmed: its bond's page, with the form already open. */
export const confirmPath = ({ assetId, id }: { assetId: string; id: string }) => `/investments/${assetId}?confirm=${id}` as Route;

// A coupon of nothing cannot be confirmed, so it is not something to wait for.
const waiting = (cashflows: BondCashflow[]) => cashflows.filter((cashflow) => cashflow.status === "projected" && cashflow.netAmountMinor > 0);

/** The four things worth knowing about a bond, the next payment first. */
export function BondSummary({ projection, currency, today }: { projection: BondProjection; currency: string; today: string }) {
  const { bond, cashflows } = projection;
  const next = waiting(cashflows)[0];
  const received = projection.couponNetReceivedMinor ?? 0;
  const count = projection.couponsReceivedCount ?? 0;
  const left = termBetween(today, bond.maturityDate);
  return (
    <section className="card grid gap-5 sm:grid-cols-2 xl:grid-cols-4" aria-label="Bond summary">
      <SummaryMetric
        label="Next payment"
        value={next ? <Money amountMinor={next.netAmountMinor} currency={currency} /> : "None left"}
        detail={next ? `${isCoupon(next) ? "Coupon" : "Principal"} ${next.scheduledDate <= today ? "was due" : "due"} ${shortDate(next.scheduledDate)}` : "Every payment is recorded."}
      />
      <SummaryMetric
        label="Coupons received"
        value={<Money amountMinor={received} currency={currency} tone={received > 0 ? "positive" : "neutral"} />}
        detail={count ? `${count} ${count === 1 ? "payment" : "payments"}, after tax · ${((received / bond.principalMinor) * 100).toFixed(1)}% of what you invested` : "None confirmed yet"}
      />
      <SummaryMetric
        label="Invested"
        value={<Money amountMinor={bond.principalMinor} currency={currency} />}
        detail={[
          bond.couponRateBps ? `Pays ${(bond.couponRateBps / 100).toFixed(2)}% a year` : "",
          bond.purchaseFeeMinor ? "fee not included" : "",
        ].filter(Boolean).join(" · ") || undefined}
      />
      <SummaryMetric label="Matures" value={shortDate(bond.maturityDate)} detail={left ? `${left} to go` : "Matured"} />
    </section>
  );
}

const SHOWN = 3;

/** Every payment of a bond: what waits for an answer, what is coming and what has come. */
export function BondSchedule({
  cashflows,
  currency,
  today,
  stockNames,
  onConfirm,
}: {
  cashflows: BondCashflow[];
  currency: string;
  today: string;
  stockNames: Map<string, string>;
  onConfirm: (cashflow: BondCashflow) => void;
}) {
  const left = waiting(cashflows);
  const due = left.filter(({ scheduledDate }) => scheduledDate <= today);
  const coming = left.filter(({ scheduledDate }) => scheduledDate > today);
  const received = cashflows.filter(({ status }) => status === "posted").reverse();
  const couponsToCome = coming.filter(isCoupon).reduce((total, { netAmountMinor }) => total + netAmountMinor, 0);

  return (
    <>
      {due.length ? (
        <PaymentList title="To confirm" note="These should have been paid by now. Confirm each one once the money has arrived." items={due}>
          {(cashflow) => (
            <PaymentRow key={cashflow.id} cashflow={cashflow} currency={currency} detail={`Due ${shortDate(cashflow.scheduledDate)}`}>
              <Button size="sm" aria-label={`Confirm ${isCoupon(cashflow) ? "coupon" : "principal"} due ${shortDate(cashflow.scheduledDate)}`} onClick={() => onConfirm(cashflow)}>Confirm</Button>
            </PaymentRow>
          )}
        </PaymentList>
      ) : null}
      {coming.length ? (
        <PaymentList
          title="Coming up"
          note={couponsToCome ? <>Still to come: <Money amountMinor={couponsToCome} currency={currency} /> in coupons, before tax.</> : undefined}
          items={coming}
        >
          {(cashflow, index) => (
            <PaymentRow key={cashflow.id} cashflow={cashflow} currency={currency} detail={shortDate(cashflow.scheduledDate)}>
              {/* A bank can pay a day early. Only the next one, and quietly. */}
              {index === 0 && !due.length && isCoupon(cashflow) ? <button type="button" className="planLink min-h-10" onClick={() => onConfirm(cashflow)}>Paid early? Confirm</button> : null}
            </PaymentRow>
          )}
        </PaymentList>
      ) : null}
      {received.length ? (
        <PaymentList title="Received" items={received}>
          {(cashflow) => {
            const stock = cashflow.destinationAssetId ? stockNames.get(cashflow.destinationAssetId) ?? "a stock" : "";
            return (
              <PaymentRow
                key={cashflow.id}
                cashflow={cashflow}
                currency={currency}
                detail={[
                  shortDate(cashflow.paymentDate ?? cashflow.scheduledDate),
                  stock ? `used to buy ${stock}` : "",
                  cashflow.disposition === "historical_cash" ? "from before you tracked it here" : "",
                ].filter(Boolean).join(" · ")}
              >
                {cashflow.taxAmountMinor > 0 ? <span className="text-xs text-on-surface-soft">after <Money amountMinor={cashflow.taxAmountMinor} currency={currency} /> tax</span> : null}
              </PaymentRow>
            );
          }}
        </PaymentList>
      ) : null}
    </>
  );
}

function PaymentList({ title, note, items, children }: { title: string; note?: ReactNode; items: BondCashflow[]; children: (item: BondCashflow, index: number) => ReactNode }) {
  const [all, setAll] = useState(false);
  return (
    <section className="card" aria-label={title}>
      <h2 className="sectionHeading">{title}</h2>
      {note ? <p className="mt-1 text-sm text-on-surface-soft">{note}</p> : null}
      <ul className="mt-2">{(all ? items : items.slice(0, SHOWN)).map(children)}</ul>
      {items.length > SHOWN ? (
        <button type="button" className="planLink min-h-10" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${items.length}`}</button>
      ) : null}
    </section>
  );
}

function PaymentRow({ cashflow, currency, detail, children }: { cashflow: BondCashflow; currency: string; detail: string; children?: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-outline py-3 last:border-0">
      <div className="min-w-0">
        <p className="font-semibold text-on-surface">{isCoupon(cashflow) ? "Coupon" : "Principal back"}</p>
        <p className="text-sm text-on-surface-soft">{detail}</p>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
        <span className="font-semibold text-on-surface"><Money amountMinor={cashflow.netAmountMinor} currency={currency} /></span>
        {children}
      </div>
    </li>
  );
}

/** The same bond bought more than once is one holding. This is what it was built up from. */
export function BondPurchases({ purchases = [], currency }: { purchases?: BondProjection["purchases"]; currency: string }) {
  if (purchases.length < 2) return null;
  return (
    <section className="card" aria-label="What you bought">
      <h2 className="sectionHeading">What you bought</h2>
      <p className="mt-1 text-sm text-on-surface-soft">You bought this bond {purchases.length} times. Together they make up what you have invested.</p>
      <ul className="mt-2">
        {purchases.map(({ date, amountMinor }, index) => (
          <li key={index} className="flex items-center justify-between gap-4 border-b border-outline py-3 last:border-0">
            <span className="text-sm text-on-surface-soft">{shortDate(date)}</span>
            <span className="font-semibold text-on-surface"><Money amountMinor={amountMinor} currency={currency} /></span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What is waiting across all bonds: one line for each, its oldest payment first. */
export function BondPaymentsDue({ payments }: { payments: BondPayment[] }) {
  const byBond = new Map<string, BondPayment[]>();
  for (const payment of payments) {
    if (payment.due) byBond.set(payment.assetId, [...(byBond.get(payment.assetId) ?? []), payment]);
  }
  if (!byBond.size) return null;
  return (
    <section className="card" aria-label="To confirm">
      <h2 className="sectionHeading">To confirm</h2>
      <p className="mt-1 text-sm text-on-surface-soft">These should have been paid by now. Confirm each one once the money has arrived.</p>
      <ul className="mt-2">
        {[...byBond.values()].map(([first, ...others]) => (
          <li key={first.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-outline py-3 last:border-0">
            <div className="min-w-0">
              <p className="break-words font-semibold text-on-surface">{first.name}</p>
              <p className="text-sm text-on-surface-soft">
                {isCoupon(first) ? "Coupon" : "Principal"} due {shortDate(first.scheduledDate)} {others.length ? <Badge>{others.length} more</Badge> : null}
              </p>
            </div>
            <div className="flex items-center gap-4">
              <span className="font-semibold text-on-surface"><Money amountMinor={first.netAmountMinor} currency={first.currency} /></span>
              <Link href={confirmPath(first)} className="btn btn-primary btn-sm" aria-label={`Confirm ${isCoupon(first) ? "coupon" : "principal"} from ${first.name}`}>Confirm</Link>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
