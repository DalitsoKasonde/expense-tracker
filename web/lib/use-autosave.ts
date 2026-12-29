"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { deviceUser } from "./device-user";
import { holdDraft, letGoOfDrafts, readDraft, writeDraft, type Draft, type Words } from "./plan-drafts";

const PAUSE_MS = 700;

export type AutosaveState = "saved" | "saving" | "waiting" | "failed";

/**
 * Saves words as they are typed, one request at a time.
 *
 * `save` gets the fields changed since the last save that worked. A second
 * request waits for the first, because a note's next edit has to name the
 * version the last one made. What has not been saved is kept on the device under
 * `draftId` until it is, with whatever `extra` says is needed to send it later.
 */
export function useAutosave(draftId: () => string, save: (fields: Words) => Promise<void>, { extra, paused = false }: { extra?: () => Partial<Draft>; paused?: boolean } = {}) {
  const [draft, setDraft] = useState<Words>({});
  const [state, setState] = useState<AutosaveState>("saved");
  const [error, setError] = useState<unknown>(null);
  const unsaved = useRef<Words>({});
  const typedAt = useRef(0);
  const running = useRef<Promise<void> | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const mounted = useRef(true);
  const editor = useRef({});
  const owner = useRef<string | null>(null);
  const now = useRef({ draftId, save, extra, paused });
  now.current = { draftId, save, extra, paused };

  /** Writes down what is unsaved, or crosses it out. */
  const keep = useCallback(() => {
    const { draftId: id, extra: more } = now.current;
    holdDraft(id(), editor.current);
    // A tab that slept while the device changed hands must not file this under the next person.
    owner.current ??= deviceUser();
    if (owner.current !== deviceUser()) return;
    writeDraft(id(), Object.keys(unsaved.current).length ? { ...more?.(), fields: unsaved.current, at: typedAt.current } : null);
  }, []);

  const flush = useCallback((): Promise<void> => {
    window.clearTimeout(timer.current);
    if (running.current) return running.current;
    if (now.current.paused || !Object.keys(unsaved.current).length) return Promise.resolve();
    if (mounted.current) setState("saving");
    running.current = (async () => {
      try {
        while (Object.keys(unsaved.current).length) {
          const sending = { ...unsaved.current };
          await now.current.save(sending);
          // Typed over while it was being sent, so still to be saved.
          unsaved.current = Object.fromEntries(Object.entries(unsaved.current).filter(([name, value]) => sending[name] !== value));
          keep();
          if (mounted.current) setDraft({ ...unsaved.current });
        }
        if (mounted.current) {
          setError(null);
          setState("saved");
        }
      } catch (caught) {
        if (mounted.current) {
          setState("failed");
          setError(caught);
        }
      } finally {
        running.current = null;
      }
    })();
    return running.current;
  }, [keep]);

  const edit = useCallback((fields: Words) => {
    unsaved.current = { ...unsaved.current, ...fields };
    typedAt.current = Date.now();
    setDraft({ ...unsaved.current });
    keep();
    setState((current) => (current === "saving" ? current : "waiting"));
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void flush(), PAUSE_MS);
  }, [flush, keep]);

  /** Lets go of what was typed, because something else has been chosen. */
  const discard = useCallback(() => {
    window.clearTimeout(timer.current);
    unsaved.current = {};
    keep();
    setDraft({});
    setState("saved");
    setError(null);
  }, [keep]);

  /** Picks up what an earlier visit could not save, and returns all that was kept with it. */
  const restore = useCallback((): Draft | null => {
    const kept = readDraft(now.current.draftId());
    if (!kept || Object.keys(unsaved.current).length) return null;
    unsaved.current = { ...kept.fields };
    typedAt.current = kept.at;
    setDraft(kept.fields);
    setState("waiting");
    timer.current = window.setTimeout(() => void flush(), 0);
    return kept;
  }, [flush]);

  useEffect(() => {
    mounted.current = true;
    const holder = editor.current;
    holdDraft(now.current.draftId(), holder);
    owner.current ??= deviceUser();
    const onHide = () => { if (document.visibilityState === "hidden") void flush(); };
    const onOnline = () => void flush();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("online", onOnline);
    return () => {
      mounted.current = false;
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("online", onOnline);
      // Let go only once this last try is over, or it would be sent twice.
      void flush().finally(() => { if (!mounted.current) letGoOfDrafts(holder); });
    };
  }, [flush]);

  return { draft, state, error, edit, flush, discard, restore, keep };
}
