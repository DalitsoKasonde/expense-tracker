"use client";

import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { GrowingTextarea } from "@/components/planning/growing-textarea";
import { NoteConflict } from "@/components/planning/note-conflict";
import { PlanAlert, PlanPage, PlanSkeleton } from "@/components/planning/plan-page";
import { ProjectSelect } from "@/components/planning/project-select";
import { ReminderField, RepeatField } from "@/components/planning/repeat-fields";
import { SaveState } from "@/components/planning/save-state";
import { AreaField, Segmented } from "@/components/planning/segmented";
import { SwitchRow } from "@/components/planning/switch-row";
import { TaskCheck } from "@/components/planning/task-row";
import { AsyncErrorState, Button, buttonClass, ConfirmationDialog, EmptyState, Field, Input, PageShell } from "@/components/ui";
import { isApiNotFound } from "@/lib/api-error";
import { newIdempotencyKey } from "@/lib/idempotency";
import { planningDate, STATUS_LABELS, STATUSES, taskArea, type TaskDetail } from "@/lib/planning";
import { reminderDays, reminderValue } from "@/lib/repeats";
import { usePlan, usePlanChange } from "@/lib/use-planning";
import { useSavedWords } from "@/lib/use-saved-words";

export function TaskEditor({ id }: { id: string }) {
  const router = useRouter();
  const { data: task, error, reload, replace } = usePlan<TaskDetail>(`/v1/tasks/${id}`);
  const { change, error: changeError } = usePlanChange();
  const removal = usePlanChange();
  const [deleting, setDeleting] = useState(false);
  const words = useSavedWords<TaskDetail>({
    draftId: `task:${id}`, path: `/v1/tasks/${id}`, record: task, wordsOf: ({ title, details }) => ({ title, details }), adopt: replace,
  });

  if (error) {
    return (
      <PlanPage title="Task">
        {isApiNotFound(error)
          ? <EmptyState title="This task no longer exists" description="It may have been deleted on another device." action={<Link href={"/tasks" as Route} className={buttonClass({ variant: "ghost" })}>See your tasks</Link>} />
          : <AsyncErrorState title="We couldn't load this task" description="It is safe. Check your connection and try again." onRetry={() => void reload()} />}
      </PlanPage>
    );
  }
  if (!task) return <PlanPage title="Task"><PlanSkeleton /></PlanPage>;

  const today = planningDate();
  const chosen = task.focusDate === today;
  const set = (body: Record<string, string | number | null>) => void change(`/v1/tasks/${id}`, { method: "PATCH", body });
  const isSubtask = task.parentId !== null;

  return (
    <PageShell className="planPage">
      <div className="taskColumns">
        <div className="grid grid-cols-1 content-start gap-5">
          {words.conflict ? (
            <NoteConflict
              what="task"
              mine={{ title: words.words.title, body: words.words.details }}
              theirs={{ title: words.conflict.title, body: words.conflict.details, updatedAt: words.conflict.updatedAt }}
              onUseMine={words.keepMine}
              onUseTheirs={words.keepTheirs}
            />
          ) : null}
          <div className="grid gap-1">
            {isSubtask ? <p className="text-xs text-on-surface-soft">Part of <Link href={`/tasks/${task.parentId}` as Route} className="planLink">{task.parentTitle}</Link></p> : null}
            <h1 className="sr-only">{task.title}</h1>
            <GrowingTextarea
              aria-label="Title"
              className="titleField"
              maxLength={300}
              value={words.words.title}
              // One line of meaning, however many it wraps to.
              onChange={(event) => words.edit({ title: event.target.value.replace(/\n+/g, " ") })}
              onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
              onBlur={() => void words.flush()}
            />
            {words.conflict ? <p className="text-xs text-on-surface-soft">Not saved yet</p> : <SaveState state={words.state} error={words.error} saved="Saved" onRetry={() => void words.flush()} />}
          </div>
          <PlanAlert message={changeError} />
          <Field label="Details" className="taskDetails">
            {(props) => (
              <GrowingTextarea {...props} maxLength={10_000} value={words.words.details}
                onChange={(event) => words.edit({ details: event.target.value })} onBlur={() => void words.flush()} />
            )}
          </Field>
          {isSubtask ? null : <Subtasks task={task} change={change} />}
          <button type="button" className="planLink is-danger justify-self-start" onClick={() => setDeleting(true)}>Delete task</button>
        </div>

        <div className="card taskFacts grid content-start gap-5">
          <Field label="Status">
            {() => <Segmented label="Status" options={STATUSES.map((value) => ({ value, label: STATUS_LABELS[value] }))} value={task.status} onChange={(status) => set({ status })} />}
          </Field>
          <SwitchRow label="Work on it today" hint={chosen ? "On today's list" : undefined} checked={chosen} onChange={(on) => set({ focusDate: on ? today : null })} />
          <DateField label="Day to do it" value={task.focusDate} onChange={(focusDate) => set({ focusDate })} />
          <DateField label="Due date" value={task.dueDate} onChange={(dueDate) => set({ dueDate })} />
          {task.status === "done" ? null : (
            <>
              {isSubtask ? null : <RepeatField value={task.repeats ?? ""} from={task.repeatsFrom ?? task.dueDate} onChange={(repeats) => set({ repeats })} />}
              <ReminderField value={reminderValue(task.remindDays)} dated={task.dueDate !== null} onChange={(value) => set({ remindDays: reminderDays(value) })} />
            </>
          )}
          {isSubtask ? null : (
            <Field label="Project">
              {({ id: field }) => <ProjectSelect id={field} value={task.projectId ?? ""} name={task.projectName} onChange={(projectId) => set({ projectId })} />}
            </Field>
          )}
          {isSubtask || task.projectId ? null : <AreaField value={taskArea(task)} onChange={(area) => set({ area })} />}
        </div>
      </div>

      <ConfirmationDialog
        open={deleting}
        title="Delete this task?"
        description={[task.repeats && task.status !== "done" ? "It will not come round again." : "", task.subtaskCount ? "Its subtasks go with it." : "", "This cannot be undone."].filter(Boolean).join(" ")}
        confirmLabel="Delete task"
        destructive
        pending={removal.saving}
        error={removal.error}
        onClose={() => setDeleting(false)}
        onConfirm={async () => {
          const { saved } = await removal.change(`/v1/tasks/${id}`, { method: "DELETE", quiet: true });
          if (!saved) return;
          // Nothing half typed may be sent to a task that is gone.
          words.discard();
          router.replace((task.projectId ? `/projects/${task.projectId}` : "/tasks") as Route);
        }}
      />
    </PageShell>
  );
}

