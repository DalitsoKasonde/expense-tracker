"use client";

import { useEffect, useRef, useState } from "react";
import { STATUSES, STATUS_LABELS, type Task, type TaskStatus } from "@/lib/planning";

/** Moves a task without dragging it, which a keyboard and a small screen both need. */
export function MoveMenu({ task, up, down, onMove }: {
  task: Task;
  /** The task to go before, or null at that end of the column. */
  up: string | null;
  down: string | null;
  onMove: (status: TaskStatus, beforeId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    const onPointer = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  function choose(status: TaskStatus, beforeId: string) {
    setOpen(false);
    trigger.current?.focus();
    onMove(status, beforeId);
  }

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
      <button ref={trigger} type="button" className="planLink" aria-haspopup="menu" aria-expanded={open} aria-label={`Move "${task.title}"`} onClick={() => setOpen((now) => !now)}>
        Move
      </button>
      {open ? (
        <div role="menu" aria-label={`Move "${task.title}"`} className="planMenu">
          {STATUSES.map((status) => (
            <button key={status} type="button" role="menuitem" disabled={status === task.status} onClick={() => choose(status, "")}>
              {STATUS_LABELS[status]}
              {status === task.status ? <span>Now</span> : null}
            </button>
          ))}
          {/* What is done is listed by when it was finished, so it has no order to change. */}
          {task.status === "done" ? null : (
            <>
              <button type="button" role="menuitem" disabled={up === null} onClick={() => choose(task.status, up ?? "")}>Move up</button>
              <button type="button" role="menuitem" disabled={down === null} onClick={() => choose(task.status, down ?? "")}>Move down</button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
