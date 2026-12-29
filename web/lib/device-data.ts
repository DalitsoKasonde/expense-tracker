import {
  adoptUnownedItems,
  deviceUser,
  removePersonalItems,
  removeUnownedItems,
  setDeviceUser,
  trustedUsers,
} from "./device-user";
import { deleteCachedDataExcept } from "./offline-db";

/**
 * The first must match PAGE_CACHE in public/sw.js. The second held pages and
 * images together, and is still written to until the new worker takes over.
 */
const PAGE_CACHES = ["expenses-pages", "expenses-v0.4"];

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

/** Files the device under this person, clearing up after anyone who was here before. */
export async function claimDevice(userId: string) {
  const previous = deviceUser();
  // Switched before anything is awaited, so a late response for the previous
  // person finds that the device is no longer theirs.
  setDeviceUser(userId);
  adoptUnownedItems(userId);

  const trusted = trustedUsers();
  if (previous && previous !== userId && !trusted.includes(previous)) removePersonalItems(previous);
  await Promise.all([
    previous === userId ? undefined : deleteSavedPages(),
    deleteCachedDataExcept([...trusted, userId]),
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
