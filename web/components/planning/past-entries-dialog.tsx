"use client";

import { useEffect, useState } from "react";
import { entryFacts } from "@/components/planning/project-money";
import { Field, FormDialog, Input } from "@/components/ui";
import { shortMoney } from "@/lib/budgets";
import type { Project } from "@/lib/planning";
import { entryName, type ProjectEntries } from "@/lib/project-money";
import { usePlan, usePlanChange } from "@/lib/use-planning";

type Props = { open: boolean; project: Project; today: string; onClose: () => void };

/** Puts spending recorded earlier in a project. */
export function PastEntriesDialog(props: Props) {
  // Each opening starts again with nothing ticked.
  return props.open ? <PastEntries {...props} /> : null;
}

function PastEntries({ project, today, onClose }: Props) {
  const { change, error, saving } = usePlanChange();
  const [problem, setProblem] = useState("");
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(30);
  // Kept while the search changes, so several can be found one after another.
  const [chosen, setChosen] = useState<string[]>([]);
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(typed.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [typed]);
  const { data, error: loadError, loading, reload } = usePlan<ProjectEntries>(`/v1/spending-without-project?limit=${limit}&q=${encodeURIComponent(search)}`, { keepPrevious: true, keepCopy: false });
  const entries = data?.entries ?? [];

  return (
    <FormDialog
      open
      title="Add past entries"
      description={`Tick what was for ${project.name}. Any fee on a payment is added with it.`}
      submitLabel={chosen.length ? `Add ${chosen.length} ${chosen.length === 1 ? "entry" : "entries"}` : "Add entries"}
      pending={saving}
      error={problem || error}
      onClose={onClose}
      onSubmit={async (event) => {
        event.preventDefault();
        if (!chosen.length) return setProblem("Tick at least one entry.");
        setProblem("");
        const { saved } = await change(`/v1/projects/${project.id}/spending`, { method: "POST", body: { entryIds: chosen } });
        if (saved) onClose();
      }}
    >
      <div className="grid grid-cols-1 gap-3">
        <Field label="Search your spending">
          {(props) => <Input {...props} type="search" value={typed} onChange={(event) => setTyped(event.target.value)} />}
        </Field>
        <ul className="planLines" aria-label="Spending without a project">
          {entries.map((entry) => (
            <li key={entry.id}>
              <label className="flex items-center gap-3 py-3">
                <input type="checkbox" className="size-5 shrink-0 accent-primary" checked={chosen.includes(entry.id)}
                  onChange={(event) => setChosen(event.target.checked ? [...chosen, entry.id] : chosen.filter((id) => id !== entry.id))} />
                <span className="min-w-0 flex-1">
                  <span className="block break-words text-sm font-semibold text-on-surface">{entryName(entry)}</span>
                  <span className="block text-xs text-on-surface-soft">{entryFacts(entry, today)}</span>
                </span>
                <span className="shrink-0 text-sm font-semibold tabular-nums text-on-surface">{shortMoney(entry.amountMinor, entry.currency)}</span>
              </label>
            </li>
          ))}
        </ul>
        {loading ? <p className="text-sm text-on-surface-soft">Loading...</p> : null}
        {data && !entries.length ? <p className="text-sm text-on-surface-soft">{search ? "Nothing matches that." : "All your spending is already in a project."}</p> : null}
        {data?.hasMore ? <button type="button" className="planLink justify-self-start" onClick={() => setLimit(Math.min(500, limit + 100))}>Show more</button> : null}
        {loadError ? <p className="text-sm text-on-surface-soft">Your spending could not be loaded. <button type="button" className="planLink" onClick={() => void reload()}>Try again</button></p> : null}
      </div>
    </FormDialog>
  );
}
