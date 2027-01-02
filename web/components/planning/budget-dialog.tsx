"use client";

import { useEffect, useRef, useState } from "react";
import { Button, Field, FormDialog, Input, Select } from "@/components/ui";
import { shortMoney, type Budget, type BudgetCategory } from "@/lib/budgets";
import { typedAmount } from "@/lib/bills";
import { parseAmountMinor } from "@/lib/catch-up";
import { usePlanChange } from "@/lib/use-planning";

type Props = { open: boolean; budget: Budget; /** Left out to add one. */ category?: BudgetCategory; onSaved: (budget: Budget) => void; onClose: () => void };

/** Each opening is a form of its own, begun from what is true then. */
export function BudgetDialog(props: Props) {
  const [opening, setOpening] = useState({ open: props.open, count: 0 });
  if (opening.open !== props.open) setOpening({ open: props.open, count: opening.count + (props.open ? 1 : 0) });
  return <BudgetForm key={opening.count} {...props} />;
}

function BudgetForm({ open, budget, category, onSaved, onClose }: Props) {
  const { change, error, saving } = usePlanChange();
  const { currency } = budget;
  const [categoryId, setCategoryId] = useState(category?.categoryId ?? "");
  const [amount, setAmount] = useState(typedAmount(category?.amountMinor));
  const [essential, setEssential] = useState(category?.essential ?? false);
  const [problem, setProblem] = useState("");
  const showing = useRef(true);
  useEffect(() => {
    showing.current = true;
    return () => { showing.current = false; };
  }, []);

  const free = budget.choices.filter((choice) => !budget.categories.some((one) => one.categoryId === choice.categoryId));
  const choice = budget.choices.find((one) => one.categoryId === categoryId);
  const hint = [
    choice?.usualMinor ? `You usually spend about ${shortMoney(choice.usualMinor, currency)}.` : "",
    choice?.hasSubcategories ? "Covers its subcategories too, except any with a budget of their own." : "",
  ].filter(Boolean).join(" ");

  async function save(amountMinor: number) {
    setProblem("");
    const answer = await change<Budget>("/v1/budgets", { method: "POST", body: { currency, amounts: [{ categoryId, amountMinor, essential }] } });
    if (!answer.saved) return;
    onSaved(answer.result);
    if (showing.current) onClose();
  }

  return (
    <FormDialog open={open} title={category?.name ?? "Add a category"} pending={saving} error={problem || error} onClose={onClose}
      secondaryAction={category ? <Button variant="ghost" disabled={saving} onClick={() => void save(0)}>Remove</Button> : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        const amountMinor = parseAmountMinor(amount);
        if (!amountMinor) return setProblem("Enter an amount such as 350 or 350.50.");
        void save(amountMinor);
      }}>
      <div className="grid gap-4">
        {category ? null : (
          <Field label="Category">
            {(props) => (
              <Select {...props} required value={categoryId} onChange={(event) => setCategoryId(event.target.value)}>
                <option value="">Choose one</option>
                {free.map((one) => <option key={one.categoryId} value={one.categoryId}>{one.name}</option>)}
              </Select>
            )}
          </Field>
        )}
        <Field label={`Each month (${currency})`} hint={hint || undefined}>
          {(props) => <Input {...props} required inputMode="decimal" placeholder="0.00" value={amount} onChange={(event) => setAmount(event.target.value)} />}
        </Field>
        <label className="checkboxRow min-h-10">
          <input type="checkbox" className="size-5 shrink-0 accent-primary" checked={essential} onChange={(event) => setEssential(event.target.checked)} />
          I can&rsquo;t do without this
        </label>
        {category ? <p className="text-sm text-on-surface-soft">A change starts this month. Earlier months keep the budget they had.</p> : null}
      </div>
    </FormDialog>
  );
}
