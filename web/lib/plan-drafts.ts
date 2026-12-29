import { personalKey } from "./device-user";

/**
 * Words typed into a task or note that the server does not have yet.
 *
 * Kept on the device so closing the app without a connection does not lose
 * them, filed under the person like every other unfinished form, and dropped as
 * soon as they are saved.
 */
export type Draft = { fields: Record<string, string>; version?: number };

function all(): Record<string, Draft> {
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
  const draft = all()[id];
  return draft && typeof draft.fields === "object" ? draft : null;
}

export function writeDraft(id: string, draft: Draft | null) {
  const key = personalKey("expenses.planDrafts");
  if (!key) return;
  const drafts = all();
  if (draft) drafts[id] = draft;
  else delete drafts[id];
  try {
    if (Object.keys(drafts).length) window.localStorage.setItem(key, JSON.stringify(drafts));
    else window.localStorage.removeItem(key);
  } catch {
    // Storage is full or blocked. The words are still on screen.
  }
}
