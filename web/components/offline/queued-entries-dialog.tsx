"use client";

import { useEffect, useRef, useState } from "react";
import { EditTransactionDialog, type EditableTransaction, type TransactionChanges } from "@/components/edit-transaction-dialog";
import { Button, ConfirmationDialog, DialogBase, Money } from "@/components/ui";
import { useApiCall } from "@/lib/client-api";
import { deletePendingTransaction, type PendingTransaction } from "@/lib/offline-db";
import { claimPendingEntry, retryPendingEntry } from "@/lib/offline-sync";

type Option = { id: string; name: string; accountType?: string; accountClass?: string; currency?: string; categoryGroup?: string };

type Props = {
  open: boolean;
  userId: string;
  /** Refused by the server. */
  rejected: PendingTransaction[];
  /** Queued before entries recorded who made them. */
  unowned: PendingTransaction[];
  /** The queue was changed here; upload whatever is now ready. */
  onChanged: () => void;
  onClose: () => void;
};

// A share purchase is worked out from quantity and price, which the edit form
// does not carry; correcting only its amount would be ignored by the server.
const EDITABLE_KINDS = ["expense_living", "income_earned", "saving_transfer", "loan_receivable_advance", "loan_receivable_repayment"];

function asEditable(item: PendingTransaction): EditableTransaction {
  const { payload } = item;
  return {
    id: item.id,
    transactionDate: payload.transactionDate,
    entryKind: payload.entryKind,
    amount: payload.amount,
    currency: payload.currency,
    note: payload.note,
    accountId: payload.accountId,
    destinationAccountId: payload.destinationAccountId,
    categoryId: payload.categoryId,
    businessId: typeof payload.businessId === "string" ? payload.businessId : undefined,
    projectId: typeof payload.projectId === "string" ? payload.projectId : undefined,
    source: payload.historicalBackfill ? "historical_backfill" : "manual",
  };
}

/** Entries kept on this device that need a decision before they can be saved. */
export function QueuedEntriesDialog({ open, userId, rejected, unowned, onChanged, onClose }: Props) {
  const apiCall = useApiCall();
  const apiCallRef = useRef(apiCall);
  apiCallRef.current = apiCall;
  const [accounts, setAccounts] = useState<Option[]>([]);
  const [categories, setCategories] = useState<Option[]>([]);
  const [editing, setEditing] = useState<{ item: PendingTransaction; entry: EditableTransaction } | null>(null);
  const [discarding, setDiscarding] = useState<PendingTransaction | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) return;
    let ignore = false;
    void Promise.all([
      apiCallRef.current<Option[]>("/v1/accounts").catch(() => []),
      apiCallRef.current<Option[]>("/v1/categories").catch(() => []),
    ]).then(([loadedAccounts, loadedCategories]) => {
      if (ignore) return;
      setAccounts(loadedAccounts ?? []);
      setCategories(loadedCategories ?? []);
    });
    return () => {
      ignore = true;
    };
  }, [open]);

  async function change(work: Promise<void>) {
    setError("");
    try {
      await work;
      onChanged();
    } catch {
      setError("This device could not update the entry. Nothing was changed; please try again.");
    }
  }

  async function saveChanges(changes: TransactionChanges) {
    if (!editing) return;
    const { payload } = editing.item;
    // Only sent when it was changed, and "not sent" must not read as "none".
    await retryPendingEntry(editing.item, { ...payload, ...changes, projectId: changes.projectId ?? payload.projectId });
    onChanged();
  }

  function renderItem(item: PendingTransaction, owned: boolean) {
    const { payload } = item;
    const label = payload.note?.trim() || categories.find((category) => category.id === payload.categoryId)?.name || "Entry";
    return (
      <li key={item.id} className="grid gap-3 border-b border-outline py-4 last:border-0">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p className="break-words text-sm font-semibold text-on-surface">{label}</p>
            <p className="text-xs text-on-surface-soft">{new Date(payload.transactionDate).toLocaleDateString()}</p>
          </div>
          <Money amountMinor={payload.amount} currency={payload.currency} className="shrink-0 text-sm font-bold" />
        </div>
        {item.rejection ? <p className="text-sm text-negative first-letter:uppercase">{item.rejection}</p> : null}
        <div className="formActions">
          {owned ? (
            <>
              {EDITABLE_KINDS.includes(payload.entryKind) ? (
                <Button size="sm" onClick={() => setEditing({ item, entry: asEditable(item) })} aria-label={`Edit ${label}`}>Edit</Button>
              ) : null}
              <Button size="sm" variant="ghost" onClick={() => void change(retryPendingEntry(item))} aria-label={`Try ${label} again`}>Try again</Button>
            </>
          ) : (
            <Button size="sm" onClick={() => void change(claimPendingEntry(item, userId))} aria-label={`Save ${label} to my account`}>Save to my account</Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setDiscarding(item)} aria-label={`Discard ${label}`}>Discard</Button>
        </div>
      </li>
    );
  }

  return (
    <>
      <DialogBase
        open={open}
        title="Entries that need your attention"
        description="These are kept on this device and are not in your balances yet."
        onClose={onClose}
      >
        <div className="grid gap-6">
          {rejected.length ? (
            <section aria-labelledby="queued-rejected">
              <h3 id="queued-rejected" className="text-sm font-semibold text-on-surface">Could not be saved</h3>
              <ul>{rejected.map((item) => renderItem(item, true))}</ul>
            </section>
          ) : null}
          {unowned.length ? (
            <section aria-labelledby="queued-unowned">
              <h3 id="queued-unowned" className="text-sm font-semibold text-on-surface">Are these yours?</h3>
              <p className="mt-1 text-sm text-on-surface-soft">
                They were recorded offline before the app kept track of who was signed in. Check that they are yours and not already in Activity.
              </p>
              <ul>{unowned.map((item) => renderItem(item, false))}</ul>
            </section>
          ) : null}
          {!rejected.length && !unowned.length ? <p className="text-sm text-on-surface-soft">Nothing left to sort out.</p> : null}
          {error ? <p role="alert" className="text-sm text-negative">{error}</p> : null}
          <div className="formActions justify-end">
            <Button variant="ghost" onClick={onClose}>Close</Button>
          </div>
        </div>
      </DialogBase>
      <EditTransactionDialog
        transaction={editing?.entry ?? null}
        accounts={accounts}
        categories={categories}
        onClose={() => setEditing(null)}
        onSubmitChanges={saveChanges}
      />
      <ConfirmationDialog
        open={Boolean(discarding)}
        title="Discard this entry?"
        description="It was never saved to your account, so it cannot be recovered."
        confirmLabel="Discard entry"
        destructive
        onConfirm={() => {
          if (!discarding) return;
          const { id } = discarding;
          setDiscarding(null);
          void change(deletePendingTransaction(id));
        }}
        onClose={() => setDiscarding(null)}
      />
    </>
  );
}
