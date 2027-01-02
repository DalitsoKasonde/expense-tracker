"use client";

import { useSession } from "next-auth/react";
import { useEffect } from "react";
import { useApiCall } from "@/lib/client-api";
import { deviceUser } from "@/lib/device-user";
import { pushNeedsRenewing, turnOnPush, type PushState } from "@/lib/push";

/** Keeps notifications coming after the browser has changed its address. */
export function PushKeeper() {
  const { data: session } = useSession();
  const userId = session?.expired ? undefined : session?.user?.id;
  const apiCall = useApiCall();

  useEffect(() => {
    if (!userId) return;
    void (async () => {
      try {
        if (!(await pushNeedsRenewing(userId))) return;
        const { publicKey } = await apiCall<PushState>("/v1/push", { keepCopy: false });
        if (deviceUser() !== userId) return;
        await turnOnPush(publicKey, userId, async (device) => {
          await apiCall("/v1/push/devices", { method: "POST", body: device });
          return true;
        });
      } catch {
        // Offline, most likely. The next visit tries again.
      }
    })();
  }, [apiCall, userId]);

  return null;
}
