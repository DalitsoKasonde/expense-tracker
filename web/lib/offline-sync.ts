import {
  belongsTo,
  deletePendingTransaction,
  getPendingTransactions,
  updatePendingTransaction,
  type PendingTransaction,
} from "./offline-db";
import { newIdempotencyKey } from "./idempotency";

export type UploadOutcome =
  | { kind: "recorded" }
  /** The server will never accept it as it stands; the person has to decide. */
  | { kind: "rejected"; reason: string }
  /** Nothing is wrong with this entry; stop and try the whole queue later. */
  | { kind: "pause" }
  /** The server failed on this entry; leave it queued and carry on. */
  | { kind: "skip" };

/** What the server's answer to one queued entry means for that entry. */
export function classifyUpload(status: number, message: string, idempotencyKey: string): UploadOutcome {
  if (status >= 200 && status < 300) return { kind: "recorded" };
  // An expired sign-in, a rate limit or a server that is down says nothing about
  // the entry, so it must not be treated as a refusal.
  if ([401, 408, 425, 429, 502, 503, 504].includes(status)) return { kind: "pause" };
  if (status >= 500) return { kind: "skip" };
  if (/idempotency key reused/i.test(message)) {
    // A catch-up key comes from the SMS itself, so a clash means that message is
    // already in the record, exactly as the catch-up sheet reads it.
    if (idempotencyKey.startsWith("catch-up:")) return { kind: "recorded" };
    return { kind: "rejected", reason: "An earlier version of this entry was already saved. Check Activity before you discard this one." };
  }
  return { kind: "rejected", reason: message || "The server did not accept this entry." };
}

/** Runs `work` in one tab at a time; other tabs skip their turn. */
async function inOneTab<T>(work: () => Promise<T>, otherwise: T): Promise<T> {
  // Not available on plain http. The idempotency key still prevents duplicates
  // there; the lock only avoids the wasted requests.
  if (typeof navigator === "undefined" || !navigator.locks) return work();
  return navigator.locks.request("expense-tracker:sync", { ifAvailable: true }, (lock) => (lock ? work() : otherwise)) as Promise<T>;
}

export type SyncResult = { changed: boolean; paused: boolean };

/** Uploads this person's queued entries, oldest first. */
export async function uploadPendingEntries({ baseUrl, token, userId }: { baseUrl: string; token: string; userId: string }): Promise<SyncResult> {
  return inOneTab(async () => {
    let changed = false;
    // Read inside the lock: another tab may have uploaded some while we waited.
    const queue = (await getPendingTransactions())
      .filter((item) => belongsTo(item, userId) && !item.rejection)
      .sort((first, second) => first.createdAt - second.createdAt);

    for (const item of queue) {
      const idempotencyKey = item.idempotencyKey ?? `offline:${item.id}`;
      let outcome: UploadOutcome;
      try {
        const response = await fetch(`${baseUrl}/v1/transactions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, "X-Idempotency-Key": idempotencyKey },
          body: JSON.stringify(item.payload),
          credentials: "include",
        });
        const message = response.ok ? "" : (await response.text()).trim();
        outcome = classifyUpload(response.status, message, idempotencyKey);
      } catch {
        return { changed, paused: true };
      }

      if (outcome.kind === "pause") return { changed, paused: true };
      if (outcome.kind === "skip") continue;
      if (outcome.kind === "recorded") {
        await deletePendingTransaction(item.id);
      } else {
        const { reason } = outcome;
        await updatePendingTransaction(item.id, (current) => ({ ...current, rejection: reason }));
      }
      changed = true;
    }
    return { changed, paused: false };
  }, { changed: false, paused: false });
}

/** Sends a refused entry again, with any corrections. */
export function retryPendingEntry(item: PendingTransaction, payload = item.payload) {
  return updatePendingTransaction(item.id, (current) => ({ ...current, payload, rejection: undefined }));
}

/** Makes an entry of unknown owner this person's, once they have said it is. */
export function claimPendingEntry(item: PendingTransaction, userId: string) {
  return updatePendingTransaction(item.id, (current) => ({
    ...current,
    userId,
    idempotencyKey: current.idempotencyKey ?? newIdempotencyKey(),
  }));
}
