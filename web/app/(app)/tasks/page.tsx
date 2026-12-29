"use client";

import { useState } from "react";
import { AddIcon, TasksIcon } from "@/components/nav-icons";
import { PlanAlert, PlanPage, PlanSection, PlanSkeleton } from "@/components/planning/plan-page";
import { AREA_FILTERS, Chips, type AreaFilter } from "@/components/planning/segmented";
import { TaskRow, TodayToggle } from "@/components/planning/task-row";
import { QuickAddButton } from "@/components/quick-add/quick-add";
import { AsyncErrorState, Button, buttonClass } from "@/components/ui";
import { groupByDate, planningDate, taskArea, type Task } from "@/lib/planning";
import { usePlan, usePlanChange } from "@/lib/use-planning";

type TaskList = { tasks: Task[]; hasMore: boolean };
const DONE_STEP = 20;
const MOST = 500;

export default function TasksPage() {
  const [area, setArea] = useState<AreaFilter>("all");
  const [doneLimit, setDoneLimit] = useState(DONE_STEP);
  const open = usePlan<TaskList>(`/v1/tasks?status=open&limit=${MOST}`);
  const done = usePlan<TaskList>(`/v1/tasks?status=done&limit=${doneLimit}`, { keepPrevious: true });
  const { change, error: changeError } = usePlanChange();

  const today = planningDate();
  const inArea = (task: Task) => area === "all" || taskArea(task) === area;
  const finished = (done.data?.tasks ?? []).filter(inArea);
  const groups = groupByDate((open.data?.tasks ?? []).filter(inArea), today);
  const none = open.data && done.data && !open.data.tasks.length && !done.data.tasks.length;
  const newTask = (label: React.ReactNode, className: string) => <QuickAddButton className={className} initialTab="task" forToday={false}>{label}</QuickAddButton>;

  return (
    <PlanPage title="Tasks" subtitle="Everything you need to do, by date." action={newTask(<><AddIcon className="size-4" aria-hidden="true" />New task</>, buttonClass({ variant: "ghost" }))}>
      {open.loading ? <PlanSkeleton /> : null}
      {open.error ? <AsyncErrorState title="We couldn't load your tasks" description="They are safe. Check your connection and try again." onRetry={() => { void open.reload(); void done.reload(); }} /> : null}
      <PlanAlert message={changeError} />
      {none ? (
        <div className="planEmpty">
          <TasksIcon aria-hidden="true" />
          <h2 className="planHeading">Nothing to do</h2>
          <p>Add a task when something comes up. It needs only a few words.</p>
          {newTask("Add a task", buttonClass())}
        </div>
      ) : null}
      {open.data && !none ? (
        <>
          <Chips label="Show tasks" options={[...AREA_FILTERS]} value={area} onChange={setArea} />
          <div className="grid max-w-4xl gap-6">
            {groups.map(({ name, tasks }) => <TaskGroup key={name} name={name} count={tasks.length} tasks={tasks} today={today} change={change} />)}
            {groups.length ? null : <p className="text-sm text-on-surface-soft">Nothing left to do{area === "all" ? "" : ` in ${area}`}.</p>}
            {open.data.hasMore ? <p className="text-sm text-on-surface-soft">Only the first {MOST} open tasks are shown.</p> : null}
            {/* Counted only when all of them are here: a part would pass for the total. */}
            {finished.length ? <TaskGroup name="Done" count={done.data?.hasMore ? undefined : finished.length} tasks={finished} today={today} change={change} /> : null}
            {done.data?.hasMore && doneLimit < MOST ? <Button variant="ghost" className="justify-self-start" onClick={() => setDoneLimit((limit) => Math.min(MOST, limit * 3))}>Show more finished tasks</Button> : null}
          </div>
        </>
      ) : null}
    </PlanPage>
  );
}

function TaskGroup({ name, count, tasks, today, change }: { name: string; count?: number; tasks: Task[]; today: string; change: ReturnType<typeof usePlanChange>["change"] }) {
  return (
    <PlanSection title={name} count={count}>
      <ul className="card planCardList">
        {tasks.map((task) => (
          <TaskRow key={task.id} task={task} today={today} change={change}>
            <TodayToggle task={task} today={today} change={change} />
          </TaskRow>
        ))}
      </ul>
    </PlanSection>
  );
}
