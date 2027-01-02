"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import { ProjectField } from "@/components/add-entry/project-field";
import { useApiCall } from "@/lib/client-api";
import { Button, ConfirmationDialog, FormDialog, type TransactionRowData } from "@/components/ui";
import { ApiRequestError } from "@/lib/api-error";
import { notifyEntriesChanged } from "@/lib/entries-bus";
import { formatMoney } from "@/lib/format-money";

export type EditableTransaction = TransactionRowData & {
  accountId?: string;
  destinationAccountId?: string | null;
  categoryId?: string | null;
  incomeSourceId?: string | null;
  businessId?: string | null;
  source?: string;
  assetId?: string | null;
  projectId?: string | null;
  loanId?: string | null;
  originEventType?: string | null;
};

type AccountOption = {
  id: string;
  name: string;
  accountType?: string;
  accountClass?: string;
  currency?: string;
};

type CategoryOption = {
  id: string;
  name: string;
  categoryGroup?: string;
};

export type TransactionChanges = {
  transactionDate: string;
  entryKind: string;
  amount: number;
  accountId?: string;
  destinationAccountId?: string;
  categoryId?: string;
  incomeSourceId?: string;
  businessId?: string;
  /** Empty to take it out of the one it was in. Left out when that did not change. */
  projectId?: string;
  note?: string;
};

type Props = {
  transaction: EditableTransaction | null;
  accounts: AccountOption[];
  categories: CategoryOption[];
  onClose: () => void;
  onSaved?: (transaction: EditableTransaction) => void;
  /**
   * Handles the changes instead of the API, for an entry still queued on this
   * device. There is nothing on the server to delete then, so Delete is hidden.
   */
  onSubmitChanges?: (changes: TransactionChanges) => Promise<void>;
};

function toMinor(value: string) {
  return Math.round((Number.parseFloat(value || "0") || 0) * 100);
}

function toMajor(value: number) {
  return (value / 100).toFixed(2);
}

function isTransfer(entryKind: string) {
  return ["saving_transfer", "loan_receivable_advance", "loan_receivable_repayment"].includes(entryKind);
}

