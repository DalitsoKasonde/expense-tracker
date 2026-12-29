"use client";

import { useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { PlanAlert, PlanPage, PlanSkeleton, Progress } from "@/components/planning/plan-page";
import { WeekAhead } from "@/components/planning/week-ahead";
import { TodayScore, WeekBars } from "@/components/planning/week-progress";
import { WeekWords } from "@/components/planning/week-review";
import { AsyncErrorState, Money } from "@/components/ui";
import { useEntriesChanged } from "@/lib/entries-bus";
import { mondayOf, weekScore, type Week } from "@/lib/planning";
import { usePlan, usePlanChange, usePlanningDay } from "@/lib/use-planning";

export default function WeekPage() {
  const { data: week, error, loading, reload } = usePlan<Week>("/v1/week");
  const { change, error: changeError } = usePlanChange();
  const today = usePlanningDay(week?.date, reload);
  // Something bought while this is open is part of the week too.
  useEntriesChanged(reload);
  const score = week ? weekScore(week.days) : null;

  return (
    <PlanPage
      title={score && score.percent !== null ? `${score.percent}% of what you planned` : "Your week"}
      subtitle={score && score.percent !== null ? `Tasks and habits over seven days${score.change ? `, ${score.change}` : ""}.` : "Give a task a day, or take up a habit, and this page keeps count."}
    >
      <PlanAlert message={changeError} />
      {loading ? <PlanSkeleton /> : null}
      {error ? <AsyncErrorState title="We couldn't load your week" description="Nothing has been lost. Check your connection and try again." onRetry={() => void reload()} /> : null}
      {week && score ? (
        <>
          <div className="weekColumns">
            <section className="card grid content-start gap-3" aria-label="The last seven days">
              <WeekBars days={week.days} today={today} />
              <TodayScore days={week.days} today={today} />
            </section>
            <div className="grid grid-cols-1 content-start gap-5">
              <Count label="Tasks finished" done={score.tasksDone} total={score.tasksPlanned} />
              <Count label="Habits kept" done={score.habitsKept} total={score.habitsDue} />
              <p className="weekCount"><span>Spent, from Money</span><Money amountMinor={week.spent} currency={week.currency} /></p>
              <Suspense><Words today={today} /></Suspense>
            </div>
          </div>
          <WeekAhead week={week} today={today} change={change} />
        </>
      ) : null}
    </PlanPage>
  );
}

function Count({ label, done, total }: { label: string; done: number; total: number }) {
  return (
    <div className="grid gap-2">
      <p className="weekCount"><span>{label}</span><span className="tabular-nums">{total ? `${done} of ${total}` : "None planned"}</span></p>
      <Progress label={label} done={done} total={total} />
    </div>
  );
}

function Words({ today }: { today: string }) {
  const asked = useSearchParams()?.get("of") ?? "";
  const monday = /^\d{4}-\d\d-\d\d$/.test(asked) && !Number.isNaN(Date.parse(asked)) && asked <= today ? mondayOf(asked) : mondayOf(today);
  // Each week is a page of its own, so its words never mix with another's.
  return <WeekWords key={monday} monday={monday} today={today} />;
}
