import { formatMoney } from "./format-money";
import { addDays, addMonths, dayAndMonth, daysBetween } from "./planning";
import type { BudgetLeft } from "./saved-feedback";

export type BudgetBill = { name: string; day: string; /** Null when it is a different amount each time. */ amountMinor: number | null };
export type BudgetCategory = { categoryId: string; name: string; amountMinor: number; spentMinor: number; essential: boolean; bills: BudgetBill[] };

/** A category that has a budget, or could have one. */
export type BudgetChoice = {
  categoryId: string;
  name: string;
  hasSubcategories: boolean;
  /** The category whose budget its spending comes out of. */
  budgetId: string | null;
  /** What a budget of its own would usually have to cover. */
  usualMinor: number;
  /** Without its subcategories, so that these can be added up. */
  ownUsualMinor: number;
};

export type Budget = {
  date: string;
  month: string;
  currency: string;
  budgetedMinor: number;
  spentMinor: number;
  billsMinor: number;
  categories: BudgetCategory[];
  otherSpentMinor: number;
  otherBillsMinor: number;
  otherCurrencies: Array<{ currency: string; spentMinor: number }>;
  choices: BudgetChoice[];
};

/** Without ".00" on a round amount: a budget is mostly round ones, many to a screen. */
export function shortMoney(minor: number, currency: string) {
  return formatMoney(minor, currency, { minimumFractionDigits: minor % 100 ? 2 : 0 });
}

/** "14 days to go", counting today. */
export function daysToGo(date: string) {
  const last = addDays(`${addMonths(date.slice(0, 7), 1)}-01`, -1);
  const days = daysBetween(date, last) + 1;
  return days === 1 ? "Last day of the month" : `${days} days to go`;
}

/** What the bills still to pay do to what is left. */
export function billsSentence({ budgetedMinor, spentMinor, billsMinor, currency }: Pick<Budget, "budgetedMinor" | "spentMinor" | "billsMinor" | "currency">) {
  if (!billsMinor) return "";
  const left = budgetedMinor - spentMinor;
  const bills = shortMoney(billsMinor, currency);
  if (left <= 0) return `Bills still to pay this month come to ${bills}.`;
  const free = left - billsMinor;
  return free >= 0
    ? `${bills} of this is for bills still to pay, so ${shortMoney(free, currency)} is free to spend.`
    : `Bills still to pay come to ${bills}, which is ${shortMoney(-free, currency)} more than this.`;
}

/** "Rent due 28 January, and 1 more bill" */
export function billNote(bills: BudgetBill[], today: string) {
  const [first, ...more] = bills;
  if (!first) return "";
  const due = `${first.name} ${first.day < today ? "was due" : "due"} ${dayAndMonth(first.day)}`;
  return more.length ? `${due}, and ${more.length} more bill${more.length > 1 ? "s" : ""}` : due;
}

/** What a month would cost with only what the person cannot do without. */
export function essentials(categories: BudgetCategory[]) {
  const needed = categories.filter(({ essential }) => essential);
  return { names: needed.map(({ name }) => name), monthMinor: needed.reduce((sum, { amountMinor }) => sum + amountMinor, 0) };
}

/** Null when the entry does not come out of a budget, or not one in its currency. */
export function budgetLeft(budget: Partial<Budget> | undefined, entry: { categoryId: string; currency: string; transactionDate: string }): BudgetLeft | null {
  if (budget?.currency !== entry.currency || budget.month !== entry.transactionDate.slice(0, 7)) return null;
  const budgetId = budget.choices?.find(({ categoryId }) => categoryId === entry.categoryId)?.budgetId;
  const category = budget.categories?.find(({ categoryId }) => categoryId === budgetId);
  return category ? { name: category.name, leftMinor: category.amountMinor - category.spentMinor } : null;
}
