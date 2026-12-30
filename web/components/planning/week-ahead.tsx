"use client";

import Link from "next/link";
import type { Route } from "next";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { DayMenu } from "@/components/planning/move-menu";
import type { Change } from "@/components/planning/task-row";
import { dayAndMonth, dayName, dueText, isLate, whenChosen, type Task, type Week } from "@/lib/planning";

/** Today and the six days after it, with what is planned or due on each. */
export function WeekAhead({ week, today, change }: { week: Week; today: string; change: Change }) {
  const [over, setOver] = useState<string | null>(null);
  const [moved, setMoved] = useState("");
  const root = useRef<HTMLElement>(null);
  const follow = useRef<string | null>(null);
  useEffect(() => {
    // The card is a new one in its new place. Without this the keyboard would be
    // back at the top of the page after every move. Not for a pointer: the page
    // would jump to the new day under someone sorting one task after another.
    const id = follow.current;
    follow.current = null;
    if (id && document.activeElement === document.body) root.current?.querySelector<HTMLElement>(`[data-task="${CSS.escape(id)}"] [aria-haspopup="menu"]`)?.focus();
  }, [week]);
  const days = week.ahead.map((day) => day.date);

  async function move(task: Task, day: string | null, byKeyboard = false) {
    if (day === task.focusDate) return;
    setMoved("");
    follow.current = byKeyboard ? task.id : null;
    const { saved } = await change(`/v1/tasks/${task.id}`, { method: "PATCH", body: { focusDate: day } });
    if (!saved) follow.current = null;
    // Its card has gone from under the person's hand, or out of what is read out.
    if (saved) setMoved(day ? `Moved "${task.title}" to ${dayName(day, today, "long")}.` : `"${task.title}" is not planned for a day any more.`);
  }

  const drop = (day: string) => ({
    onDragOver: (event: DragEvent) => { event.preventDefault(); setOver(day); },
    onDragLeave: (event: DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null); },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      setOver(null);
      const id = event.dataTransfer.getData("text/plain");
      // Dropped where it was picked up, it was not moved.
      if (week.ahead.some(({ date, tasks }) => date === day && tasks.some((task) => task.id === id))) return;
      const task = [...week.earlier, ...week.ahead.flatMap(({ tasks }) => tasks)].find((one) => one.id === id);
      if (task) void move(task, day);
    },
  });

  return (
    <section ref={root} aria-label="The next seven days" className="grid grid-cols-1 gap-3">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="planHeading">The next seven days</h2>
        <p className="weekHint">Drag a task to another day, or use Move.</p>
      </div>
      <p role="status" className="sr-only">{moved}</p>
      {week.earlier.length ? (
        <div className="planNotice">
          <h3 className="planHeading">Left from earlier</h3>
          <ul className="grid grid-cols-1 gap-3">
            {week.earlier.map((task) => (
              <li key={task.id} {...dragged(task)} className="flex items-center justify-between gap-4">
                <span className="min-w-0">
                  <TaskLink task={task} />
                  <span className="block text-xs text-on-surface-soft">{whenChosen(task.focusDate, today)}</span>
                </span>
                <DayMenu task={task} days={days} today={today} onMove={(day, byKeyboard) => void move(task, day, byKeyboard)} />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <ol className="weekDays">
        {week.ahead.map(({ date, tasks }) => (
          <li key={date} aria-label={dayName(date, today, "long")} className={[date === today ? "is-today" : "", over === date ? "is-over" : ""].join(" ").trim() || undefined} {...drop(date)}>
            <h3 className="weekDayName">{dayName(date, today, "long")}<span>{dayAndMonth(date)}</span></h3>
            {tasks.length ? (
              <ul className="grid grid-cols-1 gap-2">
                {tasks.map((task) => (
                  <li key={task.id} className="card weekTask" {...dragged(task)}>
                    <span className="min-w-0">
                      <TaskLink task={task} />
                      {isLate(task, today) ? <span className="block text-xs font-semibold text-negative">{dueText(task, today)}</span> : null}
                    </span>
                    <DayMenu task={task} days={days} today={today} onMove={(day, byKeyboard) => void move(task, day, byKeyboard)} />
                  </li>
                ))}
              </ul>
            ) : <p className="text-xs text-on-surface-soft">Open</p>}
          </li>
        ))}
      </ol>
      {week.hasMoreTasks ? <p className="text-sm text-on-surface-soft">There is more waiting than fits here. <Link href={"/tasks" as Route} className="planLink">See all tasks</Link></p> : null}
    </section>
  );
}

const dragged = (task: Task) => ({
  "data-task": task.id,
  draggable: true,
  onDragStart: (event: DragEvent) => { event.dataTransfer.setData("text/plain", task.id); event.dataTransfer.effectAllowed = "move"; },
});

function TaskLink({ task }: { task: Task }) {
  return <Link href={`/tasks/${task.id}` as Route} draggable={false} className="planTitleLink break-words">{task.title}</Link>;
}
