"use client";

import { useCallback, useState } from "react";
import type { SavedEntry } from "@/components/add-entry-dialog";
import { useApiCall } from "@/lib/client-api";
import { budgetLeft, type Budget } from "@/lib/budgets";
import type { Project } from "@/lib/planning";
import { projectMessage } from "@/lib/project-money";
import { budgetMessage, categoryMonthTotal, savedMessage, type CategorySpendingNode } from "@/lib/saved-feedback";

/** The words shown after an entry is saved, for whichever button opened the form. */
export function useSavedMessage() {
  const apiCall = useApiCall();
  const [message, setMessage] = useState("");
  const dismiss = useCallback(() => setMessage(""), []);

  async function confirm(entry: SavedEntry) {
    // Shown at once; the category total follows if it can be had. A slow or
    // failed lookup must never hold back or replace the confirmation itself.
    setMessage(savedMessage(entry, null));
    if (entry.entryKind !== "expense_living") return;
    if (entry.projectId) {
      try {
        // The project was chosen on purpose, so it is the one worth hearing about.
        const words = projectMessage(entry, await apiCall<Project>(`/v1/projects/${entry.projectId}?after=entry`, { keepCopy: false }));
        if (words) return setMessage(words);
      } catch {
        // Its category may still have something to say.
      }
    }
    if (!entry.categoryId) return;
    try {
      // Named apart from the page's own request: offline, a copy kept from
      // before this entry would say there is more left than there is.
      const budget = await apiCall<Budget>(`/v1/budgets?month=${entry.transactionDate.slice(0, 7)}&after=entry`, { keepCopy: false });
      const left = budgetLeft(budget, { ...entry, categoryId: entry.categoryId });
      if (left) return setMessage(budgetMessage(entry, left));
    } catch {
      // There may still be a total to show.
    }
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
