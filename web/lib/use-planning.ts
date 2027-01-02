"use client";

import { useSession } from "next-auth/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiRequestError } from "./api-error";
import { useApiCall } from "./client-api";
import { planningDate } from "./planning";
import { notifyPlanningChanged, usePlanningChanged } from "./planning-bus";
import { announceFollowed } from "./repeats";

/** What to tell someone whose change was not saved. The API's own refusals say why. */
export function planningMessage(error: unknown) {
  return error instanceof ApiRequestError && error.status < 500
    ? capitalisedSentence(error.message)
    : error instanceof ApiRequestError
      ? "Something went wrong, so this was not saved. Please try again."
      : "You seem to be offline, so this was not saved. Try again when you are connected.";
}

function capitalisedSentence(text: string) {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? "" : "."}`;
}

/**
 * Loads one planning answer and keeps it current as things are changed.
 *
 * `keepPrevious` leaves the last answer up while another path loads, for a list
 * that grows or is searched. `keepCopy: false` leaves nothing on the device.
 */
export function usePlan<T>(path: string | null, { keepPrevious = false, keepCopy = true }: { keepPrevious?: boolean; keepCopy?: boolean } = {}) {
  const { status } = useSession();
  const apiCall = useApiCall();
  const [state, setState] = useState<{ path: string | null; data: T | null; error: unknown }>({ path: null, data: null, error: null });
  const latest = useRef(0);

  const reload = useCallback(async () => {
    // Opened offline there is no session, but there may be a copy on the device,
    // which the call finds for itself.
    if (!path || status === "loading") return;
    const request = ++latest.current;
    try {
      const data = await apiCall<T>(path, { keepCopy });
      if (request === latest.current) setState({ path, data, error: null });
    } catch (error) {
      // What is on screen stays: a failed refresh does not make it wrong.
      if (request === latest.current) setState((now) => ({ path, data: now.path === path ? now.data : null, error }));
    }
  }, [apiCall, keepCopy, path, status]);

  useEffect(() => {
    const requests = latest;
    void reload();
    // An answer for the last path must not land on this one.
    return () => { requests.current++; };
  }, [reload]);
  usePlanningChanged(reload);
  useEffect(() => {
    // Coming back to the app is when another device's changes should show.
    const onReturn = () => { if (document.visibilityState === "visible") void reload(); };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("online", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("online", onReturn);
    };
  }, [reload]);

  /** Shows an answer already to hand, such as what a save returned. */
  const replace = useCallback((data: T) => {
    latest.current++;
    setState({ path, data, error: null });
  }, [path]);

  const current = state.path === path;
  const data = current || (keepPrevious && path) ? state.data : null;
  return { data, error: current && !data ? state.error : null, loading: !data && !(current && state.error), reload, replace };
}

/**
 * Today's date, for a page showing an answer made on `date`.
 *
 * The two differ when the page was left open past midnight, or opened on a copy
 * kept from yesterday. Until a newer answer comes, what that one calls today is
 * another day, and a tick meant for today must not land on it.
 */
export function usePlanningDay(date: string | undefined, reload: () => Promise<void>) {
  const [day, setDay] = useState(() => planningDate());
  useEffect(() => {
    const look = () => {
      const now = planningDate();
      setDay(now);
      if (date && date !== now && document.visibilityState === "visible") void reload();
    };
    look();
    const timer = window.setInterval(look, 60_000);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [date, reload]);
  return day;
}

export type PlanRequest = { method: "POST" | "PATCH" | "DELETE"; body?: Record<string, string | number | boolean | null | string[] | Record<string, string | number | boolean>[]>; key?: string; /** Leaves the lists alone, for a caller about to open another page. */ quiet?: boolean };

/** Saves a change, refreshes every list that could show it, and says so if it failed. */
export function usePlanChange() {
  const apiCall = useApiCall();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const change = useCallback(async <T,>(path: string, { method, body, key, quiet }: PlanRequest): Promise<{ saved: true; result: T } | { saved: false; /** The server said no to this, whatever it was asked before. */ refused: boolean }> => {
    setSaving(true);
    setError("");
    try {
      const result = await apiCall<T>(path, { method, body, headers: key ? { "X-Idempotency-Key": key } : undefined });
      if (!quiet) notifyPlanningChanged();
      announceFollowed(body, result);
      return { saved: true, result };
    } catch (caught) {
      setError(planningMessage(caught));
      // Refused because it is out of date or gone: show what is there now.
      if (caught instanceof ApiRequestError) notifyPlanningChanged();
      return { saved: false, refused: caught instanceof ApiRequestError && caught.status < 500 && ![401, 429].includes(caught.status) };
    } finally {
      setSaving(false);
    }
  }, [apiCall]);

  return { change, error, saving, clearError: useCallback(() => setError(""), []) };
}
