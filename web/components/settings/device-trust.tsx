"use client";

import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import { Card } from "@/components/ui";
import { deviceUser, setDeviceTrusted, trustedUsers } from "@/lib/device-user";

/**
 * Whether signing out leaves anything behind on this device.
 *
 * Kept on the device rather than in the preferences form: it describes this
 * browser, and following the account would trust every computer at once.
 */
export function DeviceTrust() {
  const { data: session } = useSession();
  const signedInId = session?.user?.id;
  const [userId, setUserId] = useState<string | null>(null);
  const [trusted, setTrusted] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const current = signedInId ?? deviceUser();
    setUserId(current);
    setTrusted(current !== null && trustedUsers().includes(current));
  }, [signedInId]);

  function change(next: boolean) {
    if (!userId) return;
    if (setDeviceTrusted(userId, next)) {
      setTrusted(next);
      setError("");
    } else {
      setError("This browser would not save that choice.");
    }
  }

  return (
    <Card className="settingsFormPanel">
      <h2 className="text-lg font-semibold text-on-surface">This device</h2>
      <label className="resourceRow settingsToggleRow" htmlFor="trustDevice">
        <span className="resourceBody">
          <strong>Trust this device</strong>
          <span className="muted">
            When off, signing out removes your saved figures and unfinished typing from this device. When on, they stay
            for your next sign-in. Leave it off anywhere you share. Entries still waiting to upload are always kept.
          </span>
        </span>
        <input
          id="trustDevice"
          type="checkbox"
          checked={trusted}
          onChange={(event) => change(event.target.checked)}
          disabled={!userId}
        />
      </label>
      {error ? <p className="statusText" role="alert">{error}</p> : null}
    </Card>
  );
}
