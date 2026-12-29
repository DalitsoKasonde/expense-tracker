"use client";

import Link from "next/link";
import type { Route } from "next";
import { useCallback, useEffect, useRef, useState } from "react";
import { PinIcon } from "@/components/nav-icons";
import { GrowingTextarea } from "@/components/planning/growing-textarea";
import { NoteConflict } from "@/components/planning/note-conflict";
import { PlanAlert } from "@/components/planning/plan-page";
import { ProjectSelect } from "@/components/planning/project-select";
import { SaveState } from "@/components/planning/save-state";
import { AsyncErrorState, buttonClass, ConfirmationDialog, EmptyState, LoadingSkeleton } from "@/components/ui";
import { ApiRequestError, isApiNotFound } from "@/lib/api-error";
import { useApiCall } from "@/lib/client-api";
import { newIdempotencyKey } from "@/lib/idempotency";
import { writeDraft } from "@/lib/plan-drafts";
import { notifyPlanningChanged } from "@/lib/planning-bus";
import { whenSaved, type Note } from "@/lib/planning";
import { useAutosave } from "@/lib/use-autosave";
import { usePlan, usePlanChange } from "@/lib/use-planning";

type Words = { title: string; body: string };
const sameWords = (a: Words, b: Words) => a.title === b.title && a.body === b.body;
const blankNote = (projectId: string): Note => ({ id: "", projectId: projectId || null, projectName: null, title: "", body: "", pinned: false, version: 0, updatedAt: "" });

/**
 * One note, saved as it is typed.
 *
 * Every save names the version it started from, so a note also open on another
 * device is never overwritten: the server refuses, and the person chooses.
 */
export function NoteEditor({ id, projectId = "", onCreated, onDeleted }: {
  /** Null for a note that has not been written yet. */
  id: string | null;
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
  const copyKey = useRef(newIdempotencyKey());

  // What the next save needs, read when it runs and not when it was typed.
  const saved = useRef<Note | null>(note);
  saved.current = note;
  const version = useRef(0);
  const noteId = useRef(id ?? "");
  // The first save of a new note, repeated word for word until it is answered:
  // that is how the server knows a lost answer from a second note.
  const first = useRef<{ key: string; words: Words } | null>(null);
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
      if (!(error instanceof ApiRequestError)) unanswered.current = words;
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

  async function save(fields: Record<string, string>) {
    const base = saved.current!;
    const words = { title: fields.title ?? base.title, body: fields.body ?? base.body };
    if (noteId.current) {
      await update(words, fields);
    } else {
      // Typed and rubbed out again: there is nothing to keep.
      if (!words.title.trim() && !words.body.trim()) return;
      first.current ??= { key: newIdempotencyKey(), words };
      let created: Note;
      try {
        created = await apiCall<Note>("/v1/notes", {
          method: "POST", body: { ...first.current.words, projectId: base.projectId ?? "" }, headers: { "X-Idempotency-Key": first.current.key },
        });
      } catch (error) {
        // Refused, so nothing was saved and the next try may say something else.
        if (error instanceof ApiRequestError && error.status < 500) first.current = null;
        throw error;
      }
      // From here on, what is unsaved is kept under the note's own name.
      writeDraft("note:new", null);
      adopt(created);
      onCreated(created.id);
      if (!sameWords(created, words)) await update(words, words);
    }
    notifyPlanningChanged();
  }

  const isNew = !note?.id;
  const typing = useAutosave(() => `note:${noteId.current || "new"}`, save, { version: () => version.current, paused: conflict !== null });
  const { restore, flush, state } = typing;

  // The server's copy, whenever a newer one arrives and nothing here is unsaved.
  // With unsaved words the version is left alone, so that saving them finds out.
  useEffect(() => {
    const next = loaded.data;
    if (!next) return;
    const now = saved.current;
    if (!now) {
      adopt(next);
      const typedOver = restore();
      if (typedOver !== null) version.current = typedOver;
    } else if (next.version > version.current ? state === "saved" : next.version === version.current) {
      adopt(next);
    }
  }, [adopt, loaded.data, restore, state]);
  useEffect(() => { if (!id) restore(); }, [id, restore]);
  useEffect(() => { if (!conflict) void flush(); }, [conflict, flush]);

  if (!note) {
    if (!loaded.error) return <LoadingSkeleton className="h-96" />;
    return isApiNotFound(loaded.error)
      ? <EmptyState title="This note no longer exists" description="It may have been deleted on another device." action={<Link href={"/notes" as Route} className={buttonClass({ variant: "ghost" })}>See your notes</Link>} />
      : <AsyncErrorState title="We couldn't load this note" description="It is safe. Check your connection and try again." onRetry={() => void loaded.reload()} />;
  }

  const mine = { title: typing.draft.title ?? note.title, body: typing.draft.body ?? note.body };
  const file = async (body: { pinned?: boolean; projectId?: string }) => {
    const answer = await filing.change<Note>(`/v1/notes/${note.id}`, { method: "PATCH", body });
    // Only what was asked for: the words may be newer than the ones on screen.
    if (answer.saved) setNote((now) => now && { ...now, pinned: answer.result.pinned, projectId: answer.result.projectId, projectName: answer.result.projectName });
  };

  return (
    <article className="noteEditor">
      {conflict ? (
        <NoteConflict
          mine={mine}
          theirs={conflict}
          busy={copying.saving}
          error={copying.error}
          onKeepBoth={async () => {
            const title = mine.title.trim() ? `${mine.title.trim().slice(0, 290)} (copy)` : "";
            const { saved: kept } = await copying.change("/v1/notes", { method: "POST", key: copyKey.current, body: { title, body: mine.body, projectId: note.projectId ?? "" } });
            if (!kept) return;
            copyKey.current = newIdempotencyKey();
            typing.discard();
            adopt(conflict);
            setConflict(null);
          }}
          onUseMine={() => {
            typing.edit(mine);
            version.current = conflict.version;
            setConflict(null);
          }}
          onUseTheirs={() => {
            typing.discard();
            adopt(conflict);
            setConflict(null);
          }}
        />
      ) : null}
      <div className="flex items-start gap-3">
        <GrowingTextarea aria-label="Title" placeholder="Title" className="titleField" maxLength={300} value={mine.title}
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
          onChange={(next) => (isNew ? setNote({ ...note, projectId: next || null }) : void file({ projectId: next }))} />
        {conflict ? <p className="text-xs text-on-surface-soft">Not saved yet</p> : (
          <SaveState state={state} error={typing.error} saved={isNew ? "Saved as you type" : `Saved ${whenSaved(note.updatedAt).replace(/^(Today|Yesterday)/, (day) => day.toLowerCase())}`} onRetry={() => void flush()} />
        )}
      </div>
      <PlanAlert message={filing.error} />
      <GrowingTextarea aria-label="Note" placeholder="Write something" className="noteBody" maxLength={100_000} value={mine.body}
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
