"use client";

import Link from "next/link";
import { useSession } from "next-auth/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ACTIVITY_PAGE_SIZE, activityPath, isFiltered, matchesActivity } from "@/lib/activity";
import { ApiRequestError } from "@/lib/api-error";
import { useApiCall } from "@/lib/client-api";
import { useEntriesChanged } from "@/lib/entries-bus";
import { belongsTo, getPendingTransactions } from "@/lib/offline-db";
import {
  Button,
  EmptyState,
  LoadingSkeleton,
  PageHeader,
  PageShell,
  type TransactionFilterValue,
  TransactionFilters,
  TransactionRow,
} from "@/components/ui";
import { AddEntryButton } from "@/components/add-entry-button";
import { EditTransactionDialog, type EditableTransaction } from "@/components/edit-transaction-dialog";

type Transaction = EditableTransaction;
type Activity = { items: Transaction[]; total: number };
const NO_FILTERS: TransactionFilterValue = { query: "", direction: "all" };
type Option = { id: string; name: string; accountType?: string; accountClass?: string; currency?: string; categoryGroup?: string };

function canEditTransaction(transaction: Transaction) {
  if (transaction.isPending || transaction.assetId || transaction.loanId) return false;
  if (transaction.originEventType && !["transaction_with_fee", "transaction_fee"].includes(transaction.originEventType)) return false;
  return ["expense_living", "income_earned", "saving_transfer", "loan_receivable_advance", "loan_receivable_repayment"].includes(transaction.entryKind);
}

