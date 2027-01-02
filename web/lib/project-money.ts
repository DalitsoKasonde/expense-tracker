import { shortMoney } from "./budgets";
import { formatMoney } from "./format-money";
import type { Project } from "./planning";
import type { SavedSummary } from "./saved-feedback";

/** Something spent, as a project lists it. */
export type ProjectEntry = {
  id: string;
  date: string;
  amountMinor: number;
  currency: string;
  note: string;
  categoryName: string | null;
  /** The charge on another entry that was spending. It goes wherever that does. */
  isFee: boolean;
};

export type ProjectEntries = { entries: ProjectEntry[]; hasMore: boolean };

export const entryName = (entry: Pick<ProjectEntry, "note" | "categoryName">) => entry.note.trim() || entry.categoryName || "Spending";

/** Null without a budget. What was spent in other currencies is kept apart: there is no rate to count it at. */
export function projectBudget({ budgetMinor, budgetCurrency, spent }: Pick<Project, "budgetMinor" | "budgetCurrency" | "spent">) {
  if (!budgetMinor || !budgetCurrency) return null;
  const spentMinor = spent?.find(({ currency }) => currency === budgetCurrency)?.spentMinor ?? 0;
  return {
    currency: budgetCurrency,
    budgetMinor,
    spentMinor,
    leftMinor: budgetMinor - spentMinor,
    elsewhere: (spent ?? []).filter(({ currency }) => currency !== budgetCurrency),
  };
}

/** "ZMW 4,650 left", for a list. Empty for a project without a budget. */
export function budgetStands(project: Pick<Project, "budgetMinor" | "budgetCurrency" | "spent">) {
  const budget = projectBudget(project);
  if (!budget) return "";
  const { leftMinor, currency } = budget;
  return leftMinor > 0 ? `${shortMoney(leftMinor, currency)} left` : leftMinor < 0 ? `${shortMoney(-leftMinor, currency)} over budget` : "Budget all used";
}

/** "Saved K 430.00 — K 4,650 left for Paint the house". Null when that budget does not count it. */
export function projectMessage(entry: SavedSummary, project: Project | undefined) {
  const budget = project ? projectBudget(project) : null;
  if (!project || budget?.currency !== entry.currency) return null;
  const { leftMinor, currency } = budget;
  const stands = leftMinor > 0 ? `${shortMoney(leftMinor, currency)} left` : leftMinor < 0 ? `${shortMoney(-leftMinor, currency)} over budget` : "nothing left";
  return `Saved ${formatMoney(entry.amountMinor, entry.currency)} — ${stands} for ${project.name}`;
}
