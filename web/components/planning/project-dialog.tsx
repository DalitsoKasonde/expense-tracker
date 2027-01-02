"use client";

import { useEffect, useRef, useState } from "react";
import { Field, FormDialog, Input, Select, Textarea } from "@/components/ui";
import { typedAmount } from "@/lib/bills";
import { parseAmountMinor } from "@/lib/catch-up";
import { newIdempotencyKey } from "@/lib/idempotency";
import { newArea } from "@/lib/space";
import { usePlanChange } from "@/lib/use-planning";
import { useUserCurrency } from "@/lib/use-user-currency";
import type { Area, Project, ProjectStatus } from "@/lib/planning";

const blank = { name: "", area: "personal" as Area, status: "active" as ProjectStatus, dueDate: "", description: "", budget: "" };

/** Starts a project, or changes the one it is given. */
export function ProjectDialog({ open, project, onClose, onSaved }: { open: boolean; project?: Project; onClose: () => void; onSaved?: (project: Project) => void }) {
  const { change, error, saving, clearError } = usePlanChange();
  const [form, setForm] = useState(blank);
  const [problem, setProblem] = useState("");
  const { currency: userCurrency } = useUserCurrency();
  // A budget stays in the currency it was set in.
  const currency = project?.budgetCurrency ?? userCurrency;
  const key = useRef("");
  const current = useRef(project);
  current.current = project;

  useEffect(() => {
    if (!open) return;
    const { name, area, status, dueDate, description } = current.current ?? { ...blank, area: newArea() };
    setForm({ name, area, status, dueDate: dueDate ?? "", description, budget: typedAmount(current.current?.budgetMinor) });
    setProblem("");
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
      error={problem || error}
      onClose={onClose}
      onSubmit={async (event) => {
        event.preventDefault();
        const { budget, ...words } = form;
        const budgetMinor = budget.trim() ? parseAmountMinor(budget) : 0;
        if (budgetMinor === null) return setProblem("Enter a budget such as 8000 or 8000.50, or leave it empty.");
        setProblem("");
        const body = { ...words, budgetMinor, budgetCurrency: currency };
        const answer = project
          ? await change<Project>(`/v1/projects/${project.id}`, { method: "PATCH", body })
          : await change<Project>("/v1/projects", { method: "POST", body, key: key.current });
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
        <Field label={`Budget (${currency})`} hint="Optional. For the whole project, not each month.">
          {(props) => <Input {...props} inputMode="decimal" placeholder="No budget" value={form.budget} onChange={(event) => setForm({ ...form, budget: event.target.value })} />}
        </Field>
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
