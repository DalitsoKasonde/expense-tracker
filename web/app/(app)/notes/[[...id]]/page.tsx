"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AddIcon, NotesIcon, PinIcon } from "@/components/nav-icons";
import { NoteEditor } from "@/components/planning/note-editor";
import { PlanPage, PlanSkeleton } from "@/components/planning/plan-page";
import { SpaceChips } from "@/components/planning/segmented";
import { AsyncErrorState, Button, Input } from "@/components/ui";
import { newIdempotencyKey } from "@/lib/idempotency";
import { allDrafts, isDraftHeld, NEW_NOTE, onDraftsChanged } from "@/lib/plan-drafts";
import { noteName, whenSaved, type NoteSummary } from "@/lib/planning";
import { useSpace } from "@/lib/space";
import { usePlan } from "@/lib/use-planning";

const STEP = 100;
const WIDE = "(min-width: 900px)";

/**
 * The list of notes and the one that is open.
 *
 * One page for /notes, /notes/new and /notes/<id>, so that the first save of a
 * new note can give it its address without taking the keyboard away mid-word.
 */
export default function NotesPage() {
  const router = useRouter();
  const open = (usePathname() ?? "").split("/")[2] ?? null;
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(STEP);
  const [space] = useSpace();
  const { data, error, loading, reload } = usePlan<{ notes: NoteSummary[]; hasMore: boolean }>(
    `/v1/notes?limit=${limit}${space === "all" ? "" : `&area=${space}`}${search ? `&q=${encodeURIComponent(search)}` : ""}`,
    { keepPrevious: true, keepCopy: !search },
  );
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(typed.trim().slice(0, 200)), 250);
    return () => window.clearTimeout(timer);
  }, [typed]);

  // Each new note is a form of its own, and keeps it once it has an address.
  // Its key is in the address, so that coming back finds the same one.
  const [freshKey] = useState(newIdempotencyKey);
  const asked = useSearchParams();
  const newKey = asked?.get("draft") || freshKey;
  const project = asked?.get("project") ?? "";
  const waiting = useWaitingNotes();
  const created = useRef<{ id: string; form: string } | null>(null);
  const form = open === "new" ? `new-${newKey}` : created.current?.id === open ? created.current?.form : open;

  // There is room for a note beside the list, so one is open from the start. It
  // is chosen once: the list reorders as notes are saved, and the note being
  // read must not change with it.
  const [beside, setBeside] = useState<string | null>(null);
  // The list can still hold a note that was deleted a moment ago.
  const [deleted, setDeleted] = useState<string | null>(null);
  const firstId = data?.notes.find((note) => note.id !== deleted)?.id;
  useEffect(() => {
    if (!open && !beside && firstId && window.matchMedia(WIDE).matches) setBeside(firstId);
  }, [open, beside, firstId]);
  const shown = open ?? beside;

  const pinned = data?.notes.filter((note) => note.pinned) ?? [];
  const others = data?.notes.filter((note) => !note.pinned) ?? [];
  const empty = data && !data.notes.length && !search && space === "all" && !waiting.length;

  function startNote(key = newIdempotencyKey()) {
    // Not a page to fetch: it is this one, and it has to open without a connection.
    window.history.pushState(null, "", `/notes/new?draft=${encodeURIComponent(key)}`);
  }

  return (
    <PlanPage title="Notes" action={<Button variant="ghost" onClick={() => startNote()}><AddIcon className="size-4" aria-hidden="true" />New note</Button>}>
      {loading ? <PlanSkeleton /> : null}
      {error ? <AsyncErrorState title="We couldn't load your notes" description="They are safe. Check your connection and try again." onRetry={() => void reload()} /> : null}
      {empty && !shown ? (
        <div className="planEmpty">
          <NotesIcon aria-hidden="true" />
          <h2 className="planHeading">No notes yet</h2>
          <p>Write down anything worth finding again. A note can belong to a project, or to nothing.</p>
          <Button onClick={() => startNote()}>Write a note</Button>
        </div>
      ) : null}
      <div className={`noteColumns${open ? " has-open" : ""}`}>
        {data && !empty ? (
          <div className="noteList">
            <SpaceChips label="Show notes" />
            <Input type="search" aria-label="Search notes" placeholder="Search notes" value={typed} onChange={(event) => setTyped(event.target.value)} />
            {search && !data.notes.length ? <p className="text-sm text-on-surface-soft">Nothing found for &ldquo;{search}&rdquo;{space === "all" ? "" : ` in ${space}`}.</p> : null}
            {!search && !data.notes.length && space !== "all" ? <p className="text-sm text-on-surface-soft">No {space} notes.</p> : null}
            {waiting.length ? (
              <section aria-label="Not saved yet" className="grid grid-cols-1 gap-2">
                <h2 className="planHeading">Not saved yet</h2>
                <ul className="card noteCards">
                  {waiting.map(({ key, name }) => (
                    <li key={key}>
                      <button type="button" onClick={() => startNote(key)}>
                        <span className="block truncate font-semibold text-on-surface">{name}</span>
                        <span className="block">On this device only</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
            <NoteGroup name="Pinned" notes={pinned} open={shown} />
            <NoteGroup name="Notes" notes={others} open={shown} />
            {data.hasMore && limit < 500 ? <Button variant="ghost" onClick={() => setLimit((now) => Math.min(500, now + STEP))}>Show more</Button> : null}
            {data.hasMore && limit >= 500 ? <p className="text-sm text-on-surface-soft">Older notes can be found by searching.</p> : null}
          </div>
        ) : null}
        {shown ? (
          <NoteEditor
            key={open ? form : beside}
            id={shown === "new" ? null : shown}
            newKey={newKey}
            projectId={open === "new" ? project : ""}
            onCreated={(id) => {
              created.current = { id, form: `new-${newKey}` };
              window.history.replaceState(null, "", `/notes/${id}`);
            }}
            onDeleted={() => {
              setDeleted(shown);
              setBeside(null);
              router.replace("/notes" as Route);
            }}
          />
        ) : null}
      </div>
    </PlanPage>
  );
}

/** New notes written on this device that the server has not had yet, but for the one that is open. */
function useWaitingNotes() {
  const [notes, setNotes] = useState<Array<{ key: string; name: string }>>([]);
  useEffect(() => {
    const look = () => {
      const found = Object.entries(allDrafts()).filter(([id]) => id.startsWith(NEW_NOTE) && !isDraftHeld(id)).map(([id, { fields }]) => ({
        key: id.slice(NEW_NOTE.length), name: noteName({ title: fields.title ?? "", preview: fields.body ?? "" }),
      }));
      // Typing in any note comes through here; only a different list is news.
      setNotes((now) => (JSON.stringify(now) === JSON.stringify(found) ? now : found));
    };
    look();
    return onDraftsChanged(look);
  }, []);
  return notes;
}

function NoteGroup({ name, notes, open }: { name: string; notes: NoteSummary[]; open: string | null }) {
  if (!notes.length) return null;
  return (
    <section aria-label={name} className="grid grid-cols-1 gap-2">
      <h2 className="planHeading">{name}</h2>
      <ul className="card noteCards">
        {notes.map((note) => (
          <li key={note.id}>
            <Link href={`/notes/${note.id}` as Route} className={note.id === open ? "is-open" : undefined} aria-current={note.id === open ? "true" : undefined}>
              <span className="flex items-center justify-between gap-2">
                <span className="truncate font-semibold text-on-surface">{noteName(note)}</span>
                {note.pinned ? <PinIcon className="size-4 shrink-0 text-accent" aria-label="Pinned" /> : null}
              </span>
              {note.title && note.preview ? <span className="block truncate">{note.preview}</span> : null}
              <span className="block truncate">{[whenSaved(note.updatedAt), note.projectName].filter(Boolean).join(", ")}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
