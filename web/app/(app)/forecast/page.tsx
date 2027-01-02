"use client";

import Link from "next/link";
import type { Route } from "next";
import { useState } from "react";
import { ForecastChart } from "@/components/planning/forecast-chart";
import { EverydayDialog } from "@/components/planning/forecast-dialogs";
import { IncomeQuestion } from "@/components/planning/forecast-parts";
import { PlanPage, PlanSection, PlanSkeleton } from "@/components/planning/plan-page";
import { AsyncErrorState, Money } from "@/components/ui";
import { shortMoney } from "@/lib/budgets";
import { useEntriesChanged } from "@/lib/entries-bus";
import { eventText, forecastLength, laterText, lowestText, plainAmount, plainMoney, roughly, shortText, withLeft, type Forecast } from "@/lib/forecast";
import { dayAndMonth, shortDate } from "@/lib/planning";
import { usePlan, usePlanningDay } from "@/lib/use-planning";

const EXPECTED = "/forecast/expected" as Route;
const listed = (names: string[]) => new Intl.ListFormat("en", { type: "conjunction" }).format(names);

export default function ForecastPage() {
  const { data: forecast, error, loading, reload, replace } = usePlan<Forecast>("/v1/forecast");
  const today = usePlanningDay(forecast?.date, reload);
  useEntriesChanged(reload);
  const [changing, setChanging] = useState(false);

  return (
    <PlanPage title="Forecast" subtitle={forecast ? `The next ${forecastLength(forecast)} days, to ${dayAndMonth(forecast.days.at(-1)!.day)}` : undefined}>
      {loading ? <PlanSkeleton /> : null}
      {error ? <AsyncErrorState title="We couldn't load your forecast" description="Your money is safe. Check your connection and try again." onRetry={() => void reload()} /> : null}
      {forecast ? (
        <>
          <IncomeQuestion forecast={forecast} />
          {forecast.income.length || forecast.suggestion ? null : (
            <section aria-label="Expected money" className="planNotice">
              <h2 className="text-sm font-semibold text-on-surface">What money do you expect?</h2>
              <p className="text-sm text-on-surface-soft">Until you add your salary, or anything else you receive, this only shows money going out.</p>
              <Link href={EXPECTED} className="planLink justify-self-start">Add expected money</Link>
            </section>
          )}
          <Headline forecast={forecast} today={today} />
          {forecast.short?.advice ? (
            <section aria-label="What could help" className="planNotice">
              <h2 className="text-sm font-semibold text-on-surface">What could help</h2>
              <p className="break-words text-sm text-on-surface-soft">Paying {forecast.short.advice.name} on {shortDate(forecast.short.advice.day, forecast.date)}, once {forecast.short.advice.after} has arrived, would keep you above zero.</p>
            </section>
          ) : null}
          <Coming forecast={forecast} />
          <section aria-label="Everyday spending" className="planNotice">
            <h2 className="text-sm font-semibold text-on-surface">Everyday spending: {forecast.everydayIsSet ? plainMoney(forecast.everydayMinor, forecast.currency) : `about ${plainMoney(roughly(forecast.everydayMinor), forecast.currency)}`} a day</h2>
            <p className="text-sm text-on-surface-soft">
              {forecast.everydayIsSet
                ? `You chose this. Your usual is about ${plainMoney(roughly(forecast.usualEverydayMinor), forecast.currency)}.`
                : "Your usual spending apart from bills, over the last 3 months."}{" "}
              <button type="button" className="planLink" aria-label="Change everyday spending" onClick={() => setChanging(true)}>Change</button>
            </p>
          </section>
          <div className="grid gap-2 text-sm text-on-surface-soft">
            {forecast.unknownBills.length ? <p className="break-words">Not counted, because the amount is not known yet: {listed(forecast.unknownBills)}.</p> : null}
            {forecast.otherCurrencies.length ? <p>Only {forecast.currency} is counted. What you have or owe in {listed(forecast.otherCurrencies)} is left out.</p> : null}
            <p>This is an estimate from what you have recorded. It changes as you add entries.</p>
          </div>
          <EverydayDialog open={changing} forecast={forecast} onSaved={replace} onClose={() => setChanging(false)} />
        </>
      ) : null}
    </PlanPage>
  );
}

function Headline({ forecast, today }: { forecast: Forecast; today: string }) {
  const { short, lowest, currency, date, startMinor } = forecast;
  const later = laterText(forecast);
  return (
    <section aria-label="The lowest point" className="card grid gap-4">
      <div>
        <p className="text-sm text-on-surface-soft">{short ? "You could be short by" : "The least you should have"}</p>
        <p className={`text-3xl font-semibold tabular-nums ${short ? "text-negative" : "text-on-surface"}`}>{shortMoney(short ? short.shortMinor : lowest.balanceMinor, currency)}</p>
        <p className="break-words text-sm text-on-surface-soft">{short ? shortText(short, date) : lowestText(forecast)}</p>
        {later ? <p className="mt-1 text-sm text-on-surface">{later}</p> : null}
      </div>
      <ForecastChart forecast={forecast} marked={short ? short.day : lowest.day} />
      <p className="text-sm text-on-surface">
        {/* A copy kept on the device may be from another day. */}
        {today === date ? "You have" : `On ${shortDate(date, today)} you had`} <strong className="tabular-nums">{plainMoney(startMinor, currency)}</strong> to spend{today === date ? " today" : ""}. Savings are not counted.
      </p>
    </section>
  );
}

function Coming({ forecast }: { forecast: Forecast }) {
  const { currency, date } = forecast;
  const coming = withLeft(forecast);
  return (
    <PlanSection title="What is coming" action={<Link href={EXPECTED} className="planLink">Expected money</Link>}>
      {coming.length ? (
        <ul className="planLines border-t border-outline">
          {coming.map((event, index) => (
            <li key={index} className="flex items-baseline justify-between gap-4 py-3">
              <span className="min-w-0">
                <span className="block break-words text-sm font-semibold text-on-surface">{event.name}</span>
                <span className="block text-xs text-on-surface-soft">{eventText(event, date)}</span>
              </span>
              <span className="shrink-0 text-right">
                <Money amountMinor={event.amountMinor} currency={currency} signed tone={event.amountMinor > 0 ? "positive" : "neutral"} options={plainAmount(event.amountMinor)} className="block text-sm font-semibold" />
                {event.leavesMinor === null ? null : <span className={`block text-xs tabular-nums ${event.leavesMinor < 0 ? "text-negative" : "text-on-surface-soft"}`}>leaves {plainMoney(event.leavesMinor, currency)}</span>}
              </span>
            </li>
          ))}
        </ul>
      ) : <p className="text-sm text-on-surface-soft">No bills or expected money in these days. <Link href={"/bills" as Route} className="planLink">Add a bill</Link></p>}
    </PlanSection>
  );
}
