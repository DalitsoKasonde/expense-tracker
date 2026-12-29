"use client";

import type { Route } from "next";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useApiCall } from "@/lib/client-api";
import { allDrafts, isDraftHeld, NEW_NOTE, onDraftsChanged } from "@/lib/plan-drafts";
import { notifyPlanningChanged } from "@/lib/planning-bus";
import { hasDraftsToSend, sendDrafts } from "@/lib/send-drafts";

const EVERY_MS = 15_000;

function stuckDraft(): string | null {
  return Object.entries(allDrafts()).find(([id, draft]) => draft.stuck && !isDraftHeld(id))?.[0] ?? null;
}

/** Sends words left waiting on this device, and says when one needs the person. */
export function DraftSender() {
  const { data: session } = useSession();
  const userId = session?.user?.id;
  const apiCall = useApiCall();
  const pathname = usePathname();
  const busy = useRef(false);
  const [stuck, setStuck] = useState<string | null>(null);

  const run = useCallback(async () => {
    if (!userId || busy.current || !navigator.onLine || document.visibilityState !== "visible" || !hasDraftsToSend()) return;
    busy.current = true;
    const work = async () => { if (await sendDrafts(apiCall, userId)) notifyPlanningChanged(); };
    try {
      // One tab at a time, where the browser can arrange it. Two would only
      // repeat each other: everything sent can safely be sent twice.
      if (navigator.locks) await navigator.locks.request("expenses.sendDrafts", { ifAvailable: true }, async (lock) => { if (lock) await work(); });
      else await work();
    } finally {
      busy.current = false;
    }
  }, [apiCall, userId]);

  useEffect(() => {
    const look = () => setStuck(stuckDraft());
    look();
    void run();
    const timer = window.setInterval(() => void run(), EVERY_MS);
    const onBack = () => void run();
    window.addEventListener("online", onBack);
    document.addEventListener("visibilitychange", onBack);
    const stop = onDraftsChanged(look);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", onBack);
      document.removeEventListener("visibilitychange", onBack);
      stop();
    };
  }, [run, pathname]);

  if (!stuck) return null;
  const [kind, id] = stuck.split(":");
  const name = kind === "week" ? "weekly review" : kind;
  const href = stuck.startsWith(NEW_NOTE) ? "/notes" : kind === "goal" ? `/vision/${id}` : kind === "week" ? `/week?of=${id}` : `/${kind}s/${id}`;
  // Already in front of the person there.
  if (pathname === href) return null;
  return (
    <p role="status" className="draftNotice">
      Words you typed in a {name} on this device are not saved yet, and need you to look at them.{" "}
      <Link href={href as Route} className="planLink">{href === "/notes" ? "See your notes" : `Open the ${name}`}</Link>
    </p>
  );
}
