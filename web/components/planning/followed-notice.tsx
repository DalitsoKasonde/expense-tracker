"use client";

import { useCallback, useEffect, useState } from "react";
import { SavedToast } from "@/components/add-entry/saved-toast";
import { planningDate, shortDate } from "@/lib/planning";
import { onFollowed, type Followed } from "@/lib/repeats";
import { usePlanChange } from "@/lib/use-planning";

/** Says when the next one is due after a repeating task is finished, and offers to take that back. */
export function FollowedNotice() {
  const { change, error, saving, clearError } = usePlanChange();
  const [followed, setFollowed] = useState<Followed | null>(null);
  useEffect(() => onFollowed((next) => { clearError(); setFollowed(next); }), [clearError]);
  const dismiss = useCallback(() => setFollowed(null), []);

  async function undo({ id }: Followed) {
    const { saved } = await change(`/v1/tasks/${id}`, { method: "PATCH", body: { status: "todo" } });
    if (saved) setFollowed((now) => (now?.id === id ? null : now));
  }

  const message = !followed ? "" : error || `Done. The next "${followed.title}" is due ${shortDate(followed.nextDue, planningDate())}.`;
  return (
    <SavedToast message={message} onDismiss={dismiss} action={followed ? <button type="button" className="planLink shrink-0" disabled={saving} onClick={() => void undo(followed)}>Undo</button> : null} />
  );
}