export function EditTransactionDialog({ transaction, accounts, categories, onClose, onSaved, onSubmitChanges }: Props) {
  const apiCall = useApiCall();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [form, setForm] = useState({ transactionDate: "", amount: "", accountId: "", destinationAccountId: "", categoryId: "", projectId: "", note: "" });

  useEffect(() => {
    if (!transaction) return;
    setForm({
      transactionDate: transaction.transactionDate.slice(0, 10),
      amount: toMajor(transaction.amount),
      accountId: transaction.accountId ?? "",
      destinationAccountId: transaction.destinationAccountId ?? "",
      categoryId: transaction.categoryId ?? "",
      projectId: transaction.projectId ?? "",
      note: transaction.note ?? "",
    });
    setError("");
    setConfirmingDelete(false);
    setDeleteError("");
  }, [transaction]);

  const matchingAccounts = useMemo(
    () => accounts.filter((account) => account.currency === transaction?.currency && account.accountClass === "asset"),
    [accounts, transaction?.currency],
  );
  const sourceAccounts = useMemo(() => matchingAccounts.filter((account) => {
    if (transaction?.entryKind === "loan_receivable_repayment") return account.accountType === "receivable";
    return account.accountType !== "receivable" && account.accountType !== "investment";
  }), [matchingAccounts, transaction?.entryKind]);
  const destinationAccounts = useMemo(() => matchingAccounts.filter((account) => {
    if (account.id === form.accountId) return false;
    if (transaction?.entryKind === "loan_receivable_advance") return account.accountType === "receivable";
    if (transaction?.entryKind === "loan_receivable_repayment") return account.accountType !== "receivable" && account.accountType !== "investment";
    return account.accountType !== "receivable" && account.accountType !== "investment";
  }), [form.accountId, matchingAccounts, transaction?.entryKind]);
  const categoryGroup = transaction?.entryKind === "income_earned" ? "income" : "expense";
  const matchingCategories = categories.filter((category) => category.categoryGroup === categoryGroup);
  const showCategory = transaction?.entryKind === "expense_living" || transaction?.entryKind === "income_earned";

  // A fee is in the project of the payment it was charged on.
  const showProject = transaction?.entryKind === "expense_living" && transaction.originEventType !== "transaction_fee";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!transaction) return;
    const amount = toMinor(form.amount);
    if (amount <= 0) {
      setError("Amount must be greater than zero");
      return;
    }
    setPending(true);
    setError("");
    const changes: TransactionChanges = {
      transactionDate: form.transactionDate,
      entryKind: transaction.entryKind,
      amount,
      accountId: form.accountId || undefined,
      destinationAccountId: isTransfer(transaction.entryKind) ? form.destinationAccountId || undefined : undefined,
      categoryId: showCategory ? form.categoryId || undefined : undefined,
      incomeSourceId: transaction.incomeSourceId || undefined,
      businessId: transaction.businessId || undefined,
      projectId: showProject && form.projectId !== (transaction.projectId ?? "") ? form.projectId : undefined,
      note: form.note.trim() || undefined,
    };
    try {
      if (onSubmitChanges) {
        await onSubmitChanges(changes);
        onClose();
        return;
      }
      const updated = await apiCall<EditableTransaction>(`/v1/transactions/${transaction.id}`, {
        method: "PATCH",
        body: changes,
      });
      if (!updated) throw new Error("Could not update transaction");
      onSaved?.({ ...transaction, ...updated, categoryName: categories.find((category) => category.id === updated.categoryId)?.name });
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update transaction");
    } finally {
      setPending(false);
    }
  }

  async function deleteEntry() {
    if (!transaction) return;
    setPending(true);
    setDeleteError("");
    try {
      await apiCall(`/v1/transactions/${transaction.id}`, { method: "DELETE" });
    } catch (reason) {
      // Already gone, deleted from another device, is what was asked for.
      if (!(reason instanceof ApiRequestError && reason.status === 404)) {
        setDeleteError(reason instanceof Error ? reason.message : "Could not delete this entry");
        setPending(false);
        return;
      }
    }
    setPending(false);
    setConfirmingDelete(false);
    notifyEntriesChanged();
    onClose();
  }

  const deleteSummary = transaction
    ? `${transaction.note?.trim() || transaction.categoryName || "This entry"}, ${formatMoney(transaction.amount, transaction.currency)} on ${new Date(transaction.transactionDate).toLocaleDateString()}, will be removed and your balances will be updated.${transaction.originEventType === "transaction_with_fee" ? " Its transaction fee will be removed too." : ""}`
    : undefined;

  return (
    <>
      <FormDialog
        open={Boolean(transaction)}
        title="Edit transaction"
        description="Correct the account or transaction details. Linked investment and loan ledger rows are protected."
        submitLabel="Save changes"
        pending={pending}
        error={error}
        secondaryAction={onSubmitChanges ? undefined : <Button variant="danger" onClick={() => setConfirmingDelete(true)} disabled={pending}>Delete</Button>}
        onSubmit={submit}
        onClose={onClose}
      >
        <div className="grid gap-4">
          <div className="splitFields">
            <div className="field">
              <label htmlFor="edit-transaction-date">Date</label>
              <input id="edit-transaction-date" type="date" value={form.transactionDate} onChange={(event) => setForm((current) => ({ ...current, transactionDate: event.target.value }))} required />
            </div>
            <div className="field">
              <label htmlFor="edit-transaction-amount">Amount ({transaction?.currency})</label>
              <input id="edit-transaction-amount" type="number" min="0.01" step="0.01" value={form.amount} onChange={(event) => setForm((current) => ({ ...current, amount: event.target.value }))} required />
            </div>
          </div>
          <div className="field">
            <label htmlFor="edit-transaction-account">{transaction?.entryKind === "saving_transfer" ? "From account" : "Account"}</label>
            <select id="edit-transaction-account" value={form.accountId} onChange={(event) => setForm((current) => ({ ...current, accountId: event.target.value }))} required={transaction?.source !== "historical_backfill"}>
              {transaction?.source === "historical_backfill" ? <option value="">No account (historical)</option> : <option value="">Select account</option>}
              {sourceAccounts.map((account) => <option key={account.id} value={account.id}>{account.name} · {account.currency}</option>)}
            </select>
          </div>
          {transaction && isTransfer(transaction.entryKind) ? (
            <div className="field">
              <label htmlFor="edit-transaction-destination">To account</label>
              <select id="edit-transaction-destination" value={form.destinationAccountId} onChange={(event) => setForm((current) => ({ ...current, destinationAccountId: event.target.value }))} required>
                <option value="">Select destination</option>
                {destinationAccounts.map((account) => <option key={account.id} value={account.id}>{account.name} · {account.currency}</option>)}
              </select>
            </div>
          ) : null}
          {showCategory ? (
            <div className="field">
              <label htmlFor="edit-transaction-category">Category</label>
              <select id="edit-transaction-category" value={form.categoryId} onChange={(event) => setForm((current) => ({ ...current, categoryId: event.target.value }))}>
                <option value="">No category</option>
                {matchingCategories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
              </select>
            </div>
          ) : null}
          {showProject ? <ProjectField value={form.projectId} onChange={(projectId) => setForm((current) => ({ ...current, projectId }))} /> : null}
          <div className="field">
            <label htmlFor="edit-transaction-note">Note</label>
            <textarea id="edit-transaction-note" value={form.note} onChange={(event) => setForm((current) => ({ ...current, note: event.target.value }))} />
          </div>
        </div>
      </FormDialog>
      <ConfirmationDialog
        open={Boolean(transaction) && confirmingDelete}
        title="Delete this entry?"
        description={deleteSummary}
        confirmLabel={pending ? "Deleting..." : "Delete entry"}
        destructive
        pending={pending}
        error={deleteError}
        onConfirm={() => void deleteEntry()}
        onClose={() => setConfirmingDelete(false)}
      />
    </>
  );
}
