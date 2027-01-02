import { useCallback, useSyncExternalStore } from "react";
import { personalKey } from "./device-user";
import type { Area } from "./planning";

/**
 * Whether the person is looking at everything, or only at personal or work things.
 *
 * One choice for Today, Projects, Tasks and Notes: someone at work wants all
 * four to agree. It stays on the device, so a work computer can show work while
 * the phone at home shows the rest.
 */
export type Space = "all" | Area;

const EVENT_NAME = "expense-tracker:space-changed";
// Used when nothing can be stored, so that the choice still works until the app closes.
let unsaved: Space = "all";

export function currentSpace(): Space {
  const key = personalKey("expenses.space");
  if (!key) return unsaved;
  try {
    const kept = window.localStorage.getItem(key);
    return kept === "work" || kept === "personal" ? kept : "all";
  } catch {
    return unsaved;
  }
}

export function setSpace(space: Space) {
  unsaved = space;
  const key = personalKey("expenses.space");
  try {
    if (key) window.localStorage.setItem(key, space);
  } catch {
    // Full or blocked.
  }
  window.dispatchEvent(new Event(EVENT_NAME));
}

/** What something new belongs to, unless the person says otherwise. */
export const newArea = (space: Space = currentSpace()): Area => (space === "work" ? "work" : "personal");

function subscribe(listener: () => void) {
  window.addEventListener(EVENT_NAME, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(EVENT_NAME, listener);
    window.removeEventListener("storage", listener);
  };
}

export function useSpace() {
  const space = useSyncExternalStore<Space>(subscribe, currentSpace, () => "all");
  return [space, useCallback((next: Space) => setSpace(next), [])] as const;
}
