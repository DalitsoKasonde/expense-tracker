"use client";

import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { GrowingTextarea } from "@/components/planning/growing-textarea";
import { NoteConflict } from "@/components/planning/note-conflict";
import { GoalSavings } from "@/components/planning/goal-savings";
import { Saved } from "@/components/planning/goal-board";
import { GoalPhoto, PhotoButtons } from "@/components/planning/photo";
import { PlanAlert, PlanPage, PlanSkeleton, Progress } from "@/components/planning/plan-page";
import { SaveState } from "@/components/planning/save-state";
import { SwitchRow } from "@/components/planning/switch-row";
import { CheckCircle, type Change } from "@/components/planning/task-row";
import { AsyncErrorState, Button, buttonClass, ConfirmationDialog, EmptyState, Field, Input, PageShell } from "@/components/ui";
import { isApiNotFound } from "@/lib/api-error";
import { useEntriesChanged } from "@/lib/entries-bus";
import { newIdempotencyKey } from "@/lib/idempotency";
import { goalMoney, percentOf, planningDate, shortDate, stepsText, type GoalDetail } from "@/lib/planning";
import { usePlan, usePlanChange } from "@/lib/use-planning";
import { useSavedWords } from "@/lib/use-saved-words";

export function GoalEditor({ id }: { id: string }) {
  const router = useRouter();
  const { data: goal, error, reload, replace } = usePlan<GoalDetail>(`/v1/goals/${id}`);
  useEntriesChanged(reload);
  const { change, error: changeError } = usePlanChange();
  const removal = usePlanChange();
  const [deleting, setDeleting] = useState(false);
  const words = useSavedWords<GoalDetail>({
    draftId: `goal:${id}`, path: `/v1/goals/${id}`, record: goal, wordsOf: ({ name, reason }) => ({ name, reason }), adopt: replace,
  });

  if (error) {
    return (
      <PlanPage title="Goal">
        {isApiNotFound(error)
          ? <EmptyState title="This goal no longer exists" description="It may have been deleted on another device." action={<Link href={"/vision" as Route} className={buttonClass({ variant: "ghost" })}>See your goals</Link>} />
          : <AsyncErrorState title="We couldn't load this goal" description="It is safe. Check your connection and try again." onRetry={() => void reload()} />}
      </PlanPage>
    );
  }
  if (!goal) return <PlanPage title="Goal"><PlanSkeleton /></PlanPage>;

  return (
    <PageShell className="planPage">
      <div className="taskColumns">
        <div className="grid grid-cols-1 content-start gap-5">
          {words.conflict ? (
            <NoteConflict
              what="goal"
              mine={{ title: words.words.name, body: words.words.reason }}
              theirs={{ title: words.conflict.name, body: words.conflict.reason, updatedAt: words.conflict.updatedAt }}
              onUseMine={words.keepMine}
              onUseTheirs={words.keepTheirs}
            />
          ) : null}
          <div className="grid gap-1">
            <div className="goalBanner"><GoalPhoto id={goal.photoId} /></div>
            <PhotoButtons path={`/v1/goals/${id}/photo`} photoId={goal.photoId} />
          </div>
          <div className="grid gap-1">
            <h1 className="sr-only">{goal.name}</h1>
            <GrowingTextarea
              aria-label="Goal"
              className="titleField"
              maxLength={200}
              value={words.words.name}
              // One line of meaning, however many it wraps to.
              onChange={(event) => words.edit({ name: event.target.value.replace(/\n+/g, " ") })}
              onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
              onBlur={() => void words.flush()}
            />
            {words.conflict ? <p className="text-xs text-on-surface-soft">Not saved yet</p> : <SaveState state={words.state} error={words.error} saved="Saved" onRetry={() => void words.flush()} />}
          </div>
          <PlanAlert message={changeError} />
          <Field label="Why it matters" className="taskDetails">
            {(props) => (
              <GrowingTextarea {...props} maxLength={2000} value={words.words.reason}
                onChange={(event) => words.edit({ reason: event.target.value })} onBlur={() => void words.flush()} />
            )}
          </Field>
          <GoalSavings goal={goal} change={change} />
          <Steps goal={goal} change={change} />
        </div>

        <div className="grid content-start gap-5">
          <div className="card grid gap-3">
            <h2 className="planHeading">Progress</h2>
            {goalMoney(goal).map((money) => (
              <div key={money.currency} className="grid gap-2">
                {money.targetMinor ? (
                  <>
                    <p className="text-2xl font-semibold tabular-nums text-on-surface">{percentOf(money.savedMinor, money.targetMinor)}%</p>
                    <Progress label={`Saved in ${money.currency}`} done={money.savedMinor} total={money.targetMinor} />
                  </>
                ) : null}
                <p className="text-xs text-on-surface-soft"><Saved {...money} /></p>
              </div>
            ))}
            {goal.stepCount || !goal.savings?.length ? (
              <div className="grid gap-2">
                {goal.stepCount ? <p className="text-2xl font-semibold tabular-nums text-on-surface">{percentOf(goal.doneStepCount, goal.stepCount)}%</p> : null}
                <Progress label="Steps done" done={goal.doneStepCount} total={goal.stepCount} />
                <p className="text-xs text-on-surface-soft">{stepsText(goal)}</p>
              </div>
            ) : null}
            <SwitchRow
              label="I've reached this"
              hint={goal.reachedAt ? shortDate(planningDate(new Date(goal.reachedAt)), planningDate()) : undefined}
              checked={goal.reachedAt !== null}
              onChange={(reached) => void change(`/v1/goals/${id}`, { method: "PATCH", body: { reached } })}
            />
          </div>
          <button type="button" className="planLink is-danger justify-self-start" onClick={() => setDeleting(true)}>Delete goal</button>
        </div>
      </div>

      <ConfirmationDialog
        open={deleting}
        title="Delete this goal?"
        description={`Its steps and its photo go with it. This cannot be undone.${goal.savings?.length ? " The money saved for it stays where it is, under Savings goals in Money." : ""}`}
        confirmLabel="Delete goal"
        destructive
        pending={removal.saving}
        error={removal.error}
        onClose={() => setDeleting(false)}
        onConfirm={async () => {
          const { saved } = await removal.change(`/v1/goals/${id}`, { method: "DELETE", quiet: true });
          if (!saved) return;
          // Nothing half typed may be sent to a goal that is gone.
          words.discard();
          router.replace("/vision" as Route);
        }}
      />
    </PageShell>
  );
}

