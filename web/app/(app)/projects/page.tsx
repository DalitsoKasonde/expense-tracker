"use client";

import Link from "next/link";
import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { AddIcon, ProjectsIcon } from "@/components/nav-icons";
import { PlanPage, PlanSection, PlanSkeleton, Progress } from "@/components/planning/plan-page";
import { ProjectDialog } from "@/components/planning/project-dialog";
import { AREA_FILTERS, Chips, type AreaFilter } from "@/components/planning/segmented";
import { AsyncErrorState, Badge, Button } from "@/components/ui";
import { useEntriesChanged } from "@/lib/entries-bus";
import { AREA_LABELS, type Project, type ProjectStatus } from "@/lib/planning";
import { budgetStands } from "@/lib/project-money";
import { usePlan } from "@/lib/use-planning";

const SECTIONS: Array<{ name: string; statuses: ProjectStatus[] }> = [
  { name: "Active", statuses: ["active"] },
  { name: "On hold", statuses: ["on_hold"] },
  { name: "Finished", statuses: ["done", "archived"] },
];

export default function ProjectsPage() {
  const router = useRouter();
  const { data, error, loading, reload } = usePlan<{ projects: Project[] }>("/v1/projects");
  useEntriesChanged(reload);
  const [area, setArea] = useState<AreaFilter>("all");
  const [creating, setCreating] = useState(false);
  const all = data?.projects ?? [];
  const shown = all.filter((project) => area === "all" || project.area === area);

  return (
    <PlanPage
      title="Projects"
      subtitle="Work with more than one step."
      action={<Button variant="ghost" onClick={() => setCreating(true)}><AddIcon className="size-4" aria-hidden="true" />New project</Button>}
    >
      {loading ? <PlanSkeleton /> : null}
      {error ? <AsyncErrorState title="We couldn't load your projects" description="They are safe. Check your connection and try again." onRetry={() => void reload()} /> : null}
      {data && !all.length ? (
        <div className="planEmpty">
          <ProjectsIcon aria-hidden="true" />
          <h2 className="planHeading">No projects yet</h2>
          <p>A project keeps the tasks and notes for one piece of work together, from a trip to a client.</p>
          <Button onClick={() => setCreating(true)}>Start a project</Button>
        </div>
      ) : null}
      {all.length ? <Chips label="Show projects" options={[...AREA_FILTERS]} value={area} onChange={setArea} /> : null}
      {all.length && !shown.length ? <p className="text-sm text-on-surface-soft">No {area} projects.</p> : null}
      {SECTIONS.map(({ name, statuses }) => {
        const projects = shown.filter((project) => statuses.includes(project.status));
        return projects.length ? (
          <PlanSection key={name} title={name}>
            <ul className="card planCardList">
              {projects.map((project) => <ProjectRow key={project.id} project={project} />)}
            </ul>
          </PlanSection>
        ) : null;
      })}
      <ProjectDialog open={creating} onClose={() => setCreating(false)} onSaved={(project) => router.push(`/projects/${project.id}` as Route)} />
    </PlanPage>
  );
}

function ProjectRow({ project }: { project: Project }) {
  const total = project.openTaskCount + project.doneTaskCount;
  const progress = total ? `${project.doneTaskCount} of ${total} done` : "No tasks yet";
  const budget = budgetStands(project);
  return (
    <li>
      <Link href={`/projects/${project.id}` as Route} className="projectRow">
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 break-words font-semibold text-on-surface">{project.name}</span>
            <Badge tone="info">{AREA_LABELS[project.area]}</Badge>
          </span>
          {project.nextTask ? <span className="block truncate text-xs text-on-surface-soft">Next: {project.nextTask}</span> : null}
        </span>
        <span className="grid gap-1">
          <Progress label={`${project.name}: ${progress}`} done={project.doneTaskCount} total={total} />
          <span className="flex flex-wrap justify-between gap-x-4 text-xs text-on-surface-soft">
            <span>{progress}</span>
            {budget ? <span className="tabular-nums">{budget}</span> : null}
          </span>
        </span>
      </Link>
    </li>
  );
}
