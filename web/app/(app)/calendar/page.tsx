"use client";

import Link from "next/link";
import type { Route } from "next";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { DayList } from "@/components/planning/day-list";
import { MonthGrid } from "@/components/planning/month-grid";
import { usePayBill } from "@/components/planning/pay-bill";
import { PlanAlert, PlanPage, PlanSkeleton } from "@/components/planning/plan-page";
import { AsyncErrorState, buttonClass } from "@/components/ui";
import { useEntriesChanged } from "@/lib/entries-bus";
import { addMonths, longDate, monthDays, monthName, planningDate, type Calendar, type CalendarTask } from "@/lib/planning";
import { usePlan, usePlanChange, usePlanningDay } from "@/lib/use-planning";

export default function CalendarPage() {
  return <Suspense><Month /></Suspense>;
}

const monthLink = (month: string) => `/calendar?month=${month}` as Route;

function Month() {
  const asked = useSearchParams()?.get("month") ?? "";
  const month = /^20\d\d-(0[1-9]|1[0-2])$/.test(asked) ? asked : planningDate().slice(0, 7);
  const { data: calendar, error, reload } = usePlan<Calendar>(`/v1/calendar?month=${month}`);
  const { change, error: changeError } = usePlanChange();
  const today = usePlanningDay(calendar?.date, reload);
  const { pay, payDialog } = usePayBill();
  // Paying a bill is an entry, and so is confirming that a bond paid.
  useEntriesChanged(reload);
  const [chosen, setChosen] = useState<string | null>(null);
  const [moving, setMoving] = useState<CalendarTask | null>(null);
  const [moved, setMoved] = useState("");

  const days = monthDays(month);
  const thisMonth = today.startsWith(month);
  const day = chosen && days.includes(chosen) ? chosen : thisMonth ? today : `${month}-01`;

  async function move(task: CalendarTask, to: string | null) {
    if (to === task.focusDate) return;
    setMoved("");
    const { saved } = await change(`/v1/tasks/${task.id}`, { method: "PATCH", body: { focusDate: to } });
    if (saved) setMoved(to ? `Moved "${task.title}" to ${longDate(to)}.` : `"${task.title}" is not planned for a day any more.`);
  }

  /** The button that was pressed is about to go, and the keyboard would go with it. */
  function endMove() {
    setMoving(null);
    focusDay();
  }

  function pick(date: string) {
    setChosen(date);
    if (!moving) return;
    setMoving(null);
    void move(moving, date);
  }

  return (
    <PlanPage
      title={monthName(month)}
      action={
        <nav aria-label="Months" className="flex gap-2" onClick={() => setChosen(null)}>
          {thisMonth && day === today ? null : <Link href={"/calendar" as Route} scroll={false} className={buttonClass({ variant: "ghost" })}>Today</Link>}
          <Link href={monthLink(addMonths(month, -1))} scroll={false} aria-label="Previous month" className={buttonClass({ variant: "ghost" })}><span aria-hidden="true">←</span></Link>
          <Link href={monthLink(addMonths(month, 1))} scroll={false} aria-label="Next month" className={buttonClass({ variant: "ghost" })}><span aria-hidden="true">→</span></Link>
        </nav>
      }
    >
      <PlanAlert message={changeError} />
      <p role="status" className="sr-only">{moved}</p>
      {moving ? (
        <div role="group" aria-label={`Move "${moving.title}"`} className="planNotice">
          <p className="break-words text-sm font-semibold text-on-surface">Choose a day for &ldquo;{moving.title}&rdquo;.</p>
          <div className="flex gap-5">
            {moving.focusDate ? <button type="button" className="planLink" onClick={() => { endMove(); void move(moving, null); }}>No day</button> : null}
            <button type="button" className="planLink" onClick={endMove}>Cancel</button>
          </div>
        </div>
      ) : null}
      <div className="monthColumns">
        <MonthGrid days={days} month={month} calendar={calendar} today={today} day={day} moving={moving !== null} onPick={pick} onDrop={(task, to) => void move(task, to)} />
        {calendar ? <DayList day={day} calendar={calendar} today={today} change={change} onPay={pay} onMove={(task) => { setMoving(task); focusDay(); }} />
          : error ? <AsyncErrorState title="We couldn't load this month" description="Nothing has been lost. Check your connection and try again." onRetry={() => void reload()} />
            : <PlanSkeleton rows={3} />}
      </div>
      {payDialog}
    </PlanPage>
  );
}

function focusDay() {
  document.querySelector<HTMLElement>('.monthDay[aria-pressed="true"]')?.focus();
}
