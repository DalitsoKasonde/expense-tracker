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
              <div className="flex flex-wrap gap-x-5">
                <AddEntryButton className="planLink min-h-10 sm:min-h-0" initialEntryKind="saving_transfer" initialDestinationAccountId={one.accountId} label={`Put money in "${one.name}"`}>Put money in</AddEntryButton>
                <button type="button" className="planLink min-h-10 sm:min-h-0" aria-label={`Change the target of "${one.name}"`} onClick={() => setAiming(one)}>{one.targetMinor ? "Change target" : "Set a target"}</button>
                <button type="button" className="planLink is-quiet min-h-10 sm:min-h-0" aria-label={`Take "${one.name}" off this goal`} title="The money stays where it is" onClick={() => void change(`/v1/goal-savings/${one.id}?goalId=${goal.id}`, { method: "DELETE" })}>Take off</button>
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
      <ChangeTarget goalId={goal.id} saving={aiming} onClose={() => setAiming(null)} />
    </section>
  );
}

type Group = { id: string; name: string; currency: string; isShareoutGroup: boolean; currentBalance: number; targetMinor: number | null; goalId?: string | null };

/** Counts the openings of a dialog, so that each can be a form of its own, begun from what is true then. */
function useOpening(open: boolean) {
  const [state, setState] = useState({ open, count: 0 });
  if (state.open !== open) setState({ open, count: state.count + (open ? 1 : 0) });
  return state.count;
}

/** Whether this form is still the one showing, for an answer that comes back after it was closed and opened again. */
function useShowing() {
  const showing = useRef(true);
  useEffect(() => {
    showing.current = true;
    return () => { showing.current = false; };
  }, []);
  return showing;
}

function AddSavings({ open, goal, onClose }: { open: boolean; goal: GoalDetail; onClose: () => void }) {
  const opening = useOpening(open);
  // The goal itself takes a moment to show what was just added.
  const [added, setAdded] = useState(false);
  return <SavingsForm key={opening} open={open} goal={goal} name={added || goal.savings?.length ? "" : goal.name} onAdded={() => setAdded(true)} onClose={onClose} />;
}

function SavingsForm({ open, goal, name, onAdded, onClose }: { open: boolean; goal: GoalDetail; name: string; onAdded: () => void; onClose: () => void }) {
  const showing = useShowing();
  const { change, error, saving } = usePlanChange();
  const { currency } = useUserCurrency();
  const { data } = usePlan<Group[]>(open ? "/v1/savings-groups" : null);
  const free = (data ?? []).filter((group) => !group.isShareoutGroup && !group.goalId);
  const [picked, setPicked] = useState<"new" | "have">("new");
  // The last free one can be taken while this is open.
  const kind = free.length ? picked : "new";
  const [form, setForm] = useState({ name, target: "", saved: "", savingsId: "" });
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
    if (answer.saved) onAdded();
    if (answer.saved && showing.current) onClose();
  }

  return (
    <FormDialog open={open} title="Add savings" submitLabel={kind === "new" ? "Start saving" : "Add to this goal"} pending={saving} error={problem || error} onClose={onClose}
      onSubmit={(event) => { event.preventDefault(); void submit(); }}>
      <div className="grid gap-4">
        {free.length ? <Segmented label="Which savings" options={[{ value: "new", label: "Start new" }, { value: "have", label: "I already have some" }]} value={kind} onChange={setPicked} /> : null}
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

function ChangeTarget(props: { goalId: string; saving: GoalSaving | null; onClose: () => void }) {
  return <TargetForm key={useOpening(props.saving !== null)} {...props} />;
}

function TargetForm({ goalId, saving, onClose }: { goalId: string; saving: GoalSaving | null; onClose: () => void }) {
  const showing = useShowing();
  const { change, error, saving: pending } = usePlanChange();
  const minor = saving?.targetMinor;
  // Whole and remainder apart, so the amount never passes through a fraction.
  const [target, setTarget] = useState(minor ? `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}` : "");
  const [problem, setProblem] = useState("");

  return (
    <FormDialog open={saving !== null} title={saving?.name ?? ""} submitLabel="Save target" pending={pending} error={problem || error} onClose={onClose}
      onSubmit={async (event) => {
        event.preventDefault();
        const targetMinor = parseAmountMinor(target);
        if (!targetMinor) return setProblem("Enter how much you need, such as 1500 or 1500.50.");
        setProblem("");
        if (!saving) return;
        const answer = await change(`/v1/goal-savings/${saving.id}`, { method: "PATCH", body: { goalId, targetMinor } });
        if (answer.saved && showing.current) onClose();
      }}>
      <Field label={`How much you need (${saving?.currency ?? ""})`}>{(props) => <Input {...props} required inputMode="decimal" value={target} onChange={(event) => setTarget(event.target.value)} />}</Field>
    </FormDialog>
  );
}
