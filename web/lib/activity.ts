import type { TransactionFilterValue } from "@/components/ui";
import { isPositiveEntry } from "./format-money";

export const ACTIVITY_PAGE_SIZE = 100;

export type ActivityEntry = {
  transactionDate: string;
  entryKind: string;
  note?: string;
  categoryName?: string;
  accountId?: string;
  categoryId?: string | null;
  isPending?: boolean;
};

export function isFiltered(filters: TransactionFilterValue) {
  return Boolean(filters.query.trim() || filters.direction !== "all" || filters.startDate || filters.endDate || filters.accountId || filters.categoryId);
}

/** The request for these filters. Entries waiting to upload are not on the server, so "pending" has none. */
export function activityPath(filters: TransactionFilterValue, limit: number) {
  const params = new URLSearchParams({ limit: String(limit) });
  if (filters.query.trim()) params.set("q", filters.query.trim());
  if (filters.direction === "inflow" || filters.direction === "outflow") params.set("direction", filters.direction);
  if (filters.startDate) params.set("from", filters.startDate);
  if (filters.endDate) params.set("to", filters.endDate);
  if (filters.accountId) params.set("accountId", filters.accountId);
  if (filters.categoryId) params.set("categoryId", filters.categoryId);
  return `/v1/activity?${params}`;
}

/**
 * The same rules as the server's search, for entries only this device can check:
 * those waiting to upload, and the saved copy while offline.
 */
export function matchesActivity(entry: ActivityEntry, filters: TransactionFilterValue) {
  const text = `${entry.note ?? ""} ${entry.entryKind} ${entry.categoryName ?? ""}`.toLowerCase();
  const date = entry.transactionDate.slice(0, 10);
  const positive = isPositiveEntry(entry.entryKind);
  return filters.query.toLowerCase().split(/\s+/).every((word) => text.includes(word))
    && (filters.direction === "all"
      || (filters.direction === "inflow" && positive)
      || (filters.direction === "outflow" && !positive)
      || (filters.direction === "pending" && Boolean(entry.isPending)))
    && (!filters.startDate || date >= filters.startDate)
    && (!filters.endDate || date <= filters.endDate)
    && (!filters.accountId || entry.accountId === filters.accountId)
    && (!filters.categoryId || entry.categoryId === filters.categoryId);
}
