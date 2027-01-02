import {
  adoptUnownedItems,
  deviceUser,
  removePersonalItems,
  removeUnownedItems,
  setDeviceUser,
  signOutPending,
  trustedUsers,
} from "./device-user";
import { deleteCachedDataExcept } from "./offline-db";
import { stopPushForOthers } from "./push";

/**
 * The first must match PAGE_CACHE in public/sw.js. The second held pages and
 * images together, and is still written to until the new worker takes over.
 */
const PAGE_CACHES = ["expenses-pages", "expenses-v0.4"];
const HOME = "/today";
/** Tells the service worker to leave the request alone; see public/sw.js. */
const SAVE_PAGE_HEADER = "X-Save-Page";

/**
 * Drops the saved app pages, which carry the person's initials and email.
 *
 * Done on trusted devices too: a page cannot be opened offline by its owner
 * alone, and it is fetched again the next time they sign in.
 */
export async function deleteSavedPages() {
  if (typeof caches === "undefined") return;
  try {
    await Promise.all(PAGE_CACHES.map((name) => caches.delete(name)));
  } catch (error) {
    console.error("Could not clear saved pages:", error);
  }
}

/**
 * Keeps Home on the device, so the app can be opened without a connection.
 *
 * The service worker saves only pages loaded whole. Signing in moves within the
 * app, and an update discards what the last version saved, so either would
 * otherwise leave nothing to open until the next full load.
 */
export async function saveHomeForOffline(userId: string) {
  if (typeof caches === "undefined" || !("serviceWorker" in navigator)) return;
  try {
    await navigator.serviceWorker.ready;
    const pages = await caches.open(PAGE_CACHES[0]);
    if (await pages.match(HOME)) return;
    // The last version's worker, if still in charge, would answer from its own
    // cache with whoever's page is in it. Emptied, it has to ask the server.
    await caches.delete(PAGE_CACHES[1]);
    const response = await fetch(HOME, { headers: { [SAVE_PAGE_HEADER]: "1" }, cache: "no-store" });
    // A redirect means Home is not theirs to open yet, and a sign-out meanwhile
    // has already emptied this cache.
    if (!response.ok || response.redirected || deviceUser() !== userId || signOutPending()) return;
    await pages.put(HOME, response);
    if (deviceUser() !== userId) await pages.delete(HOME);
  } catch {
    // Only the offline copy is missing, and the next visit tries again.
  }
}

/** Files the device under this person, clearing up after anyone who was here before. */
export async function claimDevice(userId: string) {
  const previous = deviceUser();
  // Switched before anything is awaited, so a late response for the previous
  // person finds that the device is no longer theirs.
  setDeviceUser(userId);
  // Unowned typing is only theirs if nobody else was using the device.
  if (!previous || previous === userId) adoptUnownedItems(userId);
  else removeUnownedItems();

  const trusted = trustedUsers();
  if (previous && previous !== userId && !trusted.includes(previous)) removePersonalItems(previous);
  await Promise.all([
    // Also when nobody is recorded: pages found then could be anyone's, and
    // saveHomeForOffline puts this person's Home back straight afterwards.
    previous === userId ? undefined : deleteSavedPages(),
    deleteCachedDataExcept([...trusted, userId]),
    // Also after a session that ran out, when nobody was recorded as leaving.
    stopPushForOthers(userId),
  ]);
}

/**
 * Closes the device to whoever was using it.
 *
 * Saved figures go unless the person trusts this device. Unfinished typing goes
 * only when they chose to sign out; an expired session is not a decision, so it
 * waits, filed under them, for their return. Entries not yet uploaded are never
 * touched here: they exist nowhere else.
 */
export async function releaseDevice({ signedOutBy }: { signedOutBy?: string | null } = {}) {
  setDeviceUser(null);
  removeUnownedItems();

  const trusted = trustedUsers();
  if (signedOutBy && !trusted.includes(signedOutBy)) removePersonalItems(signedOutBy);
  await Promise.all([deleteSavedPages(), deleteCachedDataExcept(trusted)]);
}
