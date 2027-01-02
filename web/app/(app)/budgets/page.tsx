"use client";

import Link from "next/link";
import type { Route } from "next";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { BudgetDialog } from "@/components/planning/budget-dialog";
import { BudgetSetup } from "@/components/planning/budget-setup";
import { PlanPage, PlanSkeleton, Progress } from "@/components/planning/plan-page";
import { AsyncErrorState, Button, buttonClass } from "@/components/ui";
import { billNote, billsSentence, daysToGo, essentials, shortMoney, type Budget, type BudgetCategory } from "@/lib/budgets";
import { useEntriesChanged } from "@/lib/entries-bus";
import { addMonths, monthName, planningDate } from "@/lib/planning";
import { usePlan, usePlanningDay } from "@/lib/use-planning";

export default function BudgetsPage() {
  return <Suspense><Month /></Suspense>;
}

const monthLink = (month: string, current: string) => (month === current ? "/budgets" : `/budgets?month=${month}`) as Route;

function Month() {
  const asked = useSearchParams()?.get("month") ?? "";
  const past = /^20\d\d-(0[1-9]|1[0-2])$/.test(asked) && asked < planningDate().slice(0, 7);
  // Without a month it is the one the server says it is now.
  const { data: budget, error, loading, reload, replace } = usePlan<Budget>(past ? `/v1/budgets?month=${asked}` : "/v1/budgets");
  const today = usePlanningDay(budget?.date, reload);
  useEntriesChanged(reload);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<BudgetCategory | null>(null);

  const current = today.slice(0, 7);
  const month = past ? asked : budget?.month ?? current;
  const empty = budget && !budget.categories.length;

  return (
    <PlanPage
      title={empty && !past ? "Set your budget" : "Budgets"}
      subtitle={monthName(month)}
      action={
        <>
          {budget && !empty && !past ? <Button variant="ghost" onClick={() => setAdding(true)}>Add category</Button> : null}
          <nav aria-label="Months" className="flex gap-2">
            <Link href={monthLink(addMonths(month, -1), current)} scroll={false} aria-label="Previous month" className={buttonClass({ variant: "ghost" })}><span aria-hidden="true">←</span></Link>
            {past ? <Link href={monthLink(addMonths(month, 1), current)} scroll={false} aria-label="Next month" className={buttonClass({ variant: "ghost" })}><span aria-hidden="true">→</span></Link> : null}
          </nav>
        </>
      }
    >
      {loading ? <PlanSkeleton /> : null}
      {error ? <AsyncErrorState title="We couldn't load your budget" description="It is safe. Check your connection and try again." onRetry={() => void reload()} /> : null}
      {budget && empty ? past
        ? <p className="planNotice text-sm text-on-surface">You had no budget in {monthName(month)}. You spent {shortMoney(budget.otherSpentMinor, budget.currency)}.</p>
        : <BudgetSetup budget={budget} onSaved={replace} /> : null}
      {budget && !empty ? (
        <>
          <Summary budget={budget} past={past} today={today} />
          <ul className="card planCardList" aria-label="Your budget">
            {budget.categories.map((category) => <CategoryRow key={category.categoryId} category={category} currency={budget.currency} today={today} onChange={past ? undefined : () => setEditing(category)} />)}
          </ul>
          <Elsewhere budget={budget} />
          {past ? null : <Essentials budget={budget} />}
          <BudgetDialog open={adding} budget={budget} onSaved={replace} onClose={() => setAdding(false)} />
          <BudgetDialog open={editing !== null} budget={budget} category={editing ?? undefined} onSaved={replace} onClose={() => setEditing(null)} />
        </>
      ) : null}
    </PlanPage>
  );
}

