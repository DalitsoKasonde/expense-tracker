"use client";

import Link from "next/link";
import type { Route } from "next";
import { useParams, useRouter } from "next/navigation";
import { useState, type DragEvent } from "react";
import { AddIcon } from "@/components/nav-icons";
import { MoveMenu } from "@/components/planning/move-menu";
import { PlanAlert, PlanPage, PlanSection, PlanSkeleton } from "@/components/planning/plan-page";
import { ProjectDialog } from "@/components/planning/project-dialog";
import { ProjectMoney } from "@/components/planning/project-money";
import { Chips, Segmented } from "@/components/planning/segmented";
import { DueText, TaskRow } from "@/components/planning/task-row";
import { QuickAddButton } from "@/components/quick-add/quick-add";
import { AsyncErrorState, Button, buttonClass, ConfirmationDialog, EmptyState } from "@/components/ui";
import { isApiNotFound } from "@/lib/api-error";
import { useEntriesChanged } from "@/lib/entries-bus";
import {
  AREA_LABELS, neighbours, noteName, planningDate, shortDate, STATUS_LABELS, STATUSES,
  type NoteSummary, type Project, type Task, type TaskStatus,
} from "@/lib/planning";
import { usePlan, usePlanChange } from "@/lib/use-planning";

type View = "list" | "board";

export default function ProjectPage() {
  const id = useParams<{ id: string }>()?.id ?? "";
  const router = useRouter();
  const { data: project, error, loading, reload } = usePlan<Project>(`/v1/projects/${id}`);
  useEntriesChanged(reload);
  const tasks = usePlan<{ tasks: Task[]; hasMore: boolean }>(`/v1/tasks?projectId=${id}&limit=500`);
  const notes = usePlan<{ notes: NoteSummary[] }>(`/v1/notes?projectId=${id}&limit=50`);
  const { change, error: changeError } = usePlanChange();
  const removal = usePlanChange();
  const [view, setView] = useState<View>("list");
  const [column, setColumn] = useState<TaskStatus>("todo");
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);

  if (error) {
    return (
      <PlanPage title="Project">
        {isApiNotFound(error)
          ? <EmptyState title="This project no longer exists" description="It may have been deleted on another device." action={<Link href={"/projects" as Route} className={buttonClass({ variant: "ghost" })}>See your projects</Link>} />
          : <AsyncErrorState title="We couldn't load this project" description="It is safe. Check your connection and try again." onRetry={() => void reload()} />}
      </PlanPage>
    );
  }
  if (loading || !project) return <PlanPage title="Project"><PlanSkeleton /></PlanPage>;

  const today = planningDate();
  const total = project.openTaskCount + project.doneTaskCount;
  const columns = STATUSES.map((status) => ({ status, tasks: (tasks.data?.tasks ?? []).filter((task) => task.status === status) }));
  const move = (task: Task, status: TaskStatus, beforeId: string) =>
    void change(`/v1/tasks/${task.id}/move`, { method: "POST", body: { status, beforeId } });
  const menu = (task: Task, among: Task[]) => (
    <MoveMenu task={task} {...neighbours(among, task.id)} onMove={(status, beforeId) => move(task, status, beforeId)} />
  );
  const facts = [
    total ? `${project.doneTaskCount} of ${total} done.` : "No tasks yet.",
    project.status === "on_hold" ? "On hold." : "",
    project.dueDate ? `Finish by ${shortDate(project.dueDate, today)}.` : "",
  ].filter(Boolean).join(" ");

  return (
    <PlanPage
      eyebrow={`${AREA_LABELS[project.area]} project`}
      title={project.name}
      subtitle={facts}
      action={
        <>
          <Button variant="ghost" onClick={() => setEditing(true)}>Edit</Button>
          <QuickAddButton className={buttonClass({ variant: "ghost" })} initialTab="task" projectId={project.id} forToday={false}><AddIcon className="size-4" aria-hidden="true" />New task</QuickAddButton>
        </>
      }
    >
      {project.description ? <p className="max-w-2xl whitespace-pre-wrap break-words text-sm text-on-surface-soft">{project.description}</p> : null}
      <ProjectMoney project={project} today={today} onBudget={() => setEditing(true)} />
      <Chips<View> label="Show tasks as" options={[{ value: "list", label: "List" }, { value: "board", label: "Board" }]} value={view} onChange={setView} />
      <Link href={`/ask?topic=project&project=${project.id}` as Route} className="planLink justify-self-start">Ask AI what the steps are</Link>
      <PlanAlert message={changeError} />
      {tasks.loading ? <PlanSkeleton /> : null}
      {tasks.error ? <AsyncErrorState title="We couldn't load its tasks" description="They are safe. Check your connection and try again." onRetry={() => void tasks.reload()} /> : null}

      {/* The board needs the whole width, so its notes go below it. */}
      <div className={view === "list" ? "projectColumns" : "grid grid-cols-1 gap-7"}>
        {tasks.data ? view === "list" ? (
          <div className="grid grid-cols-1 content-start gap-6">
            {tasks.data.tasks.length ? null : <p className="text-sm text-on-surface-soft">Add the first step with New task.</p>}
            {columns.map(({ status, tasks: items }) => items.length ? (
              <PlanSection key={status} title={STATUS_LABELS[status]} count={items.length}>
                <ul className="card planCardList">
                  {items.map((task) => <TaskRow key={task.id} task={task} today={today} change={change} showProject={false}>{menu(task, items)}</TaskRow>)}
                </ul>
              </PlanSection>
            ) : null)}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3">
            <Segmented
              className="boardTabs"
              label="Column"
              options={columns.map(({ status, tasks: items }) => ({ value: status, label: `${STATUS_LABELS[status]} ${items.length}` }))}
              value={column}
              onChange={setColumn}
            />
            <div className="board">
              {columns.map(({ status, tasks: items }) => (
                <BoardColumn key={status} status={status} tasks={items} today={today} current={status === column} menu={menu}
                  onDrop={(taskId, beforeId) => {
                    const task = tasks.data?.tasks.find((candidate) => candidate.id === taskId);
                    if (task) move(task, status, beforeId);
                  }}
                />
              ))}
            </div>
          </div>
        ) : null}

        <PlanSection title="Notes" action={<Link href={`/notes/new?project=${project.id}` as Route} className="planLink">New note</Link>}>
          <ul className="planLines">
            {(notes.data?.notes ?? []).map((note) => (
              <li key={note.id} className="py-3">
                <Link href={`/notes/${note.id}` as Route} className="planTitleLink">{noteName(note)}</Link>
                {note.title && note.preview ? <span className="block truncate text-xs text-on-surface-soft">{note.preview}</span> : null}
              </li>
            ))}
          </ul>
          {notes.data && !notes.data.notes.length ? <p className="text-sm text-on-surface-soft">Nothing written yet.</p> : null}
          {notes.error ? <p className="text-sm text-on-surface-soft">Its notes could not be loaded. <button type="button" className="planLink" onClick={() => void notes.reload()}>Try again</button></p> : null}
        </PlanSection>
      </div>
      {tasks.data?.hasMore ? <p className="text-sm text-on-surface-soft">Only the first 500 tasks are shown.</p> : null}

      <button type="button" className="planLink is-danger justify-self-start" onClick={() => setDeleting(true)}>Delete project</button>
      <ProjectDialog open={editing} project={project} onClose={() => setEditing(false)} />
      <ConfirmationDialog
        open={deleting}
        title={`Delete ${project.name}?`}
        description="Its tasks, notes and spending are kept, without a project."
        confirmLabel="Delete project"
        destructive
        pending={removal.saving}
        error={removal.error}
        onClose={() => setDeleting(false)}
        onConfirm={async () => {
          const { saved } = await removal.change(`/v1/projects/${project.id}`, { method: "DELETE", quiet: true });
          if (saved) router.replace("/projects" as Route);
        }}
      />
    </PlanPage>
  );
}

