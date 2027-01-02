"use client";

import { ProjectSelect } from "@/components/planning/project-select";
import { Field } from "@/components/ui";
import type { Project } from "@/lib/planning";
import { usePlan } from "@/lib/use-planning";

/** What spending was for. Not there for someone who keeps no projects. */
export function ProjectField({ value, onChange }: { value: string; onChange: (projectId: string) => void }) {
  const { data } = usePlan<{ projects: Project[] }>("/v1/projects");
  if (!value && !data?.projects?.some(({ status }) => status === "active" || status === "on_hold")) return null;
  return (
    <Field label="Project" hint="Optional. Counts this, and any fee on it, toward what the project has cost.">
      {({ id }) => <ProjectSelect id={id} value={value} onChange={onChange} />}
    </Field>
  );
}
