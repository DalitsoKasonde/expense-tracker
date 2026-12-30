"use client";

import { useEffect, useRef, useState } from "react";
import { Field, FormDialog, Input, Select } from "@/components/ui";
import { FREQUENCY_LABELS, typedAmount, type Bill, type Frequency } from "@/lib/bills";
import { parseAmountMinor } from "@/lib/catch-up";
import { newIdempotencyKey } from "@/lib/idempotency";
import { spendableAccounts } from "@/lib/spendable-accounts";
import { usePlan, usePlanChange } from "@/lib/use-planning";
import { useUserCurrency } from "@/lib/use-user-currency";

type Account = { id: string; name: string; currency: string; accountType: string; accountClass: string };
type Category = { id: string; name: string; categoryGroup: string };
type Props = { open: boolean; /** Left out for a new one. */ bill?: Bill; today: string; onClose: () => void };

/** Each opening is a form of its own, begun from what is true then. */
export function BillDialog(props: Props) {
  const [opening, setOpening] = useState({ open: props.open, count: 0 });
  if (opening.open !== props.open) setOpening({ open: props.open, count: opening.count + (props.open ? 1 : 0) });
  return <BillForm key={opening.count} {...props} />;
}

function BillForm({ open, bill, today, onClose }: Props) {
  const { change, error, saving } = usePlanChange();
  const { currency: userCurrency } = useUserCurrency();
  const { data: loadedAccounts } = usePlan<Account[]>(open ? "/v1/accounts" : null);
  const { data: loadedCategories } = usePlan<Category[]>(open ? "/v1/categories" : null);
  const accounts = spendableAccounts(loadedAccounts ?? []);
  const categories = (loadedCategories ?? []).filter(({ categoryGroup }) => categoryGroup === "expense");
  const [form, setForm] = useState({
    name: bill?.name ?? "",
    amount: typedAmount(bill?.amountMinor),
    frequency: bill?.frequency ?? ("monthly" as Frequency),
    nextDue: bill?.nextDue ?? today,
    accountId: bill?.accountId ?? "",
    categoryId: bill?.categoryId ?? "",
  });
  const [problem, setProblem] = useState("");
  const key = useRef(newIdempotencyKey());
  const showing = useRef(true);
  useEffect(() => {
    showing.current = true;
    return () => { showing.current = false; };
  }, []);

  const account = accounts.find(({ id }) => id === form.accountId);
  // Paid from an account, a bill is in that account's money.
  const currency = account?.currency ?? bill?.currency ?? userCurrency;

  async function submit() {
    const amountMinor = form.amount.trim() ? parseAmountMinor(form.amount) : 0;
    if (amountMinor === null || (form.amount.trim() && !amountMinor)) return setProblem("Enter an amount such as 350 or 350.50, or leave it empty.");
    setProblem("");
    const { name, frequency, nextDue, accountId, categoryId } = form;
    // Named one by one: the server refuses a field it does not know.
    const body = { name, amountMinor, currency, frequency, nextDue, accountId, categoryId };
    const answer = await (bill
      ? change(`/v1/bills/${bill.id}`, { method: "PATCH", body })
      : change("/v1/bills", { method: "POST", key: key.current, body }));
    // Refused, the key may belong to a bill whose answer was lost.
    if (answer.saved || answer.refused) key.current = newIdempotencyKey();
    if (answer.saved && showing.current) onClose();
  }

  const set = (name: keyof typeof form) => (event: { target: { value: string } }) => setForm({ ...form, [name]: event.target.value });

  return (
    <FormDialog open={open} title={bill ? "Change bill" : "New bill"} submitLabel="Save bill" pending={saving} error={problem || error} onClose={onClose}
      onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <div className="grid gap-4">
        <Field label="What it is for">{(props) => <Input {...props} required maxLength={200} placeholder="Rent, school fees, DStv" value={form.name} onChange={set("name")} />}</Field>
        <Field label={`Amount (${currency})`} hint="Leave it empty if it changes each time.">
          {(props) => <Input {...props} inputMode="decimal" placeholder="0.00" value={form.amount} onChange={set("amount")} />}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="How often">
            {(props) => (
              <Select {...props} value={form.frequency} onChange={set("frequency")}>
                {Object.entries(FREQUENCY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </Select>
            )}
          </Field>
          <Field label="Next due">{(props) => <Input {...props} type="date" required value={form.nextDue} onChange={set("nextDue")} />}</Field>
          <Field label="Usually paid from">
            {(props) => (
              <Select {...props} value={form.accountId} onChange={set("accountId")}>
                <option value="">Choose when paying</option>
                {accounts.map((one) => <option key={one.id} value={one.id}>{one.name} ({one.currency})</option>)}
                {/* Closed since, or still loading: saving must not quietly pick another. */}
                {form.accountId && !account ? <option value={form.accountId}>{loadedAccounts ? "An account you have closed" : "Loading..."}</option> : null}
              </Select>
            )}
          </Field>
          <Field label="Category">
            {(props) => (
              <Select {...props} value={form.categoryId} onChange={set("categoryId")}>
                <option value="">None</option>
                {categories.map((one) => <option key={one.id} value={one.id}>{one.name}</option>)}
                {form.categoryId && !categories.some(({ id }) => id === form.categoryId) ? <option value={form.categoryId}>Loading...</option> : null}
              </Select>
            )}
          </Field>
        </div>
      </div>
    </FormDialog>
  );
}
