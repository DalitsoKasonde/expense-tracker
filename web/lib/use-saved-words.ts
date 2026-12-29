"use client";

import { useEffect, useRef, useState } from "react";
import { ApiRequestError } from "./api-error";
import { useApiCall } from "./client-api";
import type { Words } from "./plan-drafts";
import { notifyPlanningChanged } from "./planning-bus";
import { useAutosave } from "./use-autosave";

const agree = (fields: Words, saved: Words) => Object.entries(fields).every(([name, value]) => saved[name] === value);

/**
 * The words of something that is saved as it is typed.
 *
 * Every save says what the words were when typing began. If they have become
 * something else on another device the server refuses, and `conflict` holds what
 * is there until the person chooses.
 */
export function useSavedWords<T>({ draftId, path, record, wordsOf, adopt }: {
  draftId: string;
  path: string;
  record: T | null;
  wordsOf: (record: T) => Words;
  /** Shows an answer from the server. */
  adopt: (record: T) => void;
}) {
  const apiCall = useApiCall();
  const [conflict, setConflict] = useState<T | null>(null);
  const base = useRef<Words | null>(null);
  // Sent, but the answer never came, so it may or may not have been saved.
  const unanswered = useRef<Words | null>(null);

  async function save(fields: Words): Promise<void> {
    const before = base.current ?? {};
    const typedOver = Object.fromEntries(Object.keys(fields).filter((name) => name in before).map((name) => [name, before[name]]));
    let saved: T;
    try {
      saved = await apiCall<T>(path, { method: "PATCH", body: { ...fields, typedOver } });
    } catch (error) {
      if (!(error instanceof ApiRequestError) || error.status >= 500) unanswered.current = { ...before, ...fields };
      if (!(error instanceof ApiRequestError) || error.status !== 409) throw error;
      const theirs = await apiCall<T>(path, { keepCopy: false });
      const now = wordsOf(theirs);
      if (!agree(fields, now)) {
        if (unanswered.current && agree(now, unanswered.current)) {
          // The other device was this one, a moment ago.
          unanswered.current = null;
          base.current = now;
          return save(fields);
        }
        setConflict(theirs);
        throw error;
      }
      saved = theirs;
    }
    unanswered.current = null;
    base.current = wordsOf(saved);
    // Shown before the typed copy is let go, or the old words would flash back.
    adopt(saved);
    notifyPlanningChanged();
  }

  const typing = useAutosave(() => draftId, save, { extra: () => ({ base: base.current ?? undefined }), paused: conflict !== null });
  const { restore, flush, state } = typing;

  // While nothing is unsaved, typing starts from whatever is on screen.
  const words = record === null ? null : wordsOf(record);
  if (words && state === "saved") base.current = words;

  const loaded = record !== null;
  const restored = useRef(false);
  useEffect(() => {
    if (!loaded || restored.current) return;
    restored.current = true;
    const kept = restore();
    if (kept?.base) base.current = kept.base;
  }, [loaded, restore]);
  useEffect(() => { if (!conflict) void flush(); }, [conflict, flush]);

  return {
    ...typing,
    words: { ...words, ...typing.draft },
    conflict,
    keepMine: () => {
      if (conflict) base.current = wordsOf(conflict);
      typing.keep();
      setConflict(null);
    },
    keepTheirs: () => {
      typing.discard();
      if (conflict) adopt(conflict);
      setConflict(null);
    },
  };
}
