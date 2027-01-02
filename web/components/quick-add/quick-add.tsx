"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AddEntryDialog } from "@/components/add-entry-dialog";
import { SavedToast } from "@/components/add-entry/saved-toast";
import { useSavedMessage } from "@/components/add-entry/use-saved-message";
import { ProjectSelect } from "@/components/planning/project-select";
import { ReminderField, RepeatField } from "@/components/planning/repeat-fields";
import { AreaField, Segmented } from "@/components/planning/segmented";
import { SwitchRow } from "@/components/planning/switch-row";
import { Button, DialogBase, Field, Input, Textarea } from "@/components/ui";
import { newIdempotencyKey } from "@/lib/idempotency";
import { planningDate, splitNote } from "@/lib/planning";
import { reminderDays } from "@/lib/repeats";
import { newArea } from "@/lib/space";
import { usePlanChange } from "@/lib/use-planning";

export type QuickAddTab = "expense" | "task" | "note";

const TABS: Array<{ value: QuickAddTab; label: string }> = [
  { value: "expense", label: "Expense" },
  { value: "task", label: "Task" },
  { value: "note", label: "Note" },
];

/**
 * Opens Add: an expense, a task or a note.
 *
 * Expenses use the full entry form rather than a shorter copy of it, so a fee,
 * a date or a pasted SMS is as close as it was, and there is one place that
 * records money.
 */
export function QuickAddButton({ children, className, label, initialTab = "expense", projectId = "", forToday }: {
  children: ReactNode;
  className: string;
  /** Needed when the button shows only a mark. */
  label?: string;
  initialTab?: QuickAddTab;
  projectId?: string;
  /** Whether a new task goes on today's list. Left out, it does when Add is opened from Today. */
  forToday?: boolean;
}) {
  const [tab, setTab] = useState<QuickAddTab | null>(null);
  // A form stays as it was left while another tab is looked at, until Add closes.
  const [visited, setVisited] = useState<QuickAddTab[]>([]);
  // Which opening of Add this is, for a save that is answered after it was closed.
  const opening = useRef(0);
  const typed = useRef<Partial<Record<QuickAddTab, boolean>>>({});
  const onEntryTyped = useCallback((now: boolean) => { typed.current.expense = now; }, []);
  const show = (next: QuickAddTab) => {
    if (!tab) {
      opening.current++;
      typed.current = {};
    }
    setTab(next);
    setVisited((now) => (tab ? [...now, next] : [next]));
  };
  const kept = (form: QuickAddTab) => tab !== null && visited.includes(form);
  const { message, setMessage, dismiss, confirm } = useSavedMessage();
  const onToday = usePathname() === "/today";
  const tabs = tab ? <Segmented label="What to add" options={TABS} value={tab} onChange={show} /> : null;
  // Changing tab closes one dialog to open another. The browser reports that
  // close too, and only one from the tab still showing means "I am finished".
  const close = (from: QuickAddTab[]) => () => setTab((now) => (now && from.includes(now) ? null : now));

  // A saved form is always emptied, so it cannot be saved twice. Add closes only
  // when nothing else in it is half typed.
  const thisOpening = opening.current;
  const finish = (form: QuickAddTab) => {
    if (opening.current !== thisOpening) return;
    setVisited((now) => now.filter((other) => other !== form));
    typed.current[form] = false;
    const next = TABS.find(({ value }) => typed.current[value])?.value ?? null;
    setTab((now) => (now === form ? next : now));
  };

  return (
    <>
      <button type="button" className={className} aria-label={label} onClick={() => show(initialTab)}>
        {children}
      </button>
      <AddEntryDialog
        open={kept("expense")}
        aside={tab !== "expense"}
        onClose={close(["expense"])}
        onSaved={(entry) => void confirm(entry)}
        onFinished={() => finish("expense")}
        onTyped={onEntryTyped}
        initialEntryKind="expense_living"
        initialProjectId={projectId}
        tabs={tabs}
      />
      <DialogBase open={tab === "task" || tab === "note"} title="Add" onClose={close(["task", "note"])}>
        <div className="grid gap-5">
          {tabs}
          {kept("task") ? <TaskForm onTyped={(now) => { typed.current.task = now; }} showing={tab === "task"} projectId={projectId} forToday={forToday ?? onToday} onCancel={close(["task"])} onSaved={() => { finish("task"); setMessage("Task saved."); }} /> : null}
          {kept("note") ? <NoteForm onTyped={(now) => { typed.current.note = now; }} showing={tab === "note"} projectId={projectId} onCancel={close(["note"])} onSaved={() => { finish("note"); setMessage("Note saved."); }} /> : null}
        </div>
      </DialogBase>
      <SavedToast message={message} onDismiss={dismiss} />
    </>
  );
}

