import { useCallback, useSyncExternalStore } from "react";
import { personalKey } from "./device-user";

/**
 * What stands on Today without being asked for, besides the tasks chosen for
 * the day and anything that cannot wait. The rest is a tap away, under More:
 * a page that shows everything is one where nothing stands out.
 */
export const TODAY_PARTS = [
  { value: "habits", label: "Habits" },
  { value: "readings", label: "Readings of the day" },
  { value: "goals", label: "Goals" },
  { value: "week", label: "Weekly progress" },
  { value: "projects", label: "Active projects" },
  { value: "notes", label: "Recent notes" },
  { value: "money", label: "Money" },
] as const;
export type TodayPart = (typeof TODAY_PARTS)[number]["value"];

const AT_FIRST: TodayPart[] = ["habits"];
/** How many of the day's tasks are its main ones. */
export const MAIN_TASKS = 3;

const EVENT_NAME = "expense-tracker:today-top-changed";
let unsaved = "";

function kept(): string {
  try {
    const key = personalKey("expenses.todayTop");
    return key ? window.localStorage.getItem(key) ?? "" : unsaved;
  } catch {
    return unsaved;
  }
}

/** Names of parts, "none" for nothing at all, or empty when never chosen. */
export function topParts(text: string): TodayPart[] {
  if (!text) return AT_FIRST;
  const names = text.split(",");
  return TODAY_PARTS.map(({ value }) => value).filter((value) => names.includes(value));
}

function subscribe(listener: () => void) {
  window.addEventListener(EVENT_NAME, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(EVENT_NAME, listener);
    window.removeEventListener("storage", listener);
  };
}

export function useTodayTop() {
  const text = useSyncExternalStore(subscribe, kept, () => "");
  const keep = useCallback((parts: TodayPart[]) => {
    unsaved = parts.join(",") || "none";
    try {
      const key = personalKey("expenses.todayTop");
      if (key) window.localStorage.setItem(key, unsaved);
    } catch {
      // Full or blocked.
    }
    window.dispatchEvent(new Event(EVENT_NAME));
  }, []);
  return [topParts(text), keep] as const;
}
