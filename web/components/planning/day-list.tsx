"use client";

import Link from "next/link";
import type { Route } from "next";
import { PlanSection } from "@/components/planning/plan-page";
import { TaskRow, type Change } from "@/components/planning/task-row";
import { Money } from "@/components/ui";
import { longDate, type Calendar, type CalendarMoney, type CalendarTask } from "@/lib/planning";

/** Everything on one day of the calendar. */
export function DayList({ day, calendar, today, change, onMove }: { day: string; calendar: Calendar; today: string; change: Change; onMove: (task: CalendarTask) => void }) {
  const on = <T extends { day: string }>(items: T[]) => items.filter((one) => one.day === day);
  const [tasks, projects, money] = [on(calendar.tasks), on(calendar.projects), on(calendar.money)];

  return (
    <PlanSection title={day === today ? `Today, ${longDate(day)}` : longDate(day)}>
      {tasks.length + projects.length + money.length ? (
        <ul className="card planCardList">
          {money.map((one) => (
            <li key={one.id} className="taskRow">
              <Link href={`/investments/${one.assetId}` as Route} className="taskRowTitle min-w-0 flex-1">
                <span>{one.name}</span>
                <span className="block text-xs text-on-surface-soft">{moneyText(one, today)}</span>
              </Link>
              <Money amountMinor={one.amountMinor} currency={one.currency} tone={one.received ? "positive" : "neutral"} className="text-sm font-semibold" />
            </li>
          ))}
          {projects.map((one) => (
            <li key={one.id} className="taskRow">
              <Link href={`/projects/${one.id}` as Route} className="taskRowTitle min-w-0 flex-1">
                <span>{one.name}</span>
                <span className="block text-xs text-on-surface-soft">{day < today ? "Project was due" : "Project due"}</span>
              </Link>
            </li>
          ))}
          {tasks.map((task) => (
            <TaskRow key={task.id} task={task} today={today} change={change}>
              {task.status === "done" ? null : <button type="button" className="planLink" aria-label={`Move "${task.title}"`} onClick={() => onMove(task)}>Move</button>}
            </TaskRow>
          ))}
        </ul>
      ) : <p className="text-sm text-on-surface-soft">Nothing on this day.</p>}
      {calendar.hasMoreTasks ? <p className="text-sm text-on-surface-soft">There is more this month than fits here. <Link href={"/tasks" as Route} className="planLink">See all tasks</Link></p> : null}
    </PlanSection>
  );
}

/** Expected money is never called received: only the person knows that it came. */
function moneyText({ kind, day, received }: CalendarMoney, today: string) {
  const what = kind === "coupon" ? "Coupon" : "Bond repayment";
  if (received) return `${what} received`;
  return day < today ? `${what} was expected. Not confirmed yet` : `${what} expected`;
}
