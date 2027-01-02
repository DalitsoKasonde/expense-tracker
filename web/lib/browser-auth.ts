"use client";

import { signOut as nextAuthSignOut } from "next-auth/react";
import { getApiBaseUrl } from "./client-api";
import { deleteSavedPages, releaseDevice } from "./device-data";
import { beginSignOut, completeSignOut, deviceUser, signingOutUser, signOutPending, trustedUsers } from "./device-user";
import { allDrafts } from "./plan-drafts";
import { turnOffPush } from "./push";

type Credentials = {
  email: string;
  password: string;
};

export async function establishApiSession(credentials: Credentials) {
  const response = await fetch(`${getApiBaseUrl()}/v1/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(credentials),
    credentials: "include",
  });

  if (!response.ok) {
    const message = await response.text();
    throw new Error(message || "Login failed");
  }
}

// Long enough for a poor mobile link. Without a limit, one request that never
// answers would hold every later attempt to sign out behind it.
const ANSWER_MS = 15_000;

function withinAnswerTime<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("No answer in time")), ANSWER_MS);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

/** Whether the API no longer accepts this browser. */
async function clearApiSession(): Promise<boolean> {
  try {
    const response = await fetch(`${getApiBaseUrl()}/v1/auth/logout`, {
      method: "POST",
      signal: AbortSignal.timeout(ANSWER_MS),
      credentials: "include",
    });
    // Refused as not signed in is as good as signed out.
    return response.ok || response.status === 401 || response.status === 403;
  } catch {
    return false;
  }
}

/**
 * What the server says about the session, as opposed to what next-auth's hook
 * reports, which is "signed out" for any failure to ask.
 *
 * A session whose API token has run out opens nothing any more, although
 * next-auth's own cookie lives on for weeks, so it counts as signed out.
 */
export async function readSessionState(): Promise<"signed-in" | "signed-out" | "unknown"> {
  try {
    const response = await fetch("/api/auth/session", { cache: "no-store", signal: AbortSignal.timeout(ANSWER_MS) });
    if (!response.ok) return "unknown";
    const session = (await response.json()) as { user?: unknown; expired?: boolean } | null;
    return session?.user && !session.expired ? "signed-in" : "signed-out";
  } catch {
    return "unknown";
  }
}

let finishing: Promise<boolean> | null = null;

/**
 * Carries a requested sign-out through, as often as it takes.
 *
 * The device is closed first and regardless, since that needs no connection.
 * Returns false when the server could not be told; the request stays pending
 * and SignOutGate keeps the app shut until it succeeds.
 */
export function finishSignOut(): Promise<boolean> {
  finishing ??= runSignOut().finally(() => {
    finishing = null;
  });
  return finishing;
}

/**
 * Every reply to a session request renews the cookie, so one already on its way
 * when the person signs out quietly signs them back in. Checked, and repeated.
 */
async function endWebSession(): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    // Another tab may have finished this, and someone else signed in, meanwhile.
    if (!signOutPending()) return true;
    try {
      await withinAnswerTime(nextAuthSignOut({ redirect: false }));
    } catch {
      return false;
    }
    const state = await readSessionState();
    if (state !== "signed-in") return state === "signed-out";
  }
  return false;
}

async function runSignOut() {
  await releaseDevice({ signedOutBy: signingOutUser() ?? deviceUser() });
  // On a trusted device too: a locked screen shows them to whoever holds it.
  await withinAnswerTime(turnOffPush()).catch(() => {});
  if (!(await clearApiSession())) return false;
  if (!(await endWebSession())) return false;
  // Again, now that no signed-in page can still be on its way into the cache.
  await deleteSavedPages();
  completeSignOut();
  return true;
}

export async function signOutEverywhere() {
  // Words the server has never had exist nowhere else, and signing out clears
  // them from a device that is not trusted.
  const owner = deviceUser();
  if (owner && !trustedUsers().includes(owner) && Object.keys(allDrafts()).length
    && !window.confirm("Some words you typed in a task, goal or note are not saved yet, and signing out will delete them from this device. Sign out anyway?")) return;
  beginSignOut();
  await finishSignOut();
}