function Steps({ goal, change }: { goal: GoalDetail; change: Change }) {
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);
  const key = useRef(newIdempotencyKey());

  return (
    <section aria-label="Steps" className="grid grid-cols-1 gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="planHeading">Steps</h2>
        {goal.stepCount ? <span className="text-xs text-on-surface-soft">{goal.doneStepCount} of {goal.stepCount} done</span> : null}
      </div>
      <div className="card goalSteps">
        <ul className="planLines">
          {goal.steps.map((step) => (
            <li key={step.id} className="taskRow">
              <CheckCircle label={step.title} done={step.done} onChange={async (done) => (await change(`/v1/goal-steps/${step.id}`, { method: "PATCH", body: { done } })).saved} />
              <span className="taskRowTitle min-w-0 flex-1"><span className={step.done ? "is-done" : undefined}>{step.title}</span></span>
              <button type="button" className="planLink is-quiet" aria-label={`Remove "${step.title}"`} onClick={() => void change(`/v1/goal-steps/${step.id}`, { method: "DELETE" })}>Remove</button>
            </li>
          ))}
        </ul>
        <form
          className="flex gap-2 py-3"
          onSubmit={async (event) => {
            event.preventDefault();
            if (adding) return;
            setAdding(true);
            const answer = await change("/v1/goal-steps", { method: "POST", key: key.current, body: { title, goalId: goal.id } });
            setAdding(false);
            // Refused, the key may belong to one whose answer was lost.
            if (answer.saved || answer.refused) key.current = newIdempotencyKey();
            if (!answer.saved) return;
            setTitle("");
          }}
        >
          <Input aria-label="Add a step" placeholder="Add a step" required maxLength={300} value={title} onChange={(event) => setTitle(event.target.value)} />
          <Button type="submit" variant="ghost" disabled={adding}>Add</Button>
        </form>
      </div>
    </section>
  );
}
