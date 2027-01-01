"use client";

import Link from "next/link";
import { useState } from "react";
import { CalendarIcon } from "@/components/nav-icons";
import { BillDialog } from "@/components/planning/bill-dialog";
import { BillAmount, BillDue, toPay } from "@/components/planning/bills";
import { usePayBill } from "@/components/planning/pay-bill";
import { PlanAlert, PlanPage, PlanSkeleton } from "@/components/planning/plan-page";
import { AsyncErrorState, Button, ConfirmationDialog } from "@/components/ui";
import { FREQUENCY_LABELS, type Bill, type BillList } from "@/lib/bills";
import { useEntriesChanged } from "@/lib/entries-bus";
import { dayAndMonth, shortDate } from "@/lib/planning";
import { usePlan, usePlanChange, usePlanningDay } from "@/lib/use-planning";

export default function BillsPage() {
  const { data, error, loading, reload } = usePlan<BillList>("/v1/bills");
  const { change, error: changeError, saving } = usePlanChange();
  const today = usePlanningDay(data?.date, reload);
  // Paying one, or deleting the entry that did.
  useEntriesChanged(reload);
  const { pay, payDialog } = usePayBill();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Bill | null>(null);
  const [deleting, setDeleting] = useState<Bill | null>(null);
  const [skipped, setSkipped] = useState<{ id: string; name: string; date: string } | null>(null);

  async function skip(one: { id: string; name: string; date: string }, to: boolean) {
    const { saved } = await change(`/v1/bills/${one.id}/skip`, { method: "POST", body: { date: one.date, skipped: to } });
    if (saved) setSkipped(to ? one : null);
  }

  const add = <Button onClick={() => setAdding(true)}>New bill</Button>;
  return (
    <PlanPage title="Bills" subtitle="What you pay again and again, before it is due." action={data?.bills.length ? add : undefined}>
      <PlanAlert message={changeError} />
      {skipped ? (
        <div role="status" className="planNotice">
          <p className="break-words text-sm text-on-surface">Skipped &ldquo;{skipped.name}&rdquo; for {dayAndMonth(skipped.date)}. <button type="button" className="planLink" onClick={() => void skip(skipped, false)}>Undo</button></p>
        </div>
      ) : null}
      {loading ? <PlanSkeleton /> : null}
      {error ? <AsyncErrorState title="We couldn't load your bills" description="They are safe. Check your connection and try again." onRetry={() => void reload()} /> : null}
      {data && !data.bills.length ? (
        <div className="planEmpty">
          <CalendarIcon aria-hidden="true" />
          <h2 className="planHeading">What do you pay regularly?</h2>
          <p>Add rent, school fees or a subscription once. It shows on Today a week before it is due, and in the Calendar.</p>
          {add}
        </div>
      ) : null}
      {data?.bills.length ? (
        <ul className="card planCardList" aria-label="Your bills">
          {data.bills.map((bill) => (
            <li key={bill.id} className="grid grid-cols-1 gap-2 py-4">
              <div className="flex items-baseline justify-between gap-4">
                <span className="min-w-0 break-words text-sm font-semibold text-on-surface">{bill.name}</span>
                <BillAmount {...bill} />
              </div>
              <p className="text-xs text-on-surface-soft">
                <BillDue bill={bill} today={today} />. {FREQUENCY_LABELS[bill.frequency]}.{bill.lastPaidOn ? ` Last paid ${shortDate(bill.lastPaidOn, today)}.` : ""}
              </p>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <Button size="sm" aria-label={`Pay "${bill.name}"`} onClick={() => pay(toPay(bill))}>Pay</Button>
                <button type="button" className="planLink min-h-10" aria-label={`Change "${bill.name}"`} onClick={() => setEditing(bill)}>Change</button>
                <button type="button" className="planLink min-h-10" aria-label={`Skip "${bill.name}" this time`} onClick={() => void skip({ id: bill.id, name: bill.name, date: bill.nextDue }, true)}>Skip this one</button>
                <button type="button" className="planLink is-quiet min-h-10" aria-label={`Delete "${bill.name}"`} onClick={() => setDeleting(bill)}>Delete</button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {data?.bills.length ? (
        <p className="text-sm text-on-surface-soft">Want an email before a bill is due? <Link href="/settings/preferences" className="planLink">Turn on bill reminders</Link></p>
      ) : null}
      <BillDialog open={adding} today={today} onClose={() => setAdding(false)} />
      <BillDialog open={editing !== null} bill={editing ?? undefined} today={today} onClose={() => setEditing(null)} />
      <ConfirmationDialog
        open={deleting !== null}
        title={`Delete "${deleting?.name ?? ""}"?`}
        description="It will stop showing as due. The payments you recorded stay in Money."
        confirmLabel="Delete bill"
        destructive
        pending={saving}
        error={deleting ? changeError : ""}
        onClose={() => setDeleting(null)}
        onConfirm={async () => {
          if (deleting && (await change(`/v1/bills/${deleting.id}`, { method: "DELETE" })).saved) {
            setDeleting(null);
            setSkipped(null);
          }
        }}
      />
      {payDialog}
    </PlanPage>
  );
}