function Summary({ budget, past, today }: { budget: Budget; past: boolean; today: string }) {
  const { budgetedMinor, spentMinor, currency } = budget;
  const left = budgetedMinor - spentMinor;
  const sentence = billsSentence(budget);
  return (
    <section aria-label="The whole budget" className="card grid gap-3">
      <div>
        <p className="text-sm text-on-surface-soft">{left < 0 ? "Over your budget" : past ? "Left at the end of the month" : "Left to spend this month"}</p>
        <p className={`text-3xl font-semibold tabular-nums ${left < 0 ? "text-negative" : "text-on-surface"}`}>{shortMoney(Math.abs(left), currency)}</p>
      </div>
      <Progress label="Spent of the whole budget" done={spentMinor} total={budgetedMinor} over={left < 0} />
      <p className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-xs text-on-surface-soft">
        <span className="tabular-nums">{shortMoney(spentMinor, currency)} spent of {shortMoney(budgetedMinor, currency)}</span>
        {past ? null : <span>{daysToGo(today)}</span>}
      </p>
      {sentence ? <p className="text-sm text-on-surface">{sentence}</p> : null}
    </section>
  );
}

function CategoryRow({ category, currency, today, onChange }: { category: BudgetCategory; currency: string; today: string; /** Left out for a month that is over. */ onChange?: () => void }) {
  const { name, amountMinor, spentMinor, bills } = category;
  const left = amountMinor - spentMinor;
  const note = billNote(bills, today);
  return (
    <li className="grid gap-2 py-4">
      <div className="flex items-baseline justify-between gap-4">
        <span className="min-w-0 break-words text-sm font-semibold text-on-surface">{name}</span>
        <span className={`shrink-0 text-sm font-semibold tabular-nums ${left < 0 ? "text-negative" : "text-on-surface"}`}>
          {left > 0 ? `${shortMoney(left, currency)} left` : left < 0 ? `${shortMoney(-left, currency)} over` : "All used"}
        </span>
      </div>
      <Progress label={`Spent on ${name}`} done={spentMinor} total={amountMinor} over={left < 0} />
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-xs text-on-surface-soft">
        <span className="flex items-baseline gap-4">
          <span className="tabular-nums">{shortMoney(spentMinor, currency)} of {shortMoney(amountMinor, currency)}</span>
          {onChange ? <button type="button" className="planLink" aria-label={`Change the budget for "${name}"`} onClick={onChange}>Change</button> : null}
        </span>
        {note ? <span>{note}</span> : null}
      </div>
    </li>
  );
}

/** What the budget does not cover, so that it never looks like all there was. */
function Elsewhere({ budget: { otherSpentMinor, otherBillsMinor, otherCurrencies, currency } }: { budget: Budget }) {
  if (!otherSpentMinor && !otherBillsMinor && !otherCurrencies.length) return null;
  return (
    <section aria-label="Not in your budget" className="card grid gap-1">
      <div className="flex items-baseline justify-between gap-4 text-sm font-semibold text-on-surface">
        <span>Not in your budget</span>
        <span className="shrink-0 tabular-nums">{shortMoney(otherSpentMinor, currency)}</span>
      </div>
      <p className="text-xs text-on-surface-soft">Spent in other categories, or in none.</p>
      {otherBillsMinor ? <p className="text-xs text-on-surface-soft">Bills still to pay there: {shortMoney(otherBillsMinor, currency)}.</p> : null}
      {otherCurrencies.length ? <p className="text-xs text-on-surface-soft">Also spent, and not counted here: {otherCurrencies.map((one) => shortMoney(one.spentMinor, one.currency)).join(", ")}.</p> : null}
    </section>
  );
}

function Essentials({ budget: { categories, currency } }: { budget: Budget }) {
  const { names, monthMinor } = essentials(categories);
  return (
    <section aria-label="Essentials" className="planNotice">
      {names.length ? (
        <>
          <p className="text-sm font-semibold text-on-surface">Your essentials cost {shortMoney(monthMinor, currency)} a month</p>
          <p className="text-sm text-on-surface-soft">{new Intl.ListFormat("en", { type: "conjunction" }).format(names)}. Three months of emergency savings would be {shortMoney(monthMinor * 3, currency)}.</p>
        </>
      ) : (
        <>
          <p className="text-sm font-semibold text-on-surface">How much should you keep for emergencies?</p>
          <p className="text-sm text-on-surface-soft">Tap Change on each category you can&rsquo;t do without and mark it. This will then add up what three months of them would cost.</p>
        </>
      )}
    </section>
  );
}
