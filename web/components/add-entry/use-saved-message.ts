"use client";

import { useCallback, useState } from "react";
import type { SavedEntry } from "@/components/add-entry-dialog";
import { useApiCall } from "@/lib/client-api";
import { categoryMonthTotal, savedMessage, type CategorySpendingNode } from "@/lib/saved-feedback";

/** The words shown after an entry is saved, for whichever button opened the form. */
export function useSavedMessage() {
  const apiCall = useApiCall();
  const [message, setMessage] = useState("");
  const dismiss = useCallback(() => setMessage(""), []);

  async function confirm(entry: SavedEntry) {
    // Shown at once; the category total follows if it can be had. A slow or
    // failed lookup must never hold back or replace the confirmation itself.
    setMessage(savedMessage(entry, null));
    if (entry.entryKind !== "expense_living" || !entry.categoryId) return;
    try {
      const report = await apiCall<{ categories?: CategorySpendingNode[] }>(
        `/v1/dashboard/categories?year=${entry.transactionDate.slice(0, 4)}&currency=${encodeURIComponent(entry.currency)}`,
      );
      const total = categoryMonthTotal(report?.categories ?? [], entry.categoryId, Number(entry.transactionDate.slice(5, 7)));
      setMessage(savedMessage(entry, total));
    } catch {
      // The plain confirmation stands.
    }
  }

  return { message, setMessage, dismiss, confirm };
}
