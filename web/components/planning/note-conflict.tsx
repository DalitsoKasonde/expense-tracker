"use client";

import { Button } from "@/components/ui";
import { changedPart, clockTime } from "@/lib/planning";

const words = (note: { title: string; body: string }) => [note.title, note.body].filter(Boolean).join("\n");

/** Both versions of something written in two places, and what to do about it. */
export function NoteConflict({ what = "note", mine, theirs, busy, error, onKeepBoth, onUseMine, onUseTheirs }: {
  what?: "note" | "task" | "goal" | "weekly review";
  mine: { title: string; body: string };
  theirs: { title: string; body: string; updatedAt: string | null };
  busy?: boolean;
  error?: string;
  /** Only a note can become two. */
  onKeepBoth?: () => void;
  onUseMine: () => void;
  onUseTheirs: () => void;
}) {
  const versions = [
    { name: "This device", ...changedPart(words(mine), words(theirs)) },
    { name: theirs.updatedAt ? `Other device, ${clockTime(new Date(theirs.updatedAt))}` : "Other device", ...changedPart(words(theirs), words(mine)) },
  ];
  return (
    <section role="alertdialog" aria-label="Changed on another device" className="noteConflict">
      <h2 className="planHeading">Changed on another device</h2>
      <p className="text-sm">This {what} was saved somewhere else while you were editing it here. Both versions are safe.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {versions.map((version) => (
          <div key={version.name} className="card conflictVersion min-w-0">
            <h3 className="text-xs font-semibold text-on-surface">{version.name}</h3>
            <p className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap break-words text-sm text-on-surface-soft">
              {version.before}<mark>{version.changed}</mark>{version.after}
            </p>
          </div>
        ))}
      </div>
      {error ? <p role="alert" className="text-sm font-semibold text-negative">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        {onKeepBoth ? <Button disabled={busy} onClick={onKeepBoth}>Keep both</Button> : null}
        <Button variant={onKeepBoth ? "ghost" : "primary"} disabled={busy} onClick={onUseMine}>Use this device&apos;s</Button>
        <Button variant="ghost" disabled={busy} onClick={onUseTheirs}>Use the other one</Button>
      </div>
    </section>
  );
}
