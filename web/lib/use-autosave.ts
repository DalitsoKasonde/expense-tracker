"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { readDraft, writeDraft } from "./plan-drafts";

const PAUSE_MS = 700;

export type AutosaveState = "saved" | "saving" | "waiting" | "failed";
type Fields = Record<string, string>;

/**
 * Saves words as they are typed, one request at a time.
 *
 * `save` gets the fields changed since the last save that worked. A second
 * request waits for the first, because a note's next edit has to name the
 * version the last one made. What has not been saved is kept on the device under
 * `draftId` until it is.
 */
export function useAutosave(draftId: () => string, save: (fields: Fields) => Promise<void>, { version, paused = false }: { version?: () => number | undefined; paused?: boolean } = {}) {
  const [draft, setDraft] = useState<Fields>({});
  const [state, setState] = useState<AutosaveState>("saved");
  const [error, setError] = useState<unknown>(null);
  const unsaved = useRef<Fields>({});
  const running = useRef(false);
  const timer = useRef<number | undefined>(undefined);
  const mounted = useRef(true);
  const now = useRef({ draftId, save, version, paused });
  now.current = { draftId, save, version, paused };

  const keep = useCallback(() => {
    const { draftId: id, version: from } = now.current;
    writeDraft(id(), Object.keys(unsaved.current).length ? { fields: unsaved.current, version: from?.() } : null);
  }, []);

  const flush = useCallback(async () => {
    window.clearTimeout(timer.current);
    if (running.current || now.current.paused || !Object.keys(unsaved.current).length) return;
    running.current = true;
    if (mounted.current) setState("saving");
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
      running.current = false;
    }
  }, [keep]);

  const edit = useCallback((fields: Fields) => {
    unsaved.current = { ...unsaved.current, ...fields };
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

  /** Picks up what an earlier visit could not save. Returns the version it was typed over. */
  const restore = useCallback(() => {
    const kept = readDraft(now.current.draftId());
    if (!kept || Object.keys(unsaved.current).length) return null;
    unsaved.current = { ...kept.fields };
    setDraft(kept.fields);
    setState("waiting");
    timer.current = window.setTimeout(() => void flush(), 0);
    return kept.version ?? null;
  }, [flush]);

  useEffect(() => {
    mounted.current = true;
    const onHide = () => { if (document.visibilityState === "hidden") void flush(); };
    const onOnline = () => void flush();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("online", onOnline);
    return () => {
      mounted.current = false;
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("online", onOnline);
      void flush();
    };
  }, [flush]);

  return { draft, state, error, edit, flush, discard, restore };
}
