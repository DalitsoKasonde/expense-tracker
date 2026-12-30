"use client";

import { useState, type DragEvent } from "react";
import { cn } from "@/lib/cn";
import { isLate, longDate, type Calendar, type CalendarTask } from "@/lib/planning";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
/** As many as fit in a day, counting the line that says how many more there are. */
const ROOM = 3;

type Item = { id: string; name: string; look: string; task?: CalendarTask };

function itemsOn(day: string, { tasks, projects, money, bills = [] }: Calendar, today: string): Item[] {
  return [
    ...bills.filter((one) => one.day === day).map((one) => ({ id: `${one.billId} ${day}`, name: one.name, look: one.paid ? "is-finished" : day < today ? "is-late" : "is-money" })),
    ...money.filter((one) => one.day === day).map((one) => ({ id: one.id, name: one.name, look: "is-money" })),
    ...projects.filter((one) => one.day === day).map((one) => ({ id: one.id, name: `${one.name} due`, look: day < today ? "is-late" : "" })),
    ...tasks.filter((one) => one.day === day).map((task) => ({ id: task.id, name: task.title, look: task.status === "done" ? "is-finished" : isLate(task, today) ? "is-late" : "", task })),
  ];
}

/** A month of days to choose from, each with what is on it. */
export function MonthGrid({ days, month, calendar, today, day: chosen, moving, onPick, onDrop }: {
  days: string[];
  month: string;
  calendar: Calendar | null;
  today: string;
  day: string;
  /** A day is being chosen for a task, which cannot be one that has passed. */
  moving: boolean;
  onPick: (day: string) => void;
  onDrop: (task: CalendarTask, day: string) => void;
}) {
  const [over, setOver] = useState<string | null>(null);

  const drop = (day: string) => day < today ? {} : {
    onDragOver: (event: DragEvent) => { event.preventDefault(); setOver(day); },
    onDragLeave: (event: DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null); },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      setOver(null);
      const task = calendar?.tasks.find(({ id }) => id === event.dataTransfer.getData("text/plain"));
      // Dropped where it was picked up, it was not moved.
      if (task && task.day !== day) onDrop(task, day);
    },
  };

  return (
    <section aria-label="Days" aria-busy={!calendar}>
      <div className="monthNames" aria-hidden="true">{WEEKDAYS.map((name) => <span key={name}>{name}</span>)}</div>
      <ol className="monthDays">
        {days.map((day) => {
          const items = calendar ? itemsOn(day, calendar, today) : [];
          const shown = items.length > ROOM ? items.slice(0, ROOM - 1) : items;
          const passed = moving && day < today;
          return (
            // The whole square can be pressed. The button inside it is what the
            // keyboard and a screen reader use, and its press arrives here too.
            <li key={day} className={cn(!day.startsWith(month) && "is-outside", day === today && "is-today", over === day && "is-over")} onClick={() => { if (!passed) onPick(day); }} {...drop(day)}>
              <button type="button" className="monthDay tabular-nums" aria-pressed={day === chosen} aria-current={day === today ? "date" : undefined} aria-disabled={passed || undefined}
                aria-label={[longDate(day), items.length ? `${items.length} ${items.length === 1 ? "thing" : "things"}` : ""].filter(Boolean).join(", ")}>
                {Number(day.slice(8))}
              </button>
              {items.length ? (
                // Read out from the list of the chosen day instead.
                <div className="monthItems" aria-hidden="true">
                  {shown.map(({ id, name, look, task }) => (
                    <span key={id} title={name} className={cn("monthItem", look)} {...(task && task.status !== "done" ? dragged(task) : {})}>{name}</span>
                  ))}
                  {items.length > shown.length ? <span className="monthMore">{items.length - shown.length} more</span> : null}
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

const dragged = (task: CalendarTask) => ({
  draggable: true,
  onDragStart: (event: DragEvent) => { event.dataTransfer.setData("text/plain", task.id); event.dataTransfer.effectAllowed = "move"; },
});
