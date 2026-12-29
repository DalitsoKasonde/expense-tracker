"use client";

import { useEffect, useState } from "react";
import { AddIcon, VisionIcon } from "@/components/nav-icons";
import { GoalBoard, GoalRow } from "@/components/planning/goal-board";
import { GoalDialog } from "@/components/planning/goal-dialog";
import { PlanAlert, PlanPage, PlanSection, PlanSkeleton } from "@/components/planning/plan-page";
import { AsyncErrorState, Button } from "@/components/ui";
import { useEntriesChanged } from "@/lib/entries-bus";
import type { Goal } from "@/lib/planning";
import { forgetOtherPhotos } from "@/lib/use-photo";
import { usePlan, usePlanChange } from "@/lib/use-planning";

export default function GoalsPage() {
  const { data, error, loading, reload } = usePlan<{ goals: Goal[] }>("/v1/goals");
  // Money put towards a goal shows on it.
  useEntriesChanged(reload);
  const { change, error: changeError } = usePlanChange();
  const [adding, setAdding] = useState(false);
  useEffect(() => { if (data) void forgetOtherPhotos(data.goals.map((goal) => goal.photoId)); }, [data]);
  const ahead = data?.goals.filter((goal) => !goal.reachedAt) ?? [];
  const reached = data?.goals.filter((goal) => goal.reachedAt) ?? [];

  return (
    <PlanPage title="Goals" subtitle="The life I'm building." action={<Button variant="ghost" onClick={() => setAdding(true)}><AddIcon className="size-4" aria-hidden="true" />New goal</Button>}>
      <PlanAlert message={changeError} />
      {loading ? <PlanSkeleton /> : null}
      {error ? <AsyncErrorState title="We couldn't load your goals" description="They are safe. Check your connection and try again." onRetry={() => void reload()} /> : null}
      {data && !ahead.length ? (
        <div className="planEmpty">
          <VisionIcon aria-hidden="true" />
          <h2 className="planHeading">{reached.length ? "What comes next?" : "What are you working towards?"}</h2>
          <p>Start with the one you think about most. Give it a photo, and add the steps as you find them.</p>
          <Button onClick={() => setAdding(true)}>Add a goal</Button>
        </div>
      ) : null}
      {ahead.length ? <GoalBoard goals={ahead} change={change} /> : null}
      {reached.length ? <PlanSection title="Reached"><GoalRow goals={reached} /></PlanSection> : null}
      <GoalDialog open={adding} onClose={() => setAdding(false)} />
    </PlanPage>
  );
}
