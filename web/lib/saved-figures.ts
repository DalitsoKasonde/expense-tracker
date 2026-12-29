import { useSyncExternalStore } from "react";

/**
 * Which of the figures on screen came from this device rather than the server.
 *
 * Tracked per request, not as one offline flag, because reconnecting does not
 * by itself refresh a page: a figure stays "saved" until its own request
 * succeeds or the person moves to another page.
 */
const savedAt = new Map<string, number>();
const listeners = new Set<() => void>();

function announce() {
  for (const listener of listeners) listener();
}

export function noteSavedFigures(path: string, timestamp: number) {
  savedAt.set(path, timestamp);
  announce();
}

export function noteLiveFigures(path: string) {
  if (savedAt.delete(path)) announce();
}

export function clearSavedFigures() {
  if (savedAt.size === 0) return;
  savedAt.clear();
  announce();
}

/** The oldest, because a page is only as current as its stalest figure. */
export function oldestSavedFigures(): number | null {
  return savedAt.size ? Math.min(...savedAt.values()) : null;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useOldestSavedFigures() {
  return useSyncExternalStore(subscribe, oldestSavedFigures, () => null);
}
