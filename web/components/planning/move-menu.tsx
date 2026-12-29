"use client";

import { useEffect, useRef, useState } from "react";
import { dayAndMonth, dayName, STATUSES, STATUS_LABELS, type Task, type TaskStatus } from "@/lib/planning";

type Place = { name: string; note?: string; disabled?: boolean; /** Told whether it was chosen without a pointer. */ go: (byKeyboard: boolean) => void };

/** Moves a task without dragging it, which a keyboard and a small screen both need. */
function Menu({ title, places }: { title: string; places: Place[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const label = `Move "${title}"`;

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus({ preventScroll: true });
    const menu = root.current?.querySelector<HTMLElement>('[role="menu"]');
    if (menu) {
      // Opens upwards when the page ends before all of it could be scrolled into view.
      const hidden = menu.getBoundingClientRect().bottom + (parseFloat(getComputedStyle(menu).scrollMarginBottom) || 0) - window.innerHeight;
      const page = document.documentElement;
      if (hidden > page.scrollHeight - window.innerHeight - window.scrollY) menu.dataset.up = "";
      menu.scrollIntoView?.({ block: "nearest" });
    }
    const onPointer = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  return (
    <div
      ref={root}
      className="relative shrink-0"
      onKeyDown={(event) => {
        if (!open) return;
        if (event.key === "Escape" || event.key === "Tab") {
          setOpen(false);
          trigger.current?.focus();
          return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const items = [...root.current!.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')];
        const at = items.indexOf(document.activeElement as HTMLElement);
        items[(at + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
      }}
    >
      <button ref={trigger} type="button" className="planLink" aria-haspopup="menu" aria-expanded={open} aria-label={label} onClick={() => setOpen((now) => !now)}>
        Move
      </button>
      {open ? (
        <div role="menu" aria-label={label} className="planMenu">
          {places.map(({ name, note, disabled, go }) => (
            <button key={name} type="button" role="menuitem" disabled={disabled} onClick={(event) => { setOpen(false); trigger.current?.focus(); go(event.detail === 0); }}>
              {name}
              {note ? <span>{note}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** To another column of a board, or along the one it is in. */
export function MoveMenu({ task, up, down, onMove }: {
  task: Task;
  /** The task to go before, or null at that end of the column. */
  up: string | null;
  down: string | null;
  onMove: (status: TaskStatus, beforeId: string) => void;
}) {
  const places: Place[] = STATUSES.map((status) => ({
    name: STATUS_LABELS[status], note: status === task.status ? "Now" : undefined, disabled: status === task.status, go: () => onMove(status, ""),
  }));
  // What is done is listed by when it was finished, so it has no order to change.
  if (task.status !== "done") {
    places.push(
      { name: "Move up", disabled: up === null, go: () => onMove(task.status, up ?? "") },
      { name: "Move down", disabled: down === null, go: () => onMove(task.status, down ?? "") },
    );
  }
  return <Menu title={task.title} places={places} />;
}

/** To another day of the week ahead, or off every day. */
export function DayMenu({ task, days, today, onMove }: { task: Task; days: string[]; today: string; onMove: (day: string | null, byKeyboard: boolean) => void }) {
  const places: Place[] = days.map((day) => ({
    name: dayName(day, today, "long"), note: day === task.focusDate ? "Now" : dayAndMonth(day), disabled: day === task.focusDate, go: (byKeyboard) => onMove(day, byKeyboard),
  }));
  if (task.focusDate) places.push({ name: "No day", go: (byKeyboard) => onMove(null, byKeyboard) });
  return <Menu title={task.title} places={places} />;
}
