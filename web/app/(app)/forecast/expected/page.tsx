"use client";

import Link from "next/link";
import type { Route } from "next";
import { useState } from "react";
import { IncomeDialog } from "@/components/planning/forecast-dialogs";
import { IncomeQuestion } from "@/components/planning/forecast-parts";
import { PlanPage, PlanSkeleton } from "@/components/planning/plan-page";
import { AsyncErrorState, Button, ConfirmationDialog, Money } from "@/components/ui";
import { useEntriesChanged } from "@/lib/entries-bus";
import { incomeText, type ExpectedIncome, type Forecast } from "@/lib/forecast";
import { usePlan, usePlanChange, usePlanningDay } from "@/lib/use-planning";

export default function ExpectedMoneyPage() {
  const { data: forecast, error, loading, reload } = usePlan<Forecast>("/v1/forecast");
  const today = usePlanningDay(forecast?.date, reload);
  useEntriesChanged(reload);
  const { change, error: changeError, saving, clearError } = usePlanChange();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<ExpectedIncome | null>(null);
  const [deleting, setDeleting] = useState<ExpectedIncome | null>(null);

  return (
    <PlanPage title="Expected money" subtitle="Money you expect to receive. Bond payments are added for you." action={forecast ? <Button onClick={() => setAdding(true)}>Add expected money</Button> : undefined}>
      {loading ? <PlanSkeleton rows={2} /> : null}
      {error ? <AsyncErrorState title="We couldn't load what you expect" description="It is safe. Check your connection and try again." onRetry={() => void reload()} /> : null}
      {forecast ? (
        <>
          <IncomeQuestion forecast={forecast} />
          {forecast.income.length ? (
            <ul className="card planCardList" aria-label="Money you expect">
              {forecast.income.map((income) => (
                <li key={income.id} className="grid grid-cols-1 gap-2 py-4">
                  <div className="flex items-baseline justify-between gap-4">
                    <span className="min-w-0 break-words text-sm font-semibold text-on-surface">{income.name}</span>
                    <Money amountMinor={income.amountMinor} currency={income.currency} className="shrink-0 text-sm font-semibold" />
                  </div>
                  <p className="text-xs text-on-surface-soft">{incomeText(income, today)}</p>
                  <div className="flex flex-wrap items-center gap-x-5">
                    <button type="button" className="planLink min-h-10" aria-label={`Change "${income.name}"`} onClick={() => setEditing(income)}>Change</button>
                    <button type="button" className="planLink is-quiet min-h-10" aria-label={`Delete "${income.name}"`} onClick={() => { clearError(); setDeleting(income); }}>Delete</button>
                  </div>
                </li>
              ))}
            </ul>
          ) : forecast.suggestion ? null : <p className="planNotice text-sm text-on-surface">Nothing yet. Add your salary first, then anything else you receive.</p>}
          <p className="text-sm text-on-surface-soft">This is only for the forecast. Your balance changes when you record the money arriving. <Link href={"/forecast" as Route} className="planLink">See the forecast</Link></p>
          <IncomeDialog open={adding} currency={forecast.currency} today={today} onClose={() => setAdding(false)} />
          <IncomeDialog open={editing !== null} income={editing ?? undefined} currency={forecast.currency} today={today} onClose={() => setEditing(null)} />
          <ConfirmationDialog
            open={deleting !== null}
            title={`Delete "${deleting?.name ?? ""}"?`}
            description="The forecast will stop counting on it. Money you have recorded stays."
            confirmLabel="Delete"
            destructive
            pending={saving}
            error={changeError}
            onClose={() => setDeleting(null)}
            onConfirm={async () => {
              if (deleting && (await change(`/v1/expected-income/${deleting.id}`, { method: "DELETE" })).saved) setDeleting(null);
            }}
          />
        </>
      ) : null}
    </PlanPage>
  );
}
