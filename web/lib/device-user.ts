/**
 * Whose device this is right now, and what they have said about it.
 *
 * The browser keeps things for the person using it: saved figures, unfinished
 * rows, recent choices. All of it is filed under the user recorded here, so a
 * second person on the same browser never meets the first one's.
 *
 * This is kept separately from the session because the session cannot be read
 * offline: next-auth reports "signed out" whenever it cannot reach the server,
 * and treating that as true would lose the offline copy exactly when it is needed.
 *
 * Storage can be blocked or full. Every failure here reads as "nobody", which
 * means nothing personal is saved or shown.
 */

const USER_KEY = "expenses.deviceUser";
const TRUST_KEY = "expenses.trustedDeviceUsers";
const SIGN_OUT_KEY = "expenses.signOutPending";

/** Everything kept in localStorage that belongs to a person rather than the device. */
const PERSONAL_KEYS = [
  "expenses.lastAccountByEntryKind",
  "expenses.recentFeesByAccount",
  "expenses.recentCategoriesByEntryKind",
  "expenses.catchUpDraft",
  "expenses.planDrafts",
  "expenses.space",
  "expenses.askApp",
  "expenses.todayTop",
  "chuma:onboarding",
] as const;

export type PersonalKey = (typeof PERSONAL_KEYS)[number];

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function remove(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Nothing could have been stored either.
  }
}

/** The last person to sign in here who has not signed out since. */
export function deviceUser(): string | null {
  return read(USER_KEY) || null;
}

export function setDeviceUser(userId: string | null) {
  if (userId) write(USER_KEY, userId);
  else remove(USER_KEY);
}

/** Where this person's copy of `key` lives, or null when nobody is signed in. */
export function personalKey(key: PersonalKey): string | null {
  const userId = deviceUser();
  return userId ? `${key}:${userId}` : null;
}

export function removePersonalItems(userId: string) {
  for (const key of PERSONAL_KEYS) remove(`${key}:${userId}`);
}

/** Items saved before they were filed by person, so whose they are is unknown. */
export function hasUnownedItems(): boolean {
  return PERSONAL_KEYS.some((key) => read(key) !== null);
}

export function removeUnownedItems() {
  for (const key of PERSONAL_KEYS) remove(key);
}

/** Files older items under the person who was already signed in when the app updated. */
export function adoptUnownedItems(userId: string) {
  for (const key of PERSONAL_KEYS) {
    const value = read(key);
    if (value !== null && read(`${key}:${userId}`) === null) write(`${key}:${userId}`, value);
    remove(key);
  }
}

export function trustedUsers(): string[] {
  try {
    const parsed: unknown = JSON.parse(read(TRUST_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** Returns whether the choice was saved. Trust is per person: mine is not yours. */
export function setDeviceTrusted(userId: string, trusted: boolean): boolean {
  const others = trustedUsers().filter((id) => id !== userId);
  return write(TRUST_KEY, JSON.stringify(trusted ? [...others, userId] : others));
}

// A sign-out survives closing the app: without a connection the server cannot
// be told, and its cookie would otherwise sign the person straight back in.
const listeners = new Set<() => void>();
let pendingHere = false;

function announce() {
  for (const listener of listeners) listener();
}

export function signOutPending(): boolean {
  return pendingHere || read(SIGN_OUT_KEY) !== null;
}

/** Who asked to sign out, if that is known. */
export function signingOutUser(): string | null {
  return read(SIGN_OUT_KEY) || null;
}

export function beginSignOut() {
  if (signOutPending()) return;
  // Also held in memory, so that signing out still works with storage blocked.
  pendingHere = true;
  write(SIGN_OUT_KEY, deviceUser() ?? "");
  announce();
}

export function completeSignOut() {
  pendingHere = false;
  remove(SIGN_OUT_KEY);
  announce();
}

export function subscribeToSignOut(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== SIGN_OUT_KEY) return;
    if (event.newValue === null) pendingHere = false;
    listener();
  };
  listeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

/** Whether another tab has just changed whose device this is. */
export function isDeviceUserEvent(event: StorageEvent) {
  return event.key === USER_KEY;
}
