import { capitalised, dueText } from "./planning";

export type Frequency = "weekly" | "monthly" | "quarterly" | "termly" | "yearly";

export const FREQUENCY_LABELS: Record<Frequency, string> = {
  weekly: "Every week",
  monthly: "Every month",
  quarterly: "Every 3 months",
  termly: "Every 4 months, like school terms",
  yearly: "Every year",
};

export type Bill = {
  id: string;
  name: string;
  /** Null when it is a different amount each time. */
  amountMinor: number | null;
  currency: string;
  accountId: string | null;
  categoryId: string | null;
  frequency: Frequency;
  /** The earliest due date that is neither paid nor skipped. */
  nextDue: string;
  /** How many have gone by unpaid, counting that one. */
  overdueCount: number;
  lastPaidOn: string | null;
};

export type BillList = { date: string; bills: Bill[] };

/** One due date of a bill, on the calendar. */
export type CalendarBill = Pick<Bill, "name" | "amountMinor" | "currency" | "accountId" | "categoryId"> & { billId: string; day: string; paid: boolean };

/** What the entry form needs to know to pay a bill. */
export type BillToPay = Pick<Bill, "id" | "name" | "amountMinor" | "currency" | "accountId" | "categoryId"> & { dueDate: string };

/** Minor units as someone would type them. Whole and remainder apart, so the amount never passes through a fraction. */
export function typedAmount(minor: number | null | undefined) {
  return minor ? `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}` : "";
}

/** "Due tomorrow", or "Was due Tue 1 Dec, and 2 more since". */
export function billDueText({ nextDue, overdueCount }: Pick<Bill, "nextDue" | "overdueCount">, today: string) {
  const due = capitalised(dueText({ dueDate: nextDue, status: "todo" }, today));
  return overdueCount > 1 && nextDue < today ? `${due}, and ${overdueCount - 1} more since` : due;
}

/**
 * What the entry form starts with. The amount is left out when the money comes
 * from an account in another currency, where the same figure would be wrong.
 */
export function billEntry(bill: BillToPay, account: { currency: string } | undefined, categories: Array<{ id: string }>) {
  return {
    amount: !account || account.currency === bill.currency ? typedAmount(bill.amountMinor) : "",
    categoryId: categories.some(({ id }) => id === bill.categoryId) ? bill.categoryId ?? "" : "",
    note: bill.name,
  };
}
