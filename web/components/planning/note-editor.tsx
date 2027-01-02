"use client";

import Link from "next/link";
import type { Route } from "next";
import { useCallback, useEffect, useRef, useState } from "react";
import { PinIcon } from "@/components/nav-icons";
import { GrowingTextarea } from "@/components/planning/growing-textarea";
import { NoteConflict } from "@/components/planning/note-conflict";
import { PlanAlert } from "@/components/planning/plan-page";
import { ProjectSelect } from "@/components/planning/project-select";
import { AreaChoice } from "@/components/planning/segmented";
import { SaveState } from "@/components/planning/save-state";
import { AsyncErrorState, buttonClass, ConfirmationDialog, EmptyState, LoadingSkeleton } from "@/components/ui";
import { ApiRequestError, isApiNotFound } from "@/lib/api-error";
import { useApiCall } from "@/lib/client-api";
import { newIdempotencyKey } from "@/lib/idempotency";
import { NEW_NOTE, writeDraft } from "@/lib/plan-drafts";
import { notifyPlanningChanged } from "@/lib/planning-bus";
import { whenSaved, type Area, type Note } from "@/lib/planning";
import { newArea } from "@/lib/space";
import { useAutosave } from "@/lib/use-autosave";
import { usePlan, usePlanChange } from "@/lib/use-planning";

type Words = { title: string; body: string };
type Filed = { projectId: string; area?: Area };
const sameWords = (a: Words, b: Words) => a.title === b.title && a.body === b.body;
const blankNote = (projectId: string): Note => ({ id: "", projectId: projectId || null, projectName: null, title: "", body: "", pinned: false, version: 0, updatedAt: "" });

// Personal is what the server takes it for when nothing is said.
const filedAs = (note: Note): Filed => ({ projectId: note.projectId ?? "", ...(note.area === "work" ? { area: note.area } : {}) });

/**
 * One note, saved as it is typed.
 *
 * Every save names the version it started from, so a note also open on another
 * device is never overwritten: the server refuses, and the person chooses.
 */