/** Saved on leaving the field: a date typed digit by digit is several other dates first. */
function DateField({ label, value, onChange }: { label: string; value: string | null; onChange: (value: string) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  useEffect(() => setTyped(null), [value]);
  return (
    <Field label={label}>
      {(props) => (
        <Input {...props} type="date" value={typed ?? value ?? ""} onChange={(event) => setTyped(event.target.value)}
          onBlur={() => { if (typed !== null && typed !== (value ?? "")) onChange(typed); }} />
      )}
    </Field>
  );
}

function Subtasks({ task, change }: { task: TaskDetail; change: ReturnType<typeof usePlanChange>["change"] }) {
  const [title, setTitle] = useState("");
  const [adding, setAdding] = useState(false);
  const key = useRef(newIdempotencyKey());

  return (
    <section aria-label="Subtasks" className="grid gap-2">
      <h2 className="planHeading">
        Subtasks
        {task.subtaskCount ? <span className="ml-2 text-xs text-on-surface-soft">{task.doneSubtaskCount} of {task.subtaskCount} done</span> : null}
      </h2>
      <ul className="planLines">
        {task.subtasks.map((step) => (
          <li key={step.id} className="taskRow">
            <TaskCheck task={step} change={change} />
            <Link href={`/tasks/${step.id}` as Route} className="taskRowTitle min-w-0 flex-1"><span className={step.status === "done" ? "is-done" : undefined}>{step.title}</span></Link>
          </li>
        ))}
      </ul>
      <form
        className="flex gap-2"
        onSubmit={async (event) => {
          event.preventDefault();
          if (adding) return;
          setAdding(true);
          const answer = await change("/v1/tasks", { method: "POST", key: key.current, body: { title, parentId: task.id } });
          setAdding(false);
          // Refused, the key may belong to one whose answer was lost.
          if (answer.saved || answer.refused) key.current = newIdempotencyKey();
          if (!answer.saved) return;
          setTitle("");
        }}
      >
        <Input aria-label="Add a subtask" placeholder="Add a subtask" required maxLength={300} value={title} onChange={(event) => setTitle(event.target.value)} />
        <Button type="submit" variant="ghost" disabled={adding}>Add</Button>
      </form>
    </section>
  );
}
