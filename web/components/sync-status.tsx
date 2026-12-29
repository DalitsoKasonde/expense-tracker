"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { QueuedEntriesDialog } from "@/components/offline/queued-entries-dialog";
import { getApiBaseUrl } from "@/lib/client-api";
import { notifyEntriesChanged, useEntriesChanged } from "@/lib/entries-bus";
import { belongsTo, getPendingTransactions, type PendingTransaction } from "@/lib/offline-db";
import { uploadPendingEntries } from "@/lib/offline-sync";
import { clearSavedFigures, oldestSavedFigures, useOldestSavedFigures } from "@/lib/saved-figures";

const POLL_MS = 5_000;
// After an expired sign-in, a rate limit or a server that is down, asking again
// every few seconds only makes it worse.
const PAUSE_MS = 60_000;

function entries(count: number) {
  return `${count} ${count === 1 ? "entry" : "entries"}`;
}

function savedLabel(timestamp: number) {
  const when = new Date(timestamp).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return `Showing figures saved ${when}`;
}

export function SyncStatus() {
  const { data: session } = useSession();
  const token = session?.accessToken;
  const userId = session?.user?.id;
  const [online, setOnline] = useState(true);
  const [queue, setQueue] = useState<PendingTransaction[]>([]);
  const [isSyncing, setIsSyncing] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const syncInProgress = useRef(false);
  const pausedUntil = useRef(0);
  const wasUnreachable = useRef(false);
  const savedFiguresAt = useOldestSavedFigures();
  const pathname = usePathname();

  // The next page asks for its own figures and says so if they are saved ones.
  useEffect(() => clearSavedFigures(), [pathname]);

  const checkAndSync = useCallback(async () => {
    if (!token || !userId || document.visibilityState !== "visible") return;

    const pending = await getPendingTransactions();
    setQueue(pending);

    if (!navigator.onLine) {
      setOnline(false);
      wasUnreachable.current = true;
      return;
    }

    const baseUrl = getApiBaseUrl();
    try {
      const response = await fetch(`${baseUrl}/v1/sync/status`, {
        headers: { Authorization: `Bearer ${token}` },
        credentials: "include",
      });
      if (!response.ok) return;
      setOnline(true);
      // Ask once for current figures. Anything that does not reload keeps its
      // "saved" label, so nothing old is passed off as new.
      if (wasUnreachable.current && oldestSavedFigures() !== null) notifyEntriesChanged();
      wasUnreachable.current = false;
    } catch {
      setOnline(false);
      wasUnreachable.current = true;
      return;
    }

    const ready = pending.some((item) => belongsTo(item, userId) && !item.rejection);
    if (!ready || syncInProgress.current || Date.now() < pausedUntil.current) return;

    syncInProgress.current = true;
    setIsSyncing(true);
    try {
      const { changed, paused } = await uploadPendingEntries({ baseUrl, token, userId });
      if (paused) pausedUntil.current = Date.now() + PAUSE_MS;
      // The entry has gone from "pending" to recorded; balances and lists on
      // screen were loaded before that happened.
      if (changed) notifyEntriesChanged();
    } catch (error) {
      console.error("Sync upload error:", error);
    } finally {
      setQueue(await getPendingTransactions());
      setIsSyncing(false);
      syncInProgress.current = false;
    }
  }, [token, userId]);

  useEffect(() => {
    // A fresh token is a reason to try again straight away.
    pausedUntil.current = 0;
    const run = () => void checkAndSync();
    const handleReconnect = () => {
      pausedUntil.current = 0;
      run();
    };
    run();
    const interval = window.setInterval(run, POLL_MS);
    document.addEventListener("visibilitychange", run);
    window.addEventListener("online", handleReconnect);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener("visibilitychange", run);
      window.removeEventListener("online", handleReconnect);
    };
  }, [checkAndSync]);

  useEntriesChanged(checkAndSync);

  // Shown without a session too: the app opened offline has none, and that is
  // when every figure on screen is a saved one.
  const savedNotice = savedFiguresAt === null ? null : (
    <div role="status" className="rounded-md border border-warning/30 bg-warning-soft px-4 py-2 text-sm font-semibold text-warning shadow-md">
      {savedLabel(savedFiguresAt)}
    </div>
  );

  if (!token || !userId) {
    return savedNotice ? <div className="fixed right-4 top-4 z-50 print:hidden">{savedNotice}</div> : null;
  }

  const waiting = queue.filter((item) => belongsTo(item, userId) && !item.rejection).length;
  const rejected = queue.filter((item) => belongsTo(item, userId) && item.rejection);
  const unowned = queue.filter((item) => !item.userId);
  const needsAttention = rejected.length + unowned.length;

  let message = "";
  let tone = "border-warning/30 bg-warning-soft text-warning";
  if (!online) {
    message = waiting > 0 ? `Offline - ${entries(waiting)} queued` : "Offline - offline changes will sync when connected";
    tone = "border-negative/30 bg-negative-soft text-negative";
  } else if (waiting > 0) {
    message = isSyncing ? `Syncing ${entries(waiting)}...` : `${entries(waiting)} waiting to sync`;
  }

  return (
    <>
      {message || needsAttention || savedNotice ? (
        <div className="fixed right-4 top-4 z-50 grid justify-items-end gap-2 print:hidden">
          {message ? (
            <div role="status" className={`rounded-md border px-4 py-2 text-sm font-semibold shadow-md ${tone}`}>{message}</div>
          ) : null}
          {savedNotice}
          {needsAttention ? (
            <button
              type="button"
              className="rounded-md border border-negative/30 bg-negative-soft px-4 py-2 text-sm font-semibold text-negative shadow-md"
              onClick={() => setReviewing(true)}
            >
              {needsAttention === 1 ? "1 entry needs" : `${needsAttention} entries need`} your attention
            </button>
          ) : null}
        </div>
      ) : null}
      <QueuedEntriesDialog
        open={reviewing}
        userId={userId}
        rejected={rejected}
        unowned={unowned}
        onChanged={() => {
          pausedUntil.current = 0;
          notifyEntriesChanged();
        }}
        onClose={() => setReviewing(false)}
      />
    </>
  );
}
