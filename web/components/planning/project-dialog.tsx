"use client";

import { useEffect, useRef, useState } from "react";
import { Field, FormDialog, Input, Select, Textarea } from "@/components/ui";
import { newIdempotencyKey } from "@/lib/idempotency";
import { usePlanChange } from "@/lib/use-planning";
import type { Area, Project, ProjectStatus } from "@/lib/planning";

const blank = { name: "", area: "personal" as Area, status: "active" as ProjectStatus, dueDate: "", description: "" };

/** Starts a project, or changes the one it is given. */
export function ProjectDialog({ open, project, onClose, onSaved }: { open: boolean; project?: Project; onClose: () => void; onSaved?: (project: Project) => void }) {
  const { change, error, saving, clearError } = usePlanChange();
  const [form, setForm] = useState(blank);
  const key = useRef("");
  const current = useRef(project);
  current.current = project;

  useEffect(() => {
    if (!open) return;
    const { name, area, status, dueDate, description } = current.current ?? blank;
    setForm({ name, area, status, dueDate: dueDate ?? "", description });
    // One for each time the form is opened: trying again must not make two.
    key.current = newIdempotencyKey();
    clearError();
  }, [open, clearError]);

  return (
    <FormDialog
      open={open}
      title={project ? "Edit project" : "New project"}
      submitLabel={project ? "Save project" : "Start project"}
      pending={saving}
      error={error}
      onClose={onClose}
      onSubmit={async (event) => {
        event.preventDefault();
        const answer = project
          ? await change<Project>(`/v1/projects/${project.id}`, { method: "PATCH", body: form })
          : await change<Project>("/v1/projects", { method: "POST", body: form, key: key.current });
        if (!answer.saved) return;
        onClose();
        onSaved?.(answer.result);
      }}
    >
      <div className="grid gap-4">
        <Field label="Name">
          {(props) => <Input {...props} required maxLength={200} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />}
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Area">
            {(props) => (
              <Select {...props} value={form.area} onChange={(event) => setForm({ ...form, area: event.target.value as Area })}>
                <option value="personal">Personal</option>
                <option value="work">Work</option>
              </Select>
            )}
          </Field>
          <Field label="Finish by">
            {(props) => <Input {...props} type="date" value={form.dueDate} onChange={(event) => setForm({ ...form, dueDate: event.target.value })} />}
          </Field>
        </div>
        {project ? (
          <Field label="Status" hint={form.status === "on_hold" ? "Its tasks stay out of Today until it is active again." : undefined}>
            {(props) => (
              <Select {...props} value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value as ProjectStatus })}>
                <option value="active">Active</option>
                <option value="on_hold">On hold</option>
                <option value="done">Done</option>
                <option value="archived">Put away</option>
              </Select>
            )}
          </Field>
        ) : null}
        <Field label="What it is for">
          {(props) => <Textarea {...props} maxLength={10_000} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} />}
        </Field>
      </div>
    </FormDialog>
  );
}