function BoardColumn({ status, tasks, today, current, menu, onDrop }: {
  status: TaskStatus;
  tasks: Task[];
  today: string;
  current: boolean;
  menu: (task: Task, among: Task[]) => React.ReactNode;
  onDrop: (taskId: string, beforeId: string) => void;
}) {
  const [over, setOver] = useState<string | null>(null);
  const target = (beforeId: string) => ({
    onDragOver: (event: DragEvent) => { event.preventDefault(); event.stopPropagation(); setOver(beforeId); },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setOver(null);
      const taskId = event.dataTransfer.getData("text/plain");
      if (taskId && taskId !== beforeId) onDrop(taskId, beforeId);
    },
  });

  return (
    <section
      aria-label={STATUS_LABELS[status]}
      className={`boardColumn${current ? " is-current" : ""}${over === "" ? " is-over" : ""}`}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null); }}
      {...target("")}
    >
      <h2 className="planHeading">{STATUS_LABELS[status]}<span className="ml-2 text-xs text-on-surface-soft">{tasks.length}</span></h2>
      <ul className="grid grid-cols-1 gap-2">
        {tasks.map((task) => (
          <li
            key={task.id}
            className={`card boardCard${over === task.id ? " is-over" : ""}`}
            draggable
            onDragStart={(event) => { event.dataTransfer.setData("text/plain", task.id); event.dataTransfer.effectAllowed = "move"; }}
            {...target(task.id)}
          >
            <Link href={`/tasks/${task.id}` as Route} draggable={false} className={`planTitleLink${task.status === "done" ? " is-done" : ""}`}>{task.title}</Link>
            <span className="flex items-center justify-between gap-3">
              <DueText task={task} today={today} />
              <span className="ml-auto">{menu(task, tasks)}</span>
            </span>
          </li>
        ))}
      </ul>
      {tasks.length ? null : <p className="text-xs text-on-surface-soft">Nothing here.</p>}
    </section>
  );
}
