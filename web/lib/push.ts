/** Notifications on this phone or computer: whether it can have them, and turning them on and off. */

export type PushSettings = { bills: boolean; tasks: boolean; runningShort: boolean; bonds: boolean; amounts: boolean };
export type PushDevice = { id: string; name: string; since: string; /** What a browser tells its own by. */ fingerprint: string };
export type PushState = { publicKey: string; settings: PushSettings; devices: PushDevice[] };

/** What stands in the way, if anything does. */
export type PushSupport = "ready" | "blocked" | "needs-home-screen" | "unsupported";

/** Who turned notifications on here, and for which address, so that the next person is not told their business. */
const OWNER_KEY = "expenses.pushOwner";
type Owner = { userId: string; fingerprint: string };

const agent = () => (typeof navigator === "undefined" ? "" : navigator.userAgent);
// An iPad calls itself a Mac, but a Mac has no touch screen.
const isApplePhone = () => /iPhone|iPad|iPod/.test(agent()) || (/Macintosh/.test(agent()) && navigator.maxTouchPoints > 1);

export function pushSupport(): PushSupport {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return isApplePhone() ? "needs-home-screen" : "unsupported";
  return Notification.permission === "denied" ? "blocked" : "ready";
}

export const isPhone = () => isApplePhone() || /Android/.test(agent());

/** "Android, Chrome": enough to tell one's own devices apart. */
export function deviceName(userAgent = agent(), applePhone = isApplePhone()) {
  const system = /iPhone/.test(userAgent) ? "iPhone" : applePhone ? "iPad" : /Android/.test(userAgent) ? "Android" : /Windows/.test(userAgent) ? "Windows" : /Mac/.test(userAgent) ? "Mac" : /Linux/.test(userAgent) ? "Linux" : "";
  // Each of these also names the ones after it.
  const browser = /Edg/.test(userAgent) ? "Edge" : /SamsungBrowser/.test(userAgent) ? "Samsung Internet" : /OPR/.test(userAgent) ? "Opera" : /Firefox|FxiOS/.test(userAgent) ? "Firefox" : /Chrome|CriOS/.test(userAgent) ? "Chrome" : /Safari/.test(userAgent) ? "Safari" : "";
  return [system, browser].filter(Boolean).join(", ") || "A browser";
}

export async function fingerprintOf(endpoint: string) {
  const sum = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(sum), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function readOwner(): Owner | null {
  try {
    const kept = JSON.parse(window.localStorage.getItem(OWNER_KEY) ?? "null") as Owner | null;
    return kept?.userId ? kept : null;
  } catch {
    return null;
  }
}

function keepOwner(owner: Owner | null) {
  try {
    if (owner) window.localStorage.setItem(OWNER_KEY, JSON.stringify(owner));
    else window.localStorage.removeItem(OWNER_KEY);
  } catch {
    // Storage is blocked. The server still sends only to whoever asked last.
  }
}

function keyBytes(key: string) {
  const text = atob(key.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(text, (letter) => letter.charCodeAt(0));
}

const sameKey = (kept: ArrayBuffer | null | undefined, wanted: Uint8Array) => {
  const bytes = kept ? new Uint8Array(kept) : null;
  return bytes?.length === wanted.length && bytes.every((byte, index) => byte === wanted[index]);
};

const text = (value: ArrayBuffer | null) => btoa(String.fromCharCode(...new Uint8Array(value ?? new ArrayBuffer(0)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** The worker that will show them. It never arrives where it was not allowed to install. */
function worker(): Promise<ServiceWorkerRegistration> {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error("This browser could not get ready for notifications. Reload the page and try again.")), 8_000)),
  ]);
}

/** The fingerprint of this browser's own address, if it has one. */
export async function currentFingerprint() {
  if (pushSupport() !== "ready") return null;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  return subscription ? fingerprintOf(subscription.endpoint) : null;
}

export type SaveDevice = (device: { endpoint: string; p256dh: string; auth: string; name: string }) => Promise<boolean>;

/** Gets an address for this browser and has the server keep it. Asks for permission if it has not been given. */
export async function turnOnPush(publicKey: string, userId: string, save: SaveDevice): Promise<boolean> {
  // First, and before anything is waited for: an iPhone only lets the question
  // be asked as the direct answer to a tap.
  if (Notification.permission !== "granted" && (await Notification.requestPermission()) !== "granted") throw new Error("Notifications were not allowed.");
  const registration = await worker();
  const key = keyBytes(publicKey);
  let subscription = await registration.pushManager.getSubscription();
  // Tied to another key, it would refuse everything this server sends.
  if (subscription && !sameKey(subscription.options.applicationServerKey, key)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  const saved = await save({ endpoint: subscription.endpoint, p256dh: text(subscription.getKey("p256dh")), auth: text(subscription.getKey("auth")), name: deviceName() });
  if (saved) keepOwner({ userId, fingerprint: await fingerprintOf(subscription.endpoint) });
  return saved;
}

/**
 * Stops this browser showing anything more. The server is not asked: the next
 * thing it sends is answered with "gone", and it forgets the address.
 */
export async function turnOffPush() {
  keepOwner(null);
  try {
    const registration = await navigator.serviceWorker?.getRegistration();
    const subscription = await registration?.pushManager?.getSubscription();
    await subscription?.unsubscribe();
    for (const shown of (await registration?.getNotifications?.()) ?? []) shown.close();
  } catch (error) {
    console.error("Could not turn notifications off:", error);
  }
}

/** For when someone signs in: what the last person turned on here stops. */
export async function stopPushForOthers(userId: string) {
  const owner = readOwner();
  if (owner && owner.userId !== userId) await turnOffPush();
}

/** Browsers now and then change the address. True when this one has, and has to be told to the server again. */
export async function pushNeedsRenewing(userId: string) {
  const owner = readOwner();
  if (owner?.userId !== userId || pushSupport() !== "ready" || Notification.permission !== "granted") return false;
  return (await currentFingerprint()) !== owner.fingerprint;
}
