"use client";

import { useEffect, useRef, useState } from "react";
import { CloseIcon } from "@/components/nav-icons";
import { CheckCircle, type Change } from "@/components/planning/task-row";
import { ConfirmationDialog, Field, FormDialog, Input } from "@/components/ui";
import { addDays, dayName, longDate, type Habit, type HabitList } from "@/lib/planning";
import { usePlanChange } from "@/lib/use-planning";

const keep = async (change: Change, habit: Habit, date: string, kept: boolean) =>
  (await change(`/v1/habits/${habit.id}/days`, { method: "POST", body: { date, kept } })).saved;

const inARow = (streak: number) => `${streak} ${streak === 1 ? "day" : "days"}`;

/** Today's habits, each with how the last seven days went. */
export function HabitTicks({ habits, today, change }: { habits: Habit[]; today: string; change: Change }) {
  return (
    <ul className="planLines border-t border-outline">
      {habits.map((habit) => (
        <li key={habit.id} className="taskRow habitTick">
          <CheckCircle label={habit.name} done={habit.days.at(-1) ?? false} stamp={habit} onChange={(kept) => keep(change, habit, today, kept)} />
          <span className="taskRowTitle min-w-0 flex-1"><span>{habit.name}</span></span>
          <span className="habitMarks" aria-hidden="true">
            {habit.days.map((kept, index) => <span key={index} className={kept ? "is-kept" : undefined} />)}
          </span>
          <span className="sr-only">Kept on {habit.days.filter(Boolean).length} of the last seven days</span>
        </li>
      ))}
    </ul>
  );
}

/** The last seven days of every habit. Any of them can be corrected. */
export function HabitTable({ data, today, change }: { data: HabitList; today: string; change: Change }) {
  const [renaming, setRenaming] = useState<Habit | null>(null);
  const [removing, setRemoving] = useState<Habit | null>(null);
  const removal = usePlanChange();
  const days = Array.from({ length: 7 }, (_, index) => addDays(data.date, index - 6));

  return (
    <div className="card habitTable">
      <div className="habitRow habitHead" aria-hidden="true">
        <span />
        <span className="habitDays">{days.map((day) => <span key={day}>{dayName(day, today)}</span>)}</span>
        <span className="habitStreak">In a row</span>
        <span />
      </div>
      <ul className="planLines">
        {data.habits.map((habit) => (
          <li key={habit.id} className="habitRow">
            <button type="button" className="planTitleLink habitName" aria-label={`Rename "${habit.name}"`} onClick={() => setRenaming(habit)}>{habit.name}</button>
            <div className="habitDays">
              {days.map((day, index) => (
                <span key={day} className={day === today ? "is-today" : undefined}>
                  <CheckCircle className="habitDay" label={`${habit.name}, ${day === today ? "today" : longDate(day)}`} done={habit.days[index]} stamp={habit} onChange={(kept) => keep(change, habit, day, kept)} />
                  <span className="habitDayName" aria-hidden="true">{dayName(day, today)}</span>
                </span>
              ))}
            </div>
            <span className="habitStreak">
              {habit.streak ? <>{inARow(habit.streak)}<span className="sr-only"> in a row</span></> : <><span aria-hidden="true">–</span><span className="sr-only">No days in a row yet</span></>}
            </span>
            <button type="button" className="habitRemove" aria-label={`Remove "${habit.name}"`} title="Remove" onClick={() => { removal.clearError(); setRemoving(habit); }}>
              <CloseIcon aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>

      <RenameHabit habit={renaming} onClose={() => setRenaming(null)} />
      <ConfirmationDialog
        open={removing !== null}
        title={`Remove "${removing?.name ?? ""}"?`}
        description="The days you kept it go with it, here and in your week. This cannot be undone."
        confirmLabel="Remove habit"
        destructive
        pending={removal.saving}
        error={removal.error}
        onClose={() => setRemoving(null)}
        onConfirm={async () => {
          if (removing && (await removal.change(`/v1/habits/${removing.id}`, { method: "DELETE" })).saved) setRemoving(null);
        }}
      />
    </div>
  );
}

function RenameHabit({ habit, onClose }: { habit: Habit | null; onClose: () => void }) {
  const { change, error, saving, clearError } = usePlanChange();
  const [name, setName] = useState("");
  const current = useRef(habit);
  current.current = habit;
  const id = habit?.id;
  useEffect(() => {
    if (!id) return;
    setName(current.current?.name ?? "");
    clearError();
  }, [clearError, id]);

  return (
    <FormDialog
      open={habit !== null}
      title="Rename habit"
      submitLabel="Save name"
      pending={saving}
      error={error}
      onClose={onClose}
      onSubmit={async (event) => {
        event.preventDefault();
        if (id && (await change(`/v1/habits/${id}`, { method: "PATCH", body: { name } })).saved) onClose();
      }}
    >
      <Field label="Habit">{(props) => <Input {...props} required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} />}</Field>
    </FormDialog>
  );
}
