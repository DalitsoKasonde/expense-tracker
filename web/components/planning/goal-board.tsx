"use client";

import Link from "next/link";
import type { Route } from "next";
import { useState } from "react";
import { GoalPhoto } from "@/components/planning/photo";
import { Progress } from "@/components/planning/plan-page";
import { CheckCircle, type Change } from "@/components/planning/task-row";
import { stepsText, type Goal } from "@/lib/planning";

/**
 * The vision board. On a wide screen one goal is open and the others stand
 * beside it as strips; on a phone each is a card of its own.
 */
export function GoalBoard({ goals, change }: { goals: Goal[]; change: Change }) {
  const [chosen, setChosen] = useState("");
  const open = goals.some((goal) => goal.id === chosen) ? chosen : goals[0]?.id;

  return (
    <ul className="goalBoard">
      {goals.map((goal) => (
        <li key={goal.id} id={`goal-${goal.id}`} className={`goalTile${goal.id === open ? " is-open" : ""}`}>
          <GoalPhoto id={goal.photoId} />
          <button
            type="button"
            className="goalStrip"
            aria-label={`Show ${goal.name}`}
            onClick={() => {
              setChosen(goal.id);
              // The strip gives way to the card, so the keyboard goes there.
              requestAnimationFrame(() => document.querySelector<HTMLElement>(`#goal-${goal.id} .goalCard h2 a`)?.focus());
            }}
          >
            <span>{goal.name}</span>
          </button>
          <div className="goalCard">
            <h2 className="planHeading"><Link href={`/vision/${goal.id}` as Route}>{goal.name}</Link></h2>
            {goal.reason ? <p className="goalReason">{goal.reason}</p> : null}
            <div className="grid gap-1">
              <Progress label={goal.name} done={goal.doneStepCount} total={goal.stepCount} />
              <p className="text-xs text-on-surface-soft">{stepsText(goal)}</p>
            </div>
            {goal.nextStepId && goal.nextStep ? (
              <div className="goalNext">
                <CheckCircle key={goal.nextStepId} label={goal.nextStep} done={false} onChange={async (done) => (await change(`/v1/goal-steps/${goal.nextStepId}`, { method: "PATCH", body: { done } })).saved} />
                <span className="min-w-0 break-words">Next: {goal.nextStep}</span>
              </div>
            ) : null}
            <Link href={`/vision/${goal.id}` as Route} className="planLink justify-self-start" aria-label={`Open ${goal.name}`}>Open goal</Link>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Goals as a row of small photos, for Today and for those already reached. */
export function GoalRow({ goals }: { goals: Goal[] }) {
  return (
    <ul className="goalRow">
      {goals.map((goal) => (
        <li key={goal.id}>
          <Link href={`/vision/${goal.id}` as Route}>
            <GoalPhoto id={goal.photoId} />
            {goal.reachedAt ? null : <Progress label={goal.name} done={goal.doneStepCount} total={goal.stepCount} />}
            <span className="goalRowName">{goal.name}</span>
            <span className="text-xs text-on-surface-soft">{goal.reachedAt ? "Reached" : stepsText(goal)}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
