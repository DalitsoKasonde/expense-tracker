"use client";

import { Select } from "@/components/ui";
import { usePlan } from "@/lib/use-planning";
import type { Project } from "@/lib/planning";

/** Chooses a project, or none. Finished projects are left out unless one is already chosen. */
export function ProjectSelect({ id, value, name, label, onChange, className }: {
  id?: string;
  value: string;
  /** What the chosen project is called, so it can be shown before the list arrives. */
  name?: string | null;
  label?: string;
  onChange: (projectId: string) => void;
  className?: string;
}) {
  const { data } = usePlan<{ projects: Project[] }>("/v1/projects");
  const projects = (data?.projects ?? []).filter((project) => project.id === value || project.status === "active" || project.status === "on_hold");
  return (
    <Select id={id} aria-label={label} value={value} className={className} onChange={(event) => onChange(event.target.value)}>
      <option value="">No project</option>
      {value && !projects.some((project) => project.id === value) ? <option value={value}>{name ?? "This project"}</option> : null}
      {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
    </Select>
  );
}
