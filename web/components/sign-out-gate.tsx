"use client";

import { useSession } from "next-auth/react";
import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button, Card } from "@/components/ui";
import { finishSignOut } from "@/lib/browser-auth";
import { signOutPending, subscribeToSignOut } from "@/lib/device-user";
import { replaceWithLogin } from "@/lib/page-navigation";

// A server that is down gives no "online" event when it returns. Slow enough to
// stay under the API's limit on sign-in requests.
const RETRY_MS = 60_000;

/**
 * Keeps the app shut from the moment someone signs out until it has happened.
 *
 * Offline the server's cookie cannot be removed, so without this the next
 * connection would sign the person back in on a device they had left.
 */
export function SignOutGate({ children }: { children: ReactNode }) {
  const pending = useSyncExternalStore(subscribeToSignOut, signOutPending, () => false);
  // The session is requested as the app opens, and a reply landing after the
  // sign-out would undo it.
  const sessionLoading = useSession().status === "loading";
  const [closed, setClosed] = useState(false);
  const [stuck, setStuck] = useState(false);

  const attempt = useCallback(async () => {
    setStuck(false);
    setStuck(!(await finishSignOut()));
  }, []);

  useEffect(() => {
    if (!pending) {
      // Finished, here or in another tab. Stay shut until the page is replaced.
      if (closed) replaceWithLogin();
      return;
    }
    setClosed(true);
    if (sessionLoading) return;
    const run = () => void attempt();
    run();
    window.addEventListener("online", run);
    const retry = window.setInterval(run, RETRY_MS);
    return () => {
      window.removeEventListener("online", run);
      window.clearInterval(retry);
    };
  }, [attempt, closed, pending, sessionLoading]);

  if (!pending && !closed) return children;

  return (
    <main className="grid min-h-dvh place-items-center p-4">
      <Card className="grid max-w-md gap-3">
        <h1 className="text-lg font-semibold text-on-surface">{stuck ? "Almost signed out" : "Signing out"}</h1>
        {stuck ? (
          <>
            <p className="muted" role="status">
              Your account is closed on this device. Signing out finishes when it can reach Expenses, by itself if you
              leave this open. Until then nobody can sign in here.
            </p>
            <Button onClick={() => void attempt()}>Try again</Button>
          </>
        ) : (
          <p className="muted" role="status">Closing your account on this device.</p>
        )}
      </Card>
    </main>
  );
}
