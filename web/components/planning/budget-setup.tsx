"use client";

import { useState } from "react";
import { PlanAlert } from "@/components/planning/plan-page";
import { Button, Field, Input, Money, Select } from "@/components/ui";
import { shortMoney, type Budget } from "@/lib/budgets";
import { typedAmount } from "@/lib/bills";
import { parseAmountMinor } from "@/lib/catch-up";
import { usePlanChange } from "@/lib/use-planning";

/** The first budget, begun from what is usually spent. */
export function BudgetSetup({ budget, onSaved }: { budget: Budget; onSaved: (budget: Budget) => void }) {
  const { change, error, saving } = usePlanChange();
  const { currency, choices } = budget;
  // Each category by itself: a parent and what is under it would count twice.
  const [rows, setRows] = useState(() => choices.filter(({ ownUsualMinor }) => ownUsualMinor > 0)
    .sort((a, b) => b.ownUsualMinor - a.ownUsualMinor)
    .map(({ categoryId, name, ownUsualMinor }) => ({ categoryId, name, usualMinor: ownUsualMinor, amount: typedAmount(ownUsualMinor).replace(/\.00$/, "") })));
  const [problem, setProblem] = useState("");
  const others = choices.filter(({ categoryId }) => !rows.some((row) => row.categoryId === categoryId));
  const began = rows.some(({ usualMinor }) => usualMinor > 0);
  const total = rows.reduce((sum, { amount }) => sum + (parseAmountMinor(amount) ?? 0), 0);

  async function save() {
    const wrong = rows.find(({ amount }) => amount.trim() && parseAmountMinor(amount) === null);
    if (wrong) return setProblem(`Enter an amount for ${wrong.name} such as 350 or 350.50, or leave it empty.`);
    const amounts = rows.map(({ categoryId, amount }) => ({ categoryId, amountMinor: parseAmountMinor(amount) ?? 0 })).filter(({ amountMinor }) => amountMinor > 0);
    if (!amounts.length) return setProblem("Enter an amount for at least one category.");
    setProblem("");
    const answer = await change<Budget>("/v1/budgets", { method: "POST", body: { currency, amounts } });
    if (answer.saved) onSaved(answer.result);
  }

  return (
    <form className="grid grid-cols-1 gap-5" noValidate onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <p className="text-sm text-on-surface-soft">
        {began
          ? "These start as what you usually spend. Change any amount, or empty it to leave that category out."
          : "Choose what you want to keep an eye on and how much to spend on it each month. Next month, this can start from what you usually spend."}
      </p>
      {rows.length ? (
        <ul className="card planCardList" aria-label="Amounts for each month">
          {rows.map((row) => (
            <li key={row.categoryId} className="flex items-center justify-between gap-4 py-3">
              <label htmlFor={`budget-${row.categoryId}`} className="min-w-0 flex-1">
                <span className="block break-words text-sm font-semibold text-on-surface">{row.name}</span>
                {row.usualMinor ? <span className="block text-xs text-on-surface-soft">Usually {shortMoney(row.usualMinor, currency)} a month</span> : null}
              </label>
              <div className="w-32 shrink-0">
                <Input id={`budget-${row.categoryId}`} inputMode="decimal" placeholder="No budget" className="text-right tabular-nums" value={row.amount}
                  onChange={(event) => { const amount = event.target.value; setRows((now) => now.map((one) => one.categoryId === row.categoryId ? { ...one, amount } : one)); }} />
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {others.length ? (
        <Field label={rows.length ? "Add another category" : "Category"}>
          {(props) => (
            <Select {...props} value="" onChange={(event) => {
              const chosen = others.find(({ categoryId }) => categoryId === event.target.value);
              if (chosen) setRows((now) => [...now, { categoryId: chosen.categoryId, name: chosen.name, usualMinor: 0, amount: "" }]);
            }}>
              <option value="">Choose one</option>
              {others.map(({ categoryId, name }) => <option key={categoryId} value={categoryId}>{name}</option>)}
            </Select>
          )}
        </Field>
      ) : null}
      <PlanAlert message={problem || error} />
      {rows.length ? (
        <>
          <p className="flex items-baseline justify-between gap-4 text-sm font-semibold text-on-surface">
            <span>Total each month</span>
            <Money amountMinor={total} currency={currency} />
          </p>
          <Button type="submit" block disabled={saving}>{saving ? "Saving..." : "Save budget"}</Button>
        </>
      ) : null}
    </form>
  );
}
