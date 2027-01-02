"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Field, FormDialog, Input, Select } from "@/components/ui";
import { typedAmount } from "@/lib/bills";
import { parseAmountMinor } from "@/lib/catch-up";
import { INCOME_FREQUENCY_LABELS, plainMoney, roughly, type ExpectedIncome, type Forecast, type IncomeFrequency } from "@/lib/forecast";
import { newIdempotencyKey } from "@/lib/idempotency";
import { usePlanChange } from "@/lib/use-planning";

/** Each opening is a form of its own, begun from what is true then. */
function useOpening(open: boolean) {
  const [opening, setOpening] = useState({ open, count: 0 });
  if (opening.open !== open) setOpening({ open, count: opening.count + (open ? 1 : 0) });
  return opening.count;
}

function useShowing() {
  const showing = useRef(true);
  useEffect(() => {
    showing.current = true;
    return () => { showing.current = false; };
  }, []);
  return showing;
}

type EverydayProps = { open: boolean; forecast: Forecast; onSaved: (forecast: Forecast) => void; onClose: () => void };

export function EverydayDialog(props: EverydayProps) {
  return <EverydayForm key={useOpening(props.open)} {...props} />;
}

function EverydayForm({ open, forecast: { currency, everydayMinor, usualEverydayMinor, everydayIsSet }, onSaved, onClose }: EverydayProps) {
  const { change, error, saving } = usePlanChange();
  const [amount, setAmount] = useState(everydayIsSet ? typedAmount(everydayMinor) || "0" : typedAmount(roughly(everydayMinor)));
  const [problem, setProblem] = useState("");
  const showing = useShowing();

  async function save(amountMinor: number | null) {
    setProblem("");
    const answer = await change<Forecast>("/v1/forecast/everyday", { method: "POST", body: { amountMinor } });
    if (!answer.saved) return;
    onSaved(answer.result);
    if (showing.current) onClose();
  }

  return (
    <FormDialog open={open} title="Everyday spending" pending={saving} error={problem || error} onClose={onClose}
      secondaryAction={everydayIsSet ? <Button variant="ghost" disabled={saving} onClick={() => void save(null)}>Use my usual</Button> : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        const amountMinor = parseAmountMinor(amount);
        if (amountMinor === null) return setProblem("Enter an amount such as 120, or 0.");
        void save(amountMinor);
      }}>
      <Field label={`Each day (${currency})`} hint={`Food, transport and anything else that is not a bill. Your usual is about ${plainMoney(roughly(usualEverydayMinor), currency)} a day.`}>
        {(props) => <Input {...props} required inputMode="decimal" placeholder="0.00" value={amount} onChange={(event) => setAmount(event.target.value)} />}
      </Field>
    </FormDialog>
  );
}

type IncomeProps = { open: boolean; /** Left out for a new one. */ income?: ExpectedIncome; currency: string; today: string; onClose: () => void };

export function IncomeDialog(props: IncomeProps) {
  return <IncomeForm key={useOpening(props.open)} {...props} />;
}

function IncomeForm({ open, income, currency, today, onClose }: IncomeProps) {
  const { change, error, saving } = usePlanChange();
  const [form, setForm] = useState({ name: income?.name ?? "", amount: typedAmount(income?.amountMinor), nextOn: income?.nextOn ?? today, frequency: income?.frequency ?? ("monthly" as IncomeFrequency) });
  const [problem, setProblem] = useState("");
  const key = useRef(newIdempotencyKey());
  const showing = useShowing();
  const set = (name: keyof typeof form) => (event: { target: { value: string } }) => setForm({ ...form, [name]: event.target.value });

  async function submit() {
    const amountMinor = parseAmountMinor(form.amount);
    if (!amountMinor) return setProblem("Enter an amount such as 350 or 350.50.");
    setProblem("");
    const { name, nextOn, frequency } = form;
    const answer = await (income
      ? change(`/v1/expected-income/${income.id}`, { method: "PATCH", body: { name, amountMinor, frequency, nextOn } })
      : change("/v1/expected-income", { method: "POST", key: key.current, body: { name, amountMinor, currency, frequency, nextOn } }));
    // Refused, the key may belong to one whose answer was lost.
    if (answer.saved || answer.refused) key.current = newIdempotencyKey();
    if (answer.saved && showing.current) onClose();
  }

  return (
    <FormDialog open={open} title={income ? "Change expected money" : "Add expected money"} pending={saving} error={problem || error} onClose={onClose}
      onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <div className="grid gap-4">
        <Field label="Name">{(props) => <Input {...props} required maxLength={200} placeholder="Salary, rent from the flat" value={form.name} onChange={set("name")} />}</Field>
        <Field label={`Amount (${currency})`} hint="What you receive, after tax.">{(props) => <Input {...props} required inputMode="decimal" placeholder="0.00" value={form.amount} onChange={set("amount")} />}</Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Next expected">{(props) => <Input {...props} type="date" required value={form.nextOn} onChange={set("nextOn")} />}</Field>
          <Field label="How often">
            {(props) => (
              <Select {...props} value={form.frequency} onChange={set("frequency")}>
                {Object.entries(INCOME_FREQUENCY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </Select>
            )}
          </Field>
        </div>
      </div>
    </FormDialog>
  );
}
