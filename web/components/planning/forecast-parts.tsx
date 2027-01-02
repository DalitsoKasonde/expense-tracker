"use client";

import Link from "next/link";
import type { Route } from "next";
import { useRef } from "react";
import { PlanAlert } from "@/components/planning/plan-page";
import { Button } from "@/components/ui";
import { shortMoney } from "@/lib/budgets";
import { ordinalDay, plainMoney, roughly, type Forecast, type RunningShort } from "@/lib/forecast";
import { newIdempotencyKey } from "@/lib/idempotency";
import { shortDate } from "@/lib/planning";
import { usePlanChange } from "@/lib/use-planning";

/** On Today, and only when there is something to do about it. */
export function ShortWarning({ short, date }: { short: RunningShort; date: string }) {
  const { from, day, shortMinor, untilDay, untilName, currency } = short;
  return (
    <section aria-label="Money may run short" className="planNotice is-warning">
      <h2 className="text-sm font-semibold text-on-surface">You may run short {from === date ? "today" : `on ${shortDate(from, date)}`}</h2>
      <p className="text-sm text-on-surface">
        {day === date ? "You" : `By ${shortDate(day, date)} you`} could be <strong className="tabular-nums">{shortMoney(shortMinor, currency)}</strong> short{untilDay && untilName ? `, until ${untilName} arrives on ${shortDate(untilDay, date)}` : ""}.
      </p>
      <Link href={"/forecast" as Route} className="planLink justify-self-start">See the forecast</Link>
    </section>
  );
}

/** Asks about an amount that keeps arriving, so that nobody has to think to add it. */
export function IncomeQuestion({ forecast: { suggestion, income, currency } }: { forecast: Forecast }) {
  const { change, error, saving } = usePlanChange();
  const key = useRef(newIdempotencyKey());
  if (!suggestion) return null;
  const { name, amountMinor, lastOn, nextOn } = suggestion;
  // The note on it is often for one month only, such as "December pay".
  const called = income.length ? name : "Salary";

  async function add() {
    const answer = await change("/v1/expected-income", { method: "POST", key: key.current, body: { name: called, amountMinor, currency, frequency: "monthly", nextOn } });
    if (answer.saved || answer.refused) key.current = newIdempotencyKey();
  }

  return (
    <section aria-label="Regular money" className="planNotice">
      <h2 className="text-sm font-semibold text-on-surface">{income.length ? `Do you expect "${name}" every month?` : "Is this your salary?"}</h2>
      <p className="text-sm text-on-surface-soft">You received about {plainMoney(roughly(amountMinor), currency)} near {ordinalDay(lastOn)} in each of the last 3 months.</p>
      <PlanAlert message={error} />
      <div className="flex flex-wrap gap-3">
        <Button disabled={saving} onClick={() => void add()}>Yes, add it</Button>
        <Button variant="ghost" disabled={saving} onClick={() => void change("/v1/forecast/decline", { method: "POST", body: { amountMinor } })}>No</Button>
      </div>
    </section>
  );
}
