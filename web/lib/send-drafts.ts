import { ApiRequestError } from "./api-error";
import { allDrafts, isDraftHeld, NEW_NOTE, readDraft, writeDraft, type Draft, type Words } from "./plan-drafts";
import type { Note, Task } from "./planning";

type Call = <T>(path: string, options?: { method?: string; body?: Record<string, string | number | boolean | null | Words>; headers?: Record<string, string>; keepCopy?: boolean }) => Promise<T>;

/** Anything typed in more recently is still being saved by where it was typed. */
export const SETTLED_MS = 10_000;

const waiting = (id: string, draft: Draft, now: number) => !draft.stuck && !isDraftHeld(id) && now - draft.at >= SETTLED_MS;

const same = (fields: Words, saved: Record<string, unknown>) => Object.entries(fields).every(([name, value]) => saved[name] === value);

/** Whether there is anything left for `sendDrafts` to do, now or shortly. */
export const hasDraftsToSend = () => Object.entries(allDrafts()).some(([id, draft]) => !draft.stuck && !isDraftHeld(id));

/**
 * Sends the words that were typed where nobody is any more: written offline, or
 * on a page left before it could save.
 *
 * Never replaces what another device wrote. A draft in the way of that is
 * marked for the person to decide, and so is one the server refuses. Returns
 * whether anything was saved.
 */
export async function sendDrafts(call: Call, now = Date.now()): Promise<boolean> {
  let saved = false;
  for (const [id, draft] of Object.entries(allDrafts())) {
    if (!waiting(id, draft, now)) continue;
    try {
      await send(call, id, draft);
      saved = true;
    } catch (error) {
      // Out of reach, or in trouble: the same would happen to the others.
      if (!(error instanceof ApiRequestError) || error.status >= 500 || error.status === 401 || error.status === 429) return saved;
      settle(id, draft, { ...draft, stuck: true });
    }
  }
  return saved;
}

/** Replaces the draft that was sent, unless it has been typed in since. */
function settle(id: string, sent: Draft, next: Draft | null) {
  if (readDraft(id)?.at === sent.at) writeDraft(id, next);
}

async function send(call: Call, id: string, draft: Draft): Promise<void> {
  if (id.startsWith(NEW_NOTE)) return sendNewNote(call, id, draft);
  const [kind, thing] = id.split(":");
  const path = `/v1/${kind}s/${thing}`;
  const from: Record<string, number | Words> = kind === "note" ? { version: draft.version ?? 0 } : { typedOver: draft.base ?? {} };
  try {
    await call(path, { method: "PATCH", body: { ...draft.fields, ...from } });
  } catch (error) {
    if (!(error instanceof ApiRequestError)) throw error;
    // Deleted on another device. A task goes with its words; a note was words.
    if (error.status === 404 && kind === "task") return settle(id, draft, null);
    if (error.status === 404) {
      writeDraft(`${NEW_NOTE}${thing}`, { fields: draft.fields, at: draft.at });
      return settle(id, draft, null);
    }
    // Refused as out of date because it had been saved, and the answer lost.
    if (error.status !== 409 || !same(draft.fields, await call<Note | Task>(path, { keepCopy: false }))) throw error;
  }
  settle(id, draft, null);
}

async function sendNewNote(call: Call, id: string, draft: Draft) {
  const words = { title: draft.fields.title ?? draft.first?.title ?? "", body: draft.fields.body ?? draft.first?.body ?? "" };
  if (!draft.first && !words.title.trim() && !words.body.trim()) return settle(id, draft, null);
  const first = draft.first ?? { ...words, projectId: draft.projectId ?? "" };
  const kept = { ...draft, first };
  writeDraft(id, kept);
  const note = await call<Note>("/v1/notes", { method: "POST", body: first, headers: { "X-Idempotency-Key": id.slice(NEW_NOTE.length) } });
  const filedAs = draft.projectId ?? first.projectId;
  if (filedAs !== first.projectId) {
    await call(`/v1/notes/${note.id}`, { method: "PATCH", body: { projectId: filedAs } }).catch((error: unknown) => {
      // That project may be gone by now. The words matter more than where they are filed.
      if (!(error instanceof ApiRequestError) || (error.status !== 400 && error.status !== 404)) throw error;
    });
  }
  // From here it is an ordinary edit of a note that has an id. The first save
  // made version 1, whatever has happened to the note since.
  if (!same(words, note)) {
    const edit = { fields: words, version: 1, at: draft.at };
    writeDraft(`note:${note.id}`, edit);
    settle(id, kept, null);
    return send(call, `note:${note.id}`, edit).catch((error: unknown) => {
      if (error instanceof ApiRequestError && error.status === 409) return settle(`note:${note.id}`, edit, { ...edit, stuck: true });
      throw error;
    });
  }
  settle(id, kept, null);
}
