"use client";

import { useState, type FormEvent } from "react";
import { Field, FormDialog, Input, Money, Select } from "@/components/ui";
import { useApiCall } from "@/lib/client-api";
import { isPastDate, localDate } from "@/lib/date-terms";

type AccountOption = { id: string; name: string; currency: string };

/**
 * Records that a matured bond's principal has arrived.
 *
 * The amount is shown, not edited: principal is what the bond says it is, and a
 * bank charge on the way in is an expense of its own. Mount it only while open,
 * so each bond starts from its own defaults.
 */
export function ConfirmRedemptionDialog({ assetId, bondName, currency, amountMinor, maturityDate, scheduledAccountId, canCloseAsHistory, accounts, onConfirmed, onClose }: {
  assetId: string;
  bondName: string;
  currency: string;
  amountMinor: number;
  maturityDate: string;
  /** Empty when the bond was bought before its account was tracked. */
  scheduledAccountId: string;
  /** The server allows this only when no tracked account ever paid for the bond. */
  canCloseAsHistory: boolean;
  accounts: AccountOption[];
  onConfirmed: () => void;
  onClose: () => void;
}) {
  const apiCall = useApiCall();
  const today = localDate();
  const [paymentDate, setPaymentDate] = useState("");
  const [chosenAccountId, setChosenAccountId] = useState<string | null>(null);
  const [historical, setHistorical] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Derived rather than stored, so accounts that finish loading after the
  // dialog opens still fill it in. Only the bond's own account is suggested, and
  // the date is left blank: a confirmation cannot be undone, so neither is guessed.
  const accountId = chosenAccountId ?? accounts.find((account) => account.id === scheduledAccountId)?.id ?? "";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      await apiCall(`/v1/bonds/${assetId}/redemption/confirm`, {
        method: "POST",
        body: {
          cashAccountId: historical ? undefined : accountId,
          amountMinor,
          paymentDate,
          historicalBackfill: historical || undefined,
        },
      });
      onConfirmed();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The principal could not be confirmed. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <FormDialog
      open
      title="Confirm principal received"
      description={`Only confirm once the money from ${bondName} has reached you.`}
      submitLabel="Confirm receipt"
      pending={saving}
      error={error || undefined}
      onSubmit={submit}
      onClose={onClose}
    >
      <div className="grid gap-4">
        <p>
          <span className="muted">Principal</span>
          <strong className="mt-1 block text-xl"><Money amountMinor={amountMinor} currency={currency} /></strong>
        </p>
        <Field label="Date received">
          {(field) => (
            <Input {...field} type="date" min={maturityDate} max={today} value={paymentDate} onChange={(event) => setPaymentDate(event.target.value)} required />
          )}
        </Field>
        {historical ? (
          <p className="muted">No account will be changed. The bond is closed and kept in your history.</p>
        ) : (
          <Field label="Received into" hint={accounts.length ? undefined : `Add a ${currency} account in Settings first.`}>
            {(field) => (
              <Select {...field} value={accountId} onChange={(event) => setChosenAccountId(event.target.value)} required>
                <option value="">Select account</option>
                {accounts.map((account) => <option key={account.id} value={account.id}>{account.name} · {account.currency}</option>)}
              </Select>
            )}
          </Field>
        )}
        {canCloseAsHistory && isPastDate(maturityDate, today) ? (
          <label className="flex cursor-pointer items-start gap-3">
            <input type="checkbox" className="mt-1 size-4 accent-primary" checked={historical} onChange={(event) => setHistorical(event.target.checked)} />
            <span>I received this before tracking the account here, so leave my balances alone</span>
          </label>
        ) : null}
      </div>
    </FormDialog>
  );
}