export function NoteEditor({ id, newKey = "", projectId = "", onCreated, onDeleted }: {
  /** Null for a note that has not been written yet, which `newKey` then names. */
  id: string | null;
  newKey?: string;
  projectId?: string;
  onCreated: (id: string) => void;
  onDeleted: () => void;
}) {
  const apiCall = useApiCall();
  const loaded = usePlan<Note>(id ? `/v1/notes/${id}` : null);
  const [note, setNote] = useState<Note | null>(id ? null : blankNote(projectId));
  const [conflict, setConflict] = useState<Note | null>(null);
  const [deleting, setDeleting] = useState(false);
  const filing = usePlanChange();
  const copying = usePlanChange();
  const removal = usePlanChange();
  // Like a new note's first save: repeated as it was until it is answered.
  const copy = useRef<{ key: string; body: Words & Filed } | null>(null);

  // What the next save needs, read when it runs and not when it was typed.
  const saved = useRef<Note | null>(note);
  saved.current = note;
  const version = useRef(0);
  const noteId = useRef(id ?? "");
  const key = useRef(newKey);
  // The first save of a new note, repeated word for word until it is answered:
  // that is how the server knows a lost answer from a second note.
  const first = useRef<(Words & Filed) | null>(null);
  // Sent, but the answer never came, so it may or may not have been saved.
  const unanswered = useRef<Words | null>(null);

  const adopt = useCallback((next: Note) => {
    version.current = next.version;
    noteId.current = next.id;
    saved.current = next;
    setNote(next);
  }, []);

  async function update(words: Words, fields: Record<string, string>) {
    try {
      adopt(await apiCall<Note>(`/v1/notes/${noteId.current}`, { method: "PATCH", body: { ...fields, version: version.current } }));
      unanswered.current = null;
    } catch (error) {
      if (!(error instanceof ApiRequestError) || error.status >= 500) unanswered.current = words;
      if (!(error instanceof ApiRequestError) || error.status !== 409) throw error;
      const theirs = await apiCall<Note>(`/v1/notes/${noteId.current}`, { keepCopy: false });
      // The other device was this one: the save worked and its answer was lost.
      if (sameWords(theirs, words)) return adopt(theirs);
      if (unanswered.current && sameWords(theirs, unanswered.current)) {
        unanswered.current = null;
        adopt(theirs);
        return update(words, fields);
      }
      setConflict(theirs);
      throw error;
    }
  }

  async function file(body: { pinned?: boolean; projectId?: string; area?: Area }) {
    const answer = await filing.change<Note>(`/v1/notes/${noteId.current}`, { method: "PATCH", body });
    // Only what was asked for: the words may be newer than the ones on screen.
    if (answer.saved) setNote((now) => now && { ...now, pinned: answer.result.pinned, projectId: answer.result.projectId, projectName: answer.result.projectName, area: answer.result.area });
  }

  async function save(fields: Record<string, string>) {
    const base = saved.current!;
    const words = { title: fields.title ?? base.title, body: fields.body ?? base.body };
    if (noteId.current) {
      await update(words, fields);
    } else {
      // Typed and rubbed out again: there is nothing to keep.
      if (!words.title.trim() && !words.body.trim()) return;
      first.current ??= { ...words, ...filedAs(base) };
      typing.keep();
      let created: Note;
      try {
        created = await apiCall<Note>("/v1/notes", {
          method: "POST", body: first.current, headers: { "X-Idempotency-Key": key.current },
        });
      } catch (error) {
        // Refused, so nothing was saved and the next try may say something else.
        // Not signed in, too many tries and still busy say nothing about an earlier one.
        if (error instanceof ApiRequestError && error.status < 500 && ![401, 429].includes(error.status)) first.current = null;
        if (error instanceof ApiRequestError && error.status === 409) {
          // The key belongs to a note that said something else, so this is another one.
          writeDraft(`${NEW_NOTE}${key.current}`, null);
          key.current = newIdempotencyKey();
          typing.keep();
          return save(fields);
        }
        throw error;
      }
      const sent = first.current;
      const filed = filedAs(saved.current!);
      adopt(created);
      // The first save made version 1. If the answer was a long time coming,
      // another device may have written over it since.
      if (!sameWords(created, sent)) version.current = 1;
      // From here on, what is unsaved is kept under the note's own name.
      typing.keep();
      writeDraft(`${NEW_NOTE}${key.current}`, null);
      if (!sameWords(created, words)) await update(words, words);
      // Filed somewhere else while the first save was on its way.
      if (filed.projectId !== sent.projectId || filed.area !== sent.area) await file({ projectId: filed.projectId, area: filed.area ?? "personal" });
      announce();
    }
    notifyPlanningChanged();
  }

  const isNew = !note?.id;
  const typing = useAutosave(() => (noteId.current ? `note:${noteId.current}` : `${NEW_NOTE}${key.current}`), save, {
    extra: () => (noteId.current ? { version: version.current } : { first: first.current ?? undefined, projectId: saved.current?.projectId ?? "", area: saved.current?.area }),
    paused: conflict !== null,
  });
  const { restore, flush, state } = typing;

  // The server's copy, whenever a newer one arrives and nothing here is unsaved.
  // With unsaved words the version is left alone, so that saving them finds out.
  useEffect(() => {
    const next = loaded.data;
    if (!next) return;
    const now = saved.current;
    if (!now) {
      adopt(next);
      version.current = restore()?.version ?? next.version;
    } else if (next.version > version.current ? state === "saved" : next.version === version.current) {
      adopt(next);
    }
  }, [adopt, loaded.data, restore, state]);
  useEffect(() => {
    const kept = id ? null : restore();
    if (id) return;
    // Read here and not while drawing, as the server does not know which space this is.
    const area = kept ? kept.area ?? "personal" : newArea();
    setNote((now) => now && { ...now, area: now.area ?? area, projectId: kept?.projectId || now.projectId });
    if (kept) first.current = kept.first ?? null;
  }, [id, restore]);

  // Giving the page the new note's address must not undo a move to another page,
  // which can be under way before this one has gone.
  const article = useRef<HTMLElement>(null);
  const leaving = useRef(false);
  useEffect(() => {
    leaving.current = false;
    const onClick = (event: MouseEvent) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey) return;
      if ((event.target as Element | null)?.closest?.("a[href]") && !article.current?.contains(event.target as Node)) leaving.current = true;
    };
    const onBack = () => { leaving.current = true; };
    document.addEventListener("click", onClick, true);
    window.addEventListener("popstate", onBack);
    return () => {
      leaving.current = true;
      document.removeEventListener("click", onClick, true);
      window.removeEventListener("popstate", onBack);
    };
  }, []);
  function announce() {
    if (!leaving.current) onCreated(noteId.current);
  }
  useEffect(() => { if (!conflict) void flush(); }, [conflict, flush]);

  if (!note) {
    if (!loaded.error) return <LoadingSkeleton className="h-96" />;
    return isApiNotFound(loaded.error)
      ? <EmptyState title="This note no longer exists" description="It may have been deleted on another device." action={<Link href={"/notes" as Route} className={buttonClass({ variant: "ghost" })}>See your notes</Link>} />
      : <AsyncErrorState title="We couldn't load this note" description="It is safe. Check your connection and try again." onRetry={() => void loaded.reload()} />;
  }

  const mine = { title: typing.draft.title ?? note.title, body: typing.draft.body ?? note.body };

  return (
    <article className="noteEditor" ref={article}>
      {conflict ? (
        <NoteConflict
          mine={mine}
          theirs={conflict}
          busy={copying.saving}
          error={copying.error}
          onKeepBoth={async () => {
            const title = mine.title.trim() ? `${mine.title.trim().slice(0, 290)} (copy)` : "";
            const words = { title, body: mine.body };
            copy.current ??= { key: newIdempotencyKey(), body: { ...words, ...filedAs(note) } };
            const sent = copy.current;
            const made = await copying.change<Note>("/v1/notes", { method: "POST", ...sent });
            // Refused, so there is no copy yet and the next try may say something else.
            if (!made.saved && made.refused) copy.current = null;
            if (!made.saved) return;
            if (!sameWords(sent.body, words)) {
              const { saved: caughtUp } = await copying.change(`/v1/notes/${made.result.id}`, { method: "PATCH", body: { ...words, version: made.result.version } });
              if (!caughtUp) return;
            }
            copy.current = null;
            typing.discard();
            adopt(conflict);
            setConflict(null);
          }}
          onUseMine={() => {
            copy.current = null;
            typing.edit(mine);
            version.current = conflict.version;
            setConflict(null);
          }}
          onUseTheirs={() => {
            copy.current = null;
            typing.discard();
            adopt(conflict);
            setConflict(null);
          }}
        />
      ) : null}
      <div className="flex items-start gap-3">
        <GrowingTextarea aria-label="Title" placeholder="Title" className="titleField" maxLength={300} value={mine.title} readOnly={copying.saving}
          onChange={(event) => typing.edit({ title: event.target.value.replace(/\n+/g, " ") })}
          onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
          onBlur={() => void flush()} />
        {isNew ? null : (
          <button type="button" className="todayToggle" aria-pressed={note.pinned} aria-label="Pin this note" title={note.pinned ? "Pinned. Take it down" : "Pin to the top"} onClick={() => void file({ pinned: !note.pinned })}>
            <PinIcon aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <ProjectSelect label="Project" className="noteProject" value={note.projectId ?? ""} name={note.projectName}
          onChange={(next) => {
            if (!isNew) return void file({ projectId: next });
            saved.current = { ...note, projectId: next || null };
            setNote(saved.current);
            typing.keep();
          }} />
        {note.projectId ? null : (
          <AreaChoice value={note.area ?? "personal"} onChange={(area) => {
            if (!isNew) return void file({ area });
            saved.current = { ...note, area };
            setNote(saved.current);
            typing.keep();
          }} />
        )}
        {conflict ? <p className="text-xs text-on-surface-soft">Not saved yet</p> : (
          <SaveState state={state} error={typing.error} saved={isNew ? "Saved as you type" : `Saved ${whenSaved(note.updatedAt).replace(/^(Today|Yesterday)/, (day) => day.toLowerCase())}`} onRetry={() => void flush()} />
        )}
      </div>
      <PlanAlert message={filing.error} />
      <GrowingTextarea aria-label="Note" placeholder="Write something" className="noteBody" maxLength={100_000} value={mine.body} readOnly={copying.saving}
        onChange={(event) => typing.edit({ body: event.target.value })} onBlur={() => void flush()} />
      {isNew ? null : <button type="button" className="planLink is-danger justify-self-start" onClick={() => setDeleting(true)}>Delete note</button>}
      <ConfirmationDialog
        open={deleting}
        title="Delete this note?"
        description="This cannot be undone."
        confirmLabel="Delete note"
        destructive
        pending={removal.saving}
        error={removal.error}
        onClose={() => setDeleting(false)}
        onConfirm={async () => {
          const { saved: gone } = await removal.change(`/v1/notes/${note.id}`, { method: "DELETE", quiet: true });
          if (!gone) return;
          typing.discard();
          onDeleted();
          notifyPlanningChanged();
        }}
      />
    </article>
  );
}