type FormProps = { onTyped: (typed: boolean) => void; showing: boolean; projectId: string; onCancel: () => void; onSaved: () => void };

function FormEnd({ error, saving, label, onCancel }: { error: string; saving: boolean; label: string; onCancel: () => void }) {
  return (
    <>
      {error ? <p role="alert" className="text-sm font-semibold text-negative">{error}</p> : null}
      <div className="formActions justify-end">
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={saving}>{saving ? "Saving..." : label}</Button>
      </div>
    </>
  );
}

function TaskForm({ onTyped, showing, projectId, forToday, onCancel, onSaved }: FormProps & { forToday: boolean }) {
  const { change, error, saving } = usePlanChange();
  const [form, setForm] = useState({ title: "", dueDate: "", projectId, today: forToday, repeats: "", remind: "", area: newArea() });
  const key = useRef(newIdempotencyKey());
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { if (showing) first.current?.focus(); }, [showing]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const { saved } = await change("/v1/tasks", {
      method: "POST",
      key: key.current,
      body: { title: form.title, dueDate: form.dueDate, projectId: form.projectId, area: form.area, focusDate: form.today ? planningDate() : "",
        // Chosen and then left without a date, they mean nothing.
        ...(form.dueDate && form.repeats ? { repeats: form.repeats } : {}), ...(form.dueDate && form.remind ? { remindDays: reminderDays(form.remind) } : {}) },
    });
    if (saved) onSaved();
  }

  return (
    <form className={showing ? "grid gap-5" : "hidden"} onSubmit={submit}>
      <Field label="Task">
        {(props) => <Input {...props} ref={first} required maxLength={300} value={form.title} onChange={(event) => { setForm({ ...form, title: event.target.value }); onTyped(event.target.value.trim() !== ""); }} />}
      </Field>
      <SwitchRow label="Work on it today" checked={form.today} onChange={(today) => setForm({ ...form, today })} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Due date">
          {(props) => <Input {...props} type="date" value={form.dueDate} onChange={(event) => setForm({ ...form, dueDate: event.target.value })} />}
        </Field>
        <Field label="Project">
          {({ id }) => <ProjectSelect id={id} value={form.projectId} onChange={(next) => setForm({ ...form, projectId: next })} />}
        </Field>
        {/* Most tasks need neither, so they wait until there is a date to count from. */}
        {form.dueDate ? (
          <>
            <RepeatField value={form.repeats} from={form.dueDate} onChange={(repeats) => setForm({ ...form, repeats })} />
            <ReminderField value={form.remind} dated onChange={(remind) => setForm({ ...form, remind })} />
          </>
        ) : null}
      </div>
      {form.projectId ? null : <AreaField value={form.area} onChange={(area) => setForm({ ...form, area })} />}
      <FormEnd error={error} saving={saving} label="Save task" onCancel={onCancel} />
    </form>
  );
}

function NoteForm({ onTyped, showing, projectId, onCancel, onSaved }: FormProps) {
  const { change, error, saving } = usePlanChange();
  const [form, setForm] = useState({ text: "", projectId, area: newArea() });
  const key = useRef(newIdempotencyKey());
  const first = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (showing) first.current?.focus(); }, [showing]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const { saved } = await change("/v1/notes", { method: "POST", key: key.current, body: { ...splitNote(form.text), projectId: form.projectId, area: form.area } });
    if (saved) onSaved();
  }

  return (
    <form className={showing ? "grid gap-5" : "hidden"} onSubmit={submit}>
      <Field label="Note" hint="The first line becomes its title.">
        {(props) => <Textarea {...props} ref={first} required rows={5} value={form.text} onChange={(event) => { setForm({ ...form, text: event.target.value }); onTyped(event.target.value.trim() !== ""); }} />}
      </Field>
      <Field label="Project">
        {({ id }) => <ProjectSelect id={id} value={form.projectId} onChange={(next) => setForm({ ...form, projectId: next })} />}
      </Field>
      {form.projectId ? null : <AreaField value={form.area} onChange={(area) => setForm({ ...form, area })} />}
      <FormEnd error={error} saving={saving} label="Save note" onCancel={onCancel} />
    </form>
  );
}
