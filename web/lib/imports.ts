"use client";

import { useSession } from "next-auth/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { isApiNotFound } from "./api-error";
import { useApiCall } from "./client-api";
import { reloadPage } from "./page-navigation";

export type ImportRow = {
  id: string;
  rawData: { label?: string; approximateDate?: string };
  mapped?: { entryKind?: string; transactionDate?: string; amount?: number; currency?: string };
};

export type ImportRecord = {
  id: string;
  fileName?: string;
  status: string;
  createdAt: string;
  error?: string | null;
  /** Rows the workbook held, and entries saved from it. Absent from saved copies made before they existed. */
  rowCount?: number;
  recordedCount?: number;
  rows?: ImportRow[];
};

const STATUS_LABELS: Record<string, string> = {
  uploaded: "Not finished uploading",
  ready_to_confirm: "Ready to confirm",
  confirmed: "Confirmed",
  failed: "Failed",
  undone: "Undone",
};

export function importStatusLabel(status: string) {
  return STATUS_LABELS[status] ?? status.replace(/_/g, " ");
}

/**
 * Rows of a confirmed import that were never saved. Imports used to skip a row
 * that failed and say nothing, so older ones can be short.
 */
export function missingRows(imp: ImportRecord) {
  if (imp.status !== "confirmed" || imp.rowCount === undefined || imp.recordedCount === undefined) return 0;
  return Math.max(0, imp.rowCount - imp.recordedCount);
}

const KIND_LABELS: Record<string, string> = {
  income_earned: "Income",
  expense_living: "Expense",
  saving_transfer: "Savings",
};

export function importKindLabel(entryKind?: string) {
  return (entryKind && KIND_LABELS[entryKind]) || "Unknown";
}

/** What confirming would add, by kind and currency, to compare with the workbook. */
export function importTotals(rows: ImportRow[]) {
  const totals = new Map<string, { label: string; currency: string; amountMinor: number; count: number }>();
  for (const { mapped } of rows) {
    if (!mapped?.currency || mapped.amount === undefined) continue;
    const label = importKindLabel(mapped.entryKind);
    const key = `${label} ${mapped.currency}`;
    const total = totals.get(key) ?? { label, currency: mapped.currency, amountMinor: 0, count: 0 };
    totals.set(key, { ...total, amountMinor: total.amountMinor + mapped.amount, count: total.count + 1 });
  }
  return [...totals.values()];
}

/**
 * Loads one of the import endpoints, keeping "nothing there", "could not load"
 * and "still loading" apart: a failure shown as an empty list reads as lost work.
 */
export function useImportData<T>(path: string) {
  const { data: session, status } = useSession();
  const apiCall = useApiCall();
  const apiCallRef = useRef(apiCall);
  apiCallRef.current = apiCall;
  const token = session?.accessToken;
  const [result, setResult] = useState<{ path: string; data?: T; error?: string; notFound?: boolean } | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!token) return;
    let ignore = false;
    void apiCallRef.current<T>(path).then(
      (data) => {
        if (!ignore) setResult({ path, data });
      },
      (reason: unknown) => {
        if (ignore) return;
        const failure = {
          path,
          error: reason instanceof Error ? reason.message : "Something went wrong.",
          notFound: isApiNotFound(reason),
        };
        // A new sign-in token loads it again. Rows already on screen are still
        // right if that fails.
        setResult((shown) => (shown?.path === path && shown.data !== undefined ? shown : failure));
      },
    );
    return () => {
      ignore = true;
    };
  }, [path, token, attempt]);

  const signedOut = status !== "loading" && !token;
  const retry = useCallback(() => {
    // Nothing can be asked without a token; loading the page leads to sign-in.
    if (signedOut) return reloadPage();
    setResult(null);
    setAttempt((count) => count + 1);
  }, [signedOut]);

  const current = result?.path === path ? result : null;
  return {
    data: current?.data,
    loading: !current && !signedOut,
    notFound: current?.notFound ?? false,
    error: current?.error ?? (!current && signedOut ? "Your sign-in could not be confirmed. Check your connection and try again." : null),
    retry,
  };
}