export default function TransactionsPage() {
  const { data: session } = useSession();
  const apiCall = useApiCall();
  const apiCallRef = useRef(apiCall);
  apiCallRef.current = apiCall;
  const [found, setFound] = useState<Activity>({ items: [], total: 0 });
  const [queued, setQueued] = useState<Transaction[]>([]);
  const [accounts, setAccounts] = useState<Option[]>([]);
  const [categories, setCategories] = useState<Option[]>([]);
  const [loading, setLoading] = useState(true);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<Transaction | null>(null);
  // What is typed, and what has been asked for once typing pauses.
  const [filters, setFilters] = useState<TransactionFilterValue>(NO_FILTERS);
  const [applied, setApplied] = useState<TransactionFilterValue>(NO_FILTERS);
  const [limit, setLimit] = useState(ACTIVITY_PAGE_SIZE);
  // The last unfiltered list, which is all there is to search while offline.
  const unfiltered = useRef<Transaction[] | null>(null);
  const [searchedDeviceOnly, setSearchedDeviceOnly] = useState(false);
  // Bumping this re-runs the fetch effects below so a newly saved entry (added
  // from this page or from the sidebar/bottom nav) shows up without a manual
  // reload.
  const [reloadNonce, setReloadNonce] = useState(0);
  const reload = useCallback(() => setReloadNonce((nonce) => nonce + 1), []);

  useEffect(() => {
    if (filters === applied) return;
    const apply = () => { setApplied(filters); setLimit(ACTIVITY_PAGE_SIZE); };
    if (filters.query === applied.query) { apply(); return; }
    const timer = window.setTimeout(apply, 300);
    return () => window.clearTimeout(timer);
  }, [filters, applied]);

  useEffect(() => {
    if (!session?.accessToken) return;
    let ignore = false;
    const api = apiCallRef.current;
    void api<Option[]>("/v1/accounts").catch(() => []).then((rows) => { if (!ignore) setAccounts(rows ?? []); });
    void api<Option[]>("/v1/categories").catch(() => []).then((rows) => { if (!ignore) setCategories(rows ?? []); });
    return () => { ignore = true; };
  }, [session?.accessToken, reloadNonce]);

  useEffect(() => {
    if (!session?.accessToken) { setLoading(false); return; }
    let ignore = false;
    const filtered = isFiltered(applied);
    async function load() {
      setSearching(true);
      try {
        const pending = await getPendingTransactions();
        if (ignore) return;
        setQueued(pending.filter((item) => belongsTo(item, session?.user?.id)).map((item) => ({ id: item.id, transactionDate: item.payload.transactionDate, entryKind: item.payload.entryKind, amount: item.payload.amount, currency: item.payload.currency, note: item.payload.note, accountId: item.payload.accountId, categoryId: item.payload.categoryId, isPending: true })));
        let result: Activity = { items: [], total: 0 };
        let deviceOnly = false;
        if (applied.direction !== "pending") {
          try {
            result = await apiCallRef.current<Activity>(activityPath(applied, limit), { keepCopy: !filtered && limit === ACTIVITY_PAGE_SIZE });
            if (!filtered) unfiltered.current = result.items;
          } catch (reason) {
            // An answer from the server is a real failure. No answer means
            // offline, where the list already here can still be searched.
            if (!unfiltered.current || reason instanceof ApiRequestError) throw reason;
            const items = unfiltered.current.filter((entry) => matchesActivity(entry, applied));
            result = { items, total: items.length };
            deviceOnly = true;
          }
        }
        if (ignore) return;
        setFound(result);
        setSearchedDeviceOnly(deviceOnly);
        setError("");
      } catch (reason) {
        if (ignore) return;
        // Rows from the previous search would read as this one's answer.
        setFound({ items: [], total: 0 });
        setSearchedDeviceOnly(false);
        setError(reason instanceof Error ? reason.message : "Could not load transactions");
      } finally { if (!ignore) { setLoading(false); setSearching(false); } }
    }
    void load();
    return () => { ignore = true; };
  }, [session?.accessToken, session?.user?.id, reloadNonce, applied, limit]);

  useEntriesChanged(reload);

  const queuedMatches = useMemo(() => queued
    .map((entry) => ({ ...entry, categoryName: categories.find((category) => category.id === entry.categoryId)?.name }))
    .filter((entry) => matchesActivity(entry, applied)), [queued, categories, applied]);
  const shown = useMemo(() => [...queuedMatches, ...found.items], [queuedMatches, found.items]);
  const total = queuedMatches.length + found.total;
  const waiting = searching || filters !== applied;

  const groups = useMemo(() => {
    const result = new Map<string, Transaction[]>();
    shown.forEach((transaction) => {
      const label = new Date(transaction.transactionDate).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
      result.set(label, [...(result.get(label) ?? []), transaction]);
    });
    return [...result.entries()];
  }, [shown]);

  if (loading) return <PageShell><LoadingSkeleton className="h-24" /><LoadingSkeleton className="h-80" /></PageShell>;

  return (
    <PageShell>
      <PageHeader eyebrow="Activity" title="Money activity" subtitle="Find every payment, deposit, transfer, loan movement, and investment purchase." actions={<><Link href="/add/catch-up" className="btn btn-ghost">Catch up</Link><AddEntryButton className="btn btn-primary">Add entry</AddEntryButton></>} />
      <section className="card min-w-0 max-w-full overflow-hidden"><TransactionFilters value={filters} onChange={setFilters} accounts={accounts} categories={categories} /></section>
      <p role="status" className="text-sm text-on-surface-soft">{waiting ? "Searching…" : error ? "" : searchedDeviceOnly
        ? `You are offline, so only the ${unfiltered.current?.length ?? 0} entries saved on this device were searched. ${total} found.`
        : shown.length < total ? `Showing ${shown.length} of ${total} entries` : `${total} ${total === 1 ? "entry" : "entries"}`}</p>
      {error ? <div role="alert" className="rounded-md border border-negative/30 bg-negative-soft p-4 text-sm text-negative">{error}</div> : null}
      {groups.length ? <div className="grid gap-7">{groups.map(([label, rows]) => <section key={label}><div className="mb-3 flex items-center gap-4"><h2 className="shrink-0 text-sm font-semibold text-on-surface">{label}</h2><div className="h-px flex-1 bg-outline" /></div><div className="rounded-lg border border-outline bg-surface px-4 shadow-sm">{rows.map((transaction) => <TransactionRow key={transaction.id} transaction={transaction} onEdit={canEditTransaction(transaction) ? () => setEditing(transaction) : undefined} />)}</div></section>)}</div> : error || waiting ? null : <EmptyState title="No matching transactions" description="Adjust your filters or add a new entry to see activity here." action={<button type="button" className="btn btn-ghost" onClick={() => setFilters(NO_FILTERS)}>Clear filters</button>} />}
      {found.items.length < found.total ? <Button variant="ghost" className="justify-self-center" onClick={() => setLimit((current) => current + ACTIVITY_PAGE_SIZE)}>Show more</Button> : null}
      <EditTransactionDialog
        transaction={editing}
        accounts={accounts}
        categories={categories}
        onClose={() => setEditing(null)}
        // Asked for again because an edit can move an entry out of this search.
        onSaved={reload}
      />
    </PageShell>
  );
}
