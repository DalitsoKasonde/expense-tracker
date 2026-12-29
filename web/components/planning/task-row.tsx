"use client";

import Link from "next/link";
import type { Route } from "next";
import { useEffect, useState, type ReactNode } from "react";
import { CheckIcon, TodayIcon } from "@/components/nav-icons";
import { capitalised, dueText, isLate, type Task } from "@/lib/planning";
import type { usePlanChange } from "@/lib/use-planning";

export type Change = ReturnType<typeof usePlanChange>["change"];

/** The circle that finishes a task. It fills at once and empties again if that was not saved. */
export function TaskCheck({ task, change }: { task: Pick<Task, "id" | "title" | "status" | "updatedAt">; change: Change }) {
  const [asked, setAsked] = useState<boolean | null>(null);
  useEffect(() => setAsked(null), [task.updatedAt, task.status]);
  const done = asked ?? task.status === "done";

  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={done}
      aria-label={task.title}
      className="taskCheck"
      disabled={asked !== null}
      onClick={async () => {
        setAsked(!done);
        const { saved } = await change(`/v1/tasks/${task.id}`, { method: "PATCH", body: { status: done ? "todo" : "done" } });
        if (!saved) setAsked(null);
      }}
    >
      {done ? <CheckIcon aria-hidden="true" /> : null}
    </button>
  );
}

/** Puts a task on today's list, or takes it off. */
export function TodayToggle({ task, today, change }: { task: Task; today: string; change: Change }) {
  const chosen = task.focusDate === today;
  return (
    <button
      type="button"
      className="todayToggle"
      aria-pressed={chosen}
      aria-label={`Work on "${task.title}" today`}
      title={chosen ? "On today's list. Take it off" : "Work on it today"}
      onClick={() => void change(`/v1/tasks/${task.id}`, { method: "PATCH", body: { focusDate: chosen ? null : today } })}
    >
      <TodayIcon aria-hidden="true" />
    </button>
  );
}

export function DueText({ task, today, place }: { task: Task; today: string; place?: string }) {
  const due = dueText(task, today);
  const from = [place, task.parentTitle ? `part of ${task.parentTitle}` : ""].filter(Boolean).join(", ");
  if (!due && !from) return null;
  return (
    <span className="block text-xs text-on-surface-soft">
      {isLate(task, today)
        ? <><span className="font-semibold text-negative">{due}</span>{from ? `, ${from}` : ""}</>
        : capitalised([from, due].filter(Boolean).join(", "))}
    </span>
  );
}

export function TaskRow({ task, today, change, showProject = true, children }: { task: Task; today: string; change: Change; showProject?: boolean; children?: ReactNode }) {
  return (
    <li className="taskRow">
      <TaskCheck task={task} change={change} />
      <Link href={`/tasks/${task.id}` as Route} className="taskRowTitle min-w-0 flex-1">
        <span className={task.status === "done" ? "is-done" : undefined}>{task.title}</span>
        <DueText task={task} today={today} place={showProject ? task.projectName ?? "" : ""} />
      </Link>
      {children}
    </li>
  );
}
