"use client";

import { useRef, useState } from "react";
import { HabitsIcon } from "@/components/nav-icons";
import { HabitTable } from "@/components/planning/habits";
import { PlanAlert, PlanPage, PlanSkeleton } from "@/components/planning/plan-page";
import { AsyncErrorState, Button, Input } from "@/components/ui";
import { newIdempotencyKey } from "@/lib/idempotency";
import { habitSummary, type HabitList } from "@/lib/planning";
import { usePlan, usePlanChange, usePlanningDay } from "@/lib/use-planning";

export default function HabitsPage() {
  const { data, error, loading, reload } = usePlan<HabitList>("/v1/habits");
  const { change, error: changeError } = usePlanChange();
  const today = usePlanningDay(data?.date, reload);

  return (
    <PlanPage title="Habits" subtitle={data?.habits.length ? `${data.date === today ? `${habitSummary(data.habits)} ` : ""}Tap any day to correct it.` : "Small things worth repeating."}>
      <PlanAlert message={changeError} />
      {loading ? <PlanSkeleton /> : null}
      {error ? <AsyncErrorState title="We couldn't load your habits" description="They are safe. Check your connection and try again." onRetry={() => void reload()} /> : null}
      {data && !data.habits.length ? (
        <div className="planEmpty">
          <HabitsIcon aria-hidden="true" />
          <h2 className="planHeading">What would you like to do every day?</h2>
          <p>Start with one, small enough to keep on a bad day. You tick it on Today.</p>
        </div>
      ) : null}
      {data?.habits.length ? <HabitTable data={data} today={today} change={change} /> : null}
      {data ? <AddHabit /> : null}
    </PlanPage>
  );
}

function AddHabit() {
  const { change, error, saving } = usePlanChange();
  const [name, setName] = useState("");
  const key = useRef(newIdempotencyKey());

  return (
    <form
      className="grid max-w-xl gap-3"
      onSubmit={async (event) => {
        event.preventDefault();
        if (saving) return;
        const answer = await change("/v1/habits", { method: "POST", key: key.current, body: { name } });
        // Refused, the key may belong to a habit whose answer was lost. Only one
        // that never got through may be tried again under it.
        if (answer.saved || answer.refused) key.current = newIdempotencyKey();
        if (answer.saved) setName("");
      }}
    >
      <PlanAlert message={error} />
      <div className="flex gap-2">
        <Input aria-label="Add a habit" placeholder="One small thing to repeat" required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />
        <Button type="submit" className="shrink-0" disabled={saving}>Add habit</Button>
      </div>
    </form>
  );
}
