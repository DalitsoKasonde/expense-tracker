"use client";

import { useId, useState } from "react";
import { usePlan, usePlanningDay } from "@/lib/use-planning";

export type Reading = { title: string; reference: string; text: string[] };
export type DailyReadingsAnswer = {
  date: string;
  /** Whether this person asked for them, in Settings. */
  on: boolean;
  day: { date: string; name: string; readings: Reading[]; reflection?: { theme: string; text: string } } | null;
};

/** The Catholic readings of the day, for whoever turned them on. Everyone else sees nothing at all. */
export function DailyReadings() {
  const { data, reload } = usePlan<DailyReadingsAnswer>("/v1/readings");
  const today = usePlanningDay(data?.date, reload);
  // Not worth an error of its own: the rest of Today says when something is wrong.
  if (!data?.on) return null;
  return (
    <section className="card dailyReadings" aria-label="Readings of the day">
      {data.date !== today ? <Without>Today&apos;s readings show once you are connected.</Without>
        : data.day ? <Day key={data.day.date} day={data.day} />
          : <Without>There are no readings for this date yet.</Without>}
    </section>
  );
}

function Without({ children }: { children: React.ReactNode }) {
  return (
    <>
      <h2 className="planHeading">Readings of the day</h2>
      <p className="text-sm text-on-surface-soft">{children}</p>
    </>
  );
}

function Day({ day }: { day: NonNullable<DailyReadingsAnswer["day"]> }) {
  const [open, setOpen] = useState<number | null>(null);
  const panel = useId();
  const reading = open === null ? undefined : day.readings[open];
  return (
    <>
      <p className="text-xs font-semibold text-accent">{day.name}</p>
      {day.reflection ? (
        <>
          <h2 className="planHeading">{day.reflection.theme}</h2>
          <p className="text-sm text-on-surface-soft">{day.reflection.text}</p>
        </>
      ) : <h2 className="planHeading">Readings of the day</h2>}
      <div className="flex flex-wrap gap-2 pt-1">
        {day.readings.map(({ title, reference }, index) => (
          <button
            key={index}
            type="button"
            className="readingChoice"
            aria-expanded={open === index}
            aria-controls={open === index ? panel : undefined}
            onClick={() => setOpen(open === index ? null : index)}
          >
            {title}
            <span>{printed(reference)}</span>
          </button>
        ))}
      </div>
      {reading ? (
        <article id={panel} className="readingText" aria-label={`${reading.title}, ${printed(reading.reference)}`}>
          {reading.text.map((paragraph, index) => <p key={index}>{paragraph}</p>)}
          <p className="readingSource">World English Bible, so the words differ from those read at Mass. Whole verses are shown.</p>
        </article>
      ) : null}
      {/* The translation read at Mass may be linked to, but not copied here. */}
      <a className="planLink justify-self-start" href={massPage(day.date)} target="_blank" rel="noreferrer">
        Read the Mass wording on Universalis<span className="sr-only"> (opens another website)</span>
      </a>
      {/* Always there, because the theme is. */}
      {day.reflection ? <p className="readingSource">Theme written with AI for this app. It is not Church teaching.</p> : null}
    </>
  );
}

/** That day in the worldwide calendar, which is the one the readings follow. */
function massPage(date: string) {
  return `https://universalis.com/${date.replaceAll("-", "")}/mass.htm`;
}

function printed(reference: string) {
  return reference.replaceAll("-", "–");
}
