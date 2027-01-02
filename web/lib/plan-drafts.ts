import { personalKey } from "./device-user";
import type { Area } from "./planning";

/**
 * Words typed into a task, goal, note or weekly review that the server does not have yet.
 *
 * Kept on the device so closing the app without a connection does not lose
 * them, filed under the person like every other unfinished form, and dropped as
 * soon as they are saved. An open editor sends its own; `send-drafts` sends the
 * rest.
 *
 * Named "task:<id>", "goal:<id>", "note:<id>", "week:<its Monday>", or
 * "note:new:<key>" for a note that has not been saved once. The key is what the server knows that note by until it has an
 * id, so sending it again cannot make a second one.
 */
export type Words = Record<string, string>;
export type Draft = {
  fields: Words;
  /** When it was last typed in. */
  at: number;
  /** A note's version, or the words of anything else, when the typing began. */
  version?: number;
  base?: Words;
  /** What a new note's first save said, which has to be repeated word for word. */
  first?: { title: string; body: string; projectId: string; area?: Area };
  projectId?: string;
  area?: Area;
  /** Another device's edit is in the way, or the server refused it: only the person can say. */
  stuck?: boolean;
};

export const NEW_NOTE = "note:new:";
const EVENT_NAME = "expense-tracker:drafts-changed";

export function allDrafts(): Record<string, Draft> {
  const key = personalKey("expenses.planDrafts");
  if (!key) return {};
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, Draft>) : {};
  } catch {
    return {};
  }
}

export function readDraft(id: string): Draft | null {
  const draft = allDrafts()[id];
  return draft && typeof draft.fields === "object" ? draft : null;
}

export function writeDraft(id: string, draft: Draft | null) {
  const key = personalKey("expenses.planDrafts");
  if (!key) return;
  const drafts = allDrafts();
  if (!draft && !(id in drafts)) return;
  if (draft) drafts[id] = draft;
  else delete drafts[id];
  try {
    if (Object.keys(drafts).length) window.localStorage.setItem(key, JSON.stringify(drafts));
    else window.localStorage.removeItem(key);
  } catch {
    // Storage is full or blocked. The words are still on screen.
  }
  window.dispatchEvent(new Event(EVENT_NAME));
}

/** Calls back whenever a draft is kept, crossed out, opened or left, in this tab or another. */
export function onDraftsChanged(listener: () => void) {
  window.addEventListener(EVENT_NAME, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(EVENT_NAME, listener);
    window.removeEventListener("storage", listener);
  };
}

// The drafts that an editor on this page is looking after, by which editor.
const held = new Map<string, Set<object>>();

export function holdDraft(id: string, editor: object) {
  const editors = held.get(id) ?? new Set();
  const news = !editors.size;
  held.set(id, editors.add(editor));
  if (news) window.dispatchEvent(new Event(EVENT_NAME));
}

export function letGoOfDrafts(editor: object) {
  for (const [id, editors] of held) {
    if (editors.delete(editor) && !editors.size) held.delete(id);
  }
  window.dispatchEvent(new Event(EVENT_NAME));
}

export const isDraftHeld = (id: string) => held.has(id);
