"use client";

import { useEffect, useRef, useState } from "react";
import { AddEntryButton } from "@/components/add-entry-button";
import { Saved } from "@/components/planning/goal-board";
import { Progress } from "@/components/planning/plan-page";
import { Segmented } from "@/components/planning/segmented";
import type { Change } from "@/components/planning/task-row";
import { Button, Field, FormDialog, Input, Select } from "@/components/ui";
import { parseAmountMinor } from "@/lib/catch-up";
import { newIdempotencyKey } from "@/lib/idempotency";
import type { GoalDetail, GoalSaving } from "@/lib/planning";
import { usePlan, usePlanChange } from "@/lib/use-planning";
import { useUserCurrency } from "@/lib/use-user-currency";

/** The money for a goal. Each is a savings goal, with an account of its own, that Money shows too. */
export function GoalSavings({ goal, change }: { goal: GoalDetail; change: Change }) {
  const savings = goal.savings ?? [];
  const [adding, setAdding] = useState(false);
  const [aiming, setAiming] = useState<GoalSaving | null>(null);

  return (
    <section aria-label="Money for this goal" className="grid grid-cols-1 gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="planHeading">Money for this goal</h2>
        {savings.length ? <button type="button" className="planLink" onClick={() => setAdding(true)}>Add savings</button> : null}
      </div>
      {savings.length ? (
        <ul className="card planCardList">
          {savings.map((one) => (
            <li key={one.id} className="grid gap-2 py-4">
              <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <span className="min-w-0 break-words text-sm font-semibold text-on-surface">{one.name}</span>
                <span className="text-xs text-on-surface-soft"><Saved {...one} /></span>
              </div>
              {one.targetMinor ? <Progress label={one.name} done={one.savedMinor} total={one.targetMinor} /> : null}
              <div className="flex flex-wrap gap-x-5 gap-y-1">
                <AddEntryButton className="planLink" initialEntryKind="saving_transfer" initialDestinationAccountId={one.accountId} label={`Put money in "${one.name}"`}>Put money in</AddEntryButton>
                <button type="button" className="planLink" aria-label={`Change the target of "${one.name}"`} onClick={() => setAiming(one)}>{one.targetMinor ? "Change target" : "Set a target"}</button>
                <button type="button" className="planLink is-quiet" aria-label={`Take "${one.name}" off this goal`} title="The money stays where it is" onClick={() => void change(`/v1/goal-savings/${one.id}`, { method: "DELETE" })}>Take off</button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <div className="grid justify-items-start gap-3">
          <p className="text-sm text-on-surface-soft">If it costs something, set how much you need and save towards it here.</p>
          <Button variant="ghost" size="sm" onClick={() => setAdding(true)}>Add savings</Button>
        </div>
      )}
      <AddSavings open={adding} goal={goal} onClose={() => setAdding(false)} />
      <ChangeTarget saving={aiming} onClose={() => setAiming(null)} />
    </section>
  );
}

type Group = { id: string; name: string; currency: string; isShareoutGroup: boolean; currentBalance: number; targetMinor: number | null; goalId?: string | null };

function AddSavings({ open, goal, onClose }: { open: boolean; goal: GoalDetail; onClose: () => void }) {
  const [opening, setOpening] = useState(0);
  // Each opening is a form of its own, so a slow save from the last one cannot reach into it.
  useEffect(() => (open ? () => setOpening((now) => now + 1) : undefined), [open]);
  return <SavingsForm key={opening} open={open} goal={goal} onClose={onClose} />;
}

function SavingsForm({ open, goal, onClose }: { open: boolean; goal: GoalDetail; onClose: () => void }) {
  const { change, error, saving } = usePlanChange();
  const { currency } = useUserCurrency();
  const { data } = usePlan<Group[]>(open ? "/v1/savings-groups" : null);
  const free = (data ?? []).filter((group) => !group.isShareoutGroup && !group.goalId);
  const [kind, setKind] = useState<"new" | "have">("new");
  const [form, setForm] = useState({ name: goal.savings?.length ? "" : goal.name, target: "", saved: "", savingsId: "" });
  const [problem, setProblem] = useState("");
  const key = useRef(newIdempotencyKey());

  async function submit() {
    setProblem("");
    let body: Record<string, string | number> = { goalId: goal.id, savingsId: form.savingsId };
    if (kind === "new") {
      const targetMinor = parseAmountMinor(form.target);
      const alreadySavedMinor = form.saved.trim() ? parseAmountMinor(form.saved) : 0;
      if (!targetMinor) return setProblem("Enter how much you need, such as 1500 or 1500.50.");
      if (alreadySavedMinor === null) return setProblem("Enter what you have already saved as an amount, such as 200, or leave it empty.");
      body = { goalId: goal.id, name: form.name, targetMinor, alreadySavedMinor, currency };
    }
    const answer = await change("/v1/goal-savings", { method: "POST", key: key.current, body });
    // Refused, the key may belong to savings whose answer was lost.
    if (answer.saved || answer.refused) key.current = newIdempotencyKey();
    if (answer.saved) onClose();
  }

  return (
    <FormDialog open={open} title="Add savings" submitLabel={kind === "new" ? "Start saving" : "Add to this goal"} pending={saving} error={problem || error} onClose={onClose}
      onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <div className="grid gap-4">
        {free.length ? <Segmented label="Which savings" options={[{ value: "new", label: "Start new" }, { value: "have", label: "I already have some" }]} value={kind} onChange={setKind} /> : null}
        {kind === "new" ? (
          <>
            <Field label="What it is for">{(props) => <Input {...props} required maxLength={200} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />}</Field>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={`How much you need (${currency})`}>{(props) => <Input {...props} required inputMode="decimal" placeholder="0.00" value={form.target} onChange={(event) => setForm({ ...form, target: event.target.value })} />}</Field>
              <Field label="Already saved, if any">{(props) => <Input {...props} inputMode="decimal" placeholder="0.00" value={form.saved} onChange={(event) => setForm({ ...form, saved: event.target.value })} />}</Field>
            </div>
            <p className="text-sm text-on-surface-soft">This opens a savings account in Money. What you have already saved is added to it without taking anything out of your other accounts.</p>
          </>
        ) : (
          <Field label="Savings" hint="Only savings goals that are not part of another goal.">
            {(props) => (
              <Select {...props} required value={form.savingsId} onChange={(event) => setForm({ ...form, savingsId: event.target.value })}>
                <option value="">Choose one</option>
                {free.map((group) => <option key={group.id} value={group.id}>{group.name} ({group.currency})</option>)}
              </Select>
            )}
          </Field>
        )}
      </div>
    </FormDialog>
  );
}

function ChangeTarget({ saving, onClose }: { saving: GoalSaving | null; onClose: () => void }) {
  const { change, error, saving: pending, clearError } = usePlanChange();
  const [target, setTarget] = useState("");
  const [problem, setProblem] = useState("");
  const current = useRef(saving);
  current.current = saving;
  const id = saving?.id;
  useEffect(() => {
    if (!id) return;
    const minor = current.current?.targetMinor;
    // Whole and remainder apart, so the amount never passes through a fraction.
    setTarget(minor ? `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}` : "");
    setProblem("");
    clearError();
  }, [clearError, id]);

  return (
    <FormDialog open={saving !== null} title={saving?.name ?? ""} submitLabel="Save target" pending={pending} error={problem || error} onClose={onClose}
      onSubmit={async (event) => {
        event.preventDefault();
        const targetMinor = parseAmountMinor(target);
        if (!targetMinor) return setProblem("Enter how much you need, such as 1500 or 1500.50.");
        setProblem("");
        if (id && (await change(`/v1/goal-savings/${id}`, { method: "PATCH", body: { targetMinor } })).saved) onClose();
      }}>
      <Field label={`How much you need (${saving?.currency ?? ""})`}>{(props) => <Input {...props} required inputMode="decimal" value={target} onChange={(event) => setTarget(event.target.value)} />}</Field>
    </FormDialog>
  );
}
