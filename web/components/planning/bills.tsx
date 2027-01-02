"use client";

import Link from "next/link";
import type { Route } from "next";
import { PlanSection } from "@/components/planning/plan-page";
import { Button, Money } from "@/components/ui";
import { billDueText, type Bill, type BillToPay } from "@/lib/bills";

export const toPay = (bill: Bill): BillToPay => ({ ...bill, dueDate: bill.nextDue });

export function BillAmount({ amountMinor, currency }: Pick<Bill, "amountMinor" | "currency">) {
  return amountMinor === null
    ? <span className="shrink-0 text-xs text-on-surface-soft">Amount varies</span>
    : <Money amountMinor={amountMinor} currency={currency} className="shrink-0 text-sm font-semibold" />;
}

export function BillDue({ bill, today }: { bill: Bill; today: string }) {
  return <span className={bill.nextDue < today ? "font-semibold text-negative" : undefined}>{billDueText(bill, today)}</span>;
}

/** What is late or due within days, on Today. */
export function BillsSoon({ title = "Bills to pay", bills, today, onPay }: { title?: string; bills: Bill[]; today: string; onPay: (bill: BillToPay) => void }) {
  return (
    <PlanSection title={title} action={<Link href={"/bills" as Route} className="planLink">All bills</Link>}>
      <ul className="planLines border-t border-outline">
        {bills.map((bill) => (
          <li key={bill.id} className="taskRow">
            <span className="min-w-0 flex-1">
              <span className="block break-words text-sm font-semibold text-on-surface">{bill.name}</span>
              <span className="block text-xs text-on-surface-soft"><BillDue bill={bill} today={today} /></span>
            </span>
            <BillAmount {...bill} />
            <Button variant="ghost" size="sm" aria-label={`Pay "${bill.name}"`} onClick={() => onPay(toPay(bill))}>Pay</Button>
          </li>
        ))}
      </ul>
    </PlanSection>
  );
}
