"use client";

import type { AutosaveState } from "@/lib/use-autosave";
import { planningMessage } from "@/lib/use-planning";
import { ApiRequestError } from "@/lib/api-error";

/** Says whether what is on screen has been saved, and what is wrong when it has not. */
export function SaveState({ state, error, saved, onRetry }: { state: AutosaveState; error: unknown; saved: string; onRetry: () => void }) {
  if (state === "failed") {
    return (
      <p role="alert" className="text-xs font-semibold text-warning">
        {error instanceof ApiRequestError ? planningMessage(error) : "Kept on this device. It will be saved when you are connected."}{" "}
        <button type="button" className="planLink" onClick={onRetry}>Try again</button>
      </p>
    );
  }
  return <p role="status" className="text-xs text-on-surface-soft">{state === "saved" ? saved : "Saving..."}</p>;
}
