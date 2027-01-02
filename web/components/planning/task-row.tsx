"use client";

import Link from "next/link";
import type { Route } from "next";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CheckIcon, TodayIcon } from "@/components/nav-icons";
import { cn } from "@/lib/cn";
import { capitalised, dueText, isLate, type Task } from "@/lib/planning";
import { REPEAT_LABELS } from "@/lib/repeats";
import type { usePlanChange } from "@/lib/use-planning";

export type Change = ReturnType<typeof usePlanChange>["change"];

/**
 * The circle that finishes something. It fills at once and empties again if
 * that was not saved. `stamp` changes when the server's answer has arrived.
 */
export function CheckCircle({ label, done: isDone, stamp, className, onChange }: { label: string; done: boolean; stamp?: unknown; className?: string; onChange: (done: boolean) => Promise<boolean> }) {
  const [asked, setAsked] = useState<boolean | null>(null);
  const [sending, setSending] = useState(false);
  const sent = useRef(false);
  // An answer that was on its way before this was tapped says nothing about it.
  useEffect(() => { if (!sent.current) setAsked(null); }, [stamp, isDone]);
  const done = asked ?? isDone;

  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={done}
      aria-label={label}
      className={cn("taskCheck", className)}
      // Not `disabled`, which would take the keyboard away from it.
      aria-disabled={sending}
      onClick={async () => {
        if (sent.current) return;
        sent.current = true;
        setSending(true);
        setAsked(!done);
        const saved = await onChange(!done);
        sent.current = false;
        setSending(false);
        if (!saved) setAsked(null);
      }}
    >
      {done ? <CheckIcon aria-hidden="true" /> : null}
    </button>
  );
}

export function TaskCheck({ task, change }: { task: Pick<Task, "id" | "title" | "status" | "updatedAt">; change: Change }) {
  return (
    <CheckCircle label={task.title} done={task.status === "done"} stamp={task.updatedAt}
      onChange={async (done) => (await change(`/v1/tasks/${task.id}`, { method: "PATCH", body: { status: done ? "done" : "todo" } })).saved} />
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
  // One that is finished has handed this on to the next.
  const again = task.repeats && task.status !== "done" ? ` · ${REPEAT_LABELS[task.repeats].toLowerCase()}` : "";
  const from = [place, task.parentTitle ? `part of ${task.parentTitle}` : ""].filter(Boolean).join(", ");
  if (!due && !from) return null;
  return (
    <span className="block text-xs text-on-surface-soft">
      {isLate(task, today)
        ? <><span className="font-semibold text-negative">{due}</span>{from ? `, ${from}` : ""}{again}</>
        : `${capitalised([from, due].filter(Boolean).join(", "))}${again}`}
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
