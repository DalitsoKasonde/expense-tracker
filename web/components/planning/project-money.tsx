"use client";

import { useState } from "react";
import { PastEntriesDialog } from "@/components/planning/past-entries-dialog";
import { PlanAlert, PlanSection, Progress } from "@/components/planning/plan-page";
import { QuickAddButton } from "@/components/quick-add/quick-add";
import { shortMoney } from "@/lib/budgets";
import { useEntriesChanged } from "@/lib/entries-bus";
import { shortDate, type Project } from "@/lib/planning";
import { entryName, projectBudget, type ProjectEntries, type ProjectEntry } from "@/lib/project-money";
import { usePlan, usePlanChange } from "@/lib/use-planning";

const PAGE = 10;

/** What a project may cost, what it has cost, and what the money went on. */
export function ProjectMoney({ project, today, onBudget }: { project: Project; today: string; onBudget: () => void }) {
  const [limit, setLimit] = useState(PAGE);
  const { data, error, reload } = usePlan<ProjectEntries>(`/v1/projects/${project.id}/spending?limit=${limit}`, { keepPrevious: true });
  const { change, error: changeError, saving } = usePlanChange();
  const [choosing, setChoosing] = useState(false);
  useEntriesChanged(reload);
  const entries = data?.entries ?? [];

  return (
    <>
      <Summary project={project} onBudget={onBudget} />
      <PlanSection title="Spending" action={
        <span className="flex gap-5">
          <QuickAddButton className="planLink" initialTab="expense" projectId={project.id}>Add expense</QuickAddButton>
          <button type="button" className="planLink" onClick={() => setChoosing(true)}>Add past entries</button>
        </span>
      }>
        <PlanAlert message={changeError} />
        <ul className="planLines" aria-label="Spending on this project">
          {entries.map((entry) => (
            <EntryRow key={entry.id} entry={entry} today={today} saving={saving}
              onRemove={() => void change(`/v1/projects/${project.id}/spending/${entry.id}`, { method: "DELETE" })} />
          ))}
        </ul>
        {data && !entries.length ? <p className="text-sm text-on-surface-soft">Nothing spent on it yet.</p> : null}
        {data?.hasMore ? <button type="button" className="planLink justify-self-start" onClick={() => setLimit(limit === PAGE ? 100 : 500)}>Show more</button> : null}
        {error ? <p className="text-sm text-on-surface-soft">Its spending could not be loaded. <button type="button" className="planLink" onClick={() => void reload()}>Try again</button></p> : null}
      </PlanSection>
      <PastEntriesDialog open={choosing} project={project} today={today} onClose={() => setChoosing(false)} />
    </>
  );
}

function Summary({ project, onBudget }: { project: Project; onBudget: () => void }) {
  const budget = projectBudget(project);
  const spent = project.spent ?? [];
  if (!budget) {
    return (
      <section aria-label="Budget" className="planNotice">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2 text-sm">
          <span className={`font-semibold text-on-surface ${spent.length ? "tabular-nums" : ""}`}>{spent.length ? `Spent ${spent.map((one) => shortMoney(one.spentMinor, one.currency)).join(" and ")}` : "No budget for this project"}</span>
          <button type="button" className="planLink" onClick={onBudget}>Set a budget</button>
        </div>
      </section>
    );
  }
  const { currency, budgetMinor, spentMinor, leftMinor, elsewhere } = budget;
  const over = leftMinor < 0;
  return (
    <section aria-label="Budget" className="card grid gap-3">
      <div>
        <div className="flex items-baseline justify-between gap-4">
          <p className="text-sm text-on-surface-soft">{over ? "Over the budget" : "Left to spend"}</p>
          <button type="button" className="planLink" aria-label="Change the budget" onClick={onBudget}>Change</button>
        </div>
        <p className={`text-3xl font-semibold tabular-nums ${over ? "text-negative" : "text-on-surface"}`}>{shortMoney(Math.abs(leftMinor), currency)}</p>
      </div>
      <Progress label="Spent of the budget" done={spentMinor} total={budgetMinor} over={over} />
      <p className="text-xs tabular-nums text-on-surface-soft">{shortMoney(spentMinor, currency)} spent of {shortMoney(budgetMinor, currency)}</p>
      {elsewhere.length ? <p className="text-xs text-on-surface-soft">Also spent, and not counted here: {elsewhere.map((one) => shortMoney(one.spentMinor, one.currency)).join(", ")}.</p> : null}
    </section>
  );
}

function EntryRow({ entry, today, saving, onRemove }: { entry: ProjectEntry; today: string; saving: boolean; onRemove: () => void }) {
  const name = entryName(entry);
  return (
    <li className="flex items-start justify-between gap-4 py-3">
      <span className="min-w-0">
        <span className="block break-words text-sm font-semibold text-on-surface">{name}</span>
        <span className="block text-xs text-on-surface-soft">{entryFacts(entry, today)}</span>
      </span>
      <span className="grid shrink-0 justify-items-end gap-1">
        <span className="text-sm font-semibold tabular-nums text-on-surface">{shortMoney(entry.amountMinor, entry.currency)}</span>
        {/* A fee leaves with the payment it was charged on. */}
        {entry.isFee ? null : <button type="button" className="planLink is-quiet text-xs" disabled={saving} aria-label={`Take "${name}" out of this project`} onClick={onRemove}>Remove</button>}
      </span>
    </li>
  );
}

/** "Home, 9 Jan". The category is left out when it is already the name. */
export function entryFacts(entry: ProjectEntry, today: string) {
  return [entry.note.trim() ? entry.categoryName : null, shortDate(entry.date, today)].filter(Boolean).join(", ");
}
