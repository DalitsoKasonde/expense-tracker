"use client";

import Link from "next/link";
import type { Route } from "next";
import { GrowingTextarea } from "@/components/planning/growing-textarea";
import { NoteConflict } from "@/components/planning/note-conflict";
import { SaveState } from "@/components/planning/save-state";
import { Field, LoadingSkeleton } from "@/components/ui";
import { addDays, dayAndMonth, mondayOf, type WeekReview } from "@/lib/planning";
import { usePlan } from "@/lib/use-planning";
import { useSavedWords } from "@/lib/use-saved-words";

/** What the person makes of a week, this one or one they go back to. */
export function WeekWords({ monday, today }: { monday: string; today: string }) {
  const path = `/v1/weeks/${monday}`;
  const { data, error, reload, replace } = usePlan<WeekReview>(path);
  const words = useSavedWords<WeekReview>({ draftId: `week:${monday}`, path, record: data, wordsOf: ({ review }) => ({ review }), adopt: replace });
  const thisWeek = mondayOf(today);
  const link = (week: string) => (week === thisWeek ? "/week" : `/week?of=${week}`) as Route;

  return (
    <section aria-label="Your words about the week" className="grid grid-cols-1 content-start gap-2">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-semibold text-on-surface">{monday === thisWeek ? "This week" : `Week of ${dayAndMonth(monday)}`}</h2>
        <span className="flex gap-4">
          <Link href={link(addDays(monday, -7))} scroll={false} className="planLink">Week before</Link>
          {monday < thisWeek ? <Link href={link(addDays(monday, 7))} scroll={false} className="planLink">Week after</Link> : null}
        </span>
      </div>
      {words.conflict ? (
        <NoteConflict what="weekly review" mine={{ title: "", body: words.words.review }} theirs={{ title: "", body: words.conflict.review, updatedAt: words.conflict.updatedAt }} onUseMine={words.keepMine} onUseTheirs={words.keepTheirs} />
      ) : null}
      {data ? (
        <>
          <Field label="What went well, and what will you change?">
            {(props) => (
              <GrowingTextarea {...props} className="weekReview" placeholder={monday === thisWeek ? "A few honest lines about this week" : "Nothing written about this week"} maxLength={5000}
                value={words.words.review} onChange={(event) => words.edit({ review: event.target.value })} onBlur={() => void words.flush()} />
            )}
          </Field>
          {words.conflict ? <p className="text-xs text-on-surface-soft">Not saved yet</p> : <SaveState state={words.state} error={words.error} saved={words.words.review ? "Saved" : ""} onRetry={() => void words.flush()} />}
        </>
      ) : error ? (
        <p className="text-sm text-on-surface-soft">What you wrote could not be loaded. <button type="button" className="planLink" onClick={() => void reload()}>Try again</button></p>
      ) : <LoadingSkeleton className="h-28" />}
    </section>
  );
}
