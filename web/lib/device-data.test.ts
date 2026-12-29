import "fake-indexeddb/auto";
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: { data: null as null | { accessToken: string; user: { id: string } } },
  nextAuthSignOut: vi.fn(),
}));
vi.mock("next-auth/react", () => ({ useSession: () => mocks.session, signOut: mocks.nextAuthSignOut }));

import { finishSignOut, readSessionState, signOutEverywhere } from "./browser-auth";
import { loadDraft, saveDraft, type CatchUpRow } from "./catch-up";
import { useApiCall } from "./client-api";
import { claimDevice, releaseDevice } from "./device-data";
import { beginSignOut, completeSignOut, deviceUser, setDeviceTrusted, signOutPending } from "./device-user";
import { recallAccountForEntryKind, rememberAccountForEntryKind } from "./entry-preferences";
import { getCachedData, getPendingTransactions, initDb, setCachedData } from "./offline-db";
import { readDraft, writeDraft } from "./plan-drafts";
import { clearSavedFigures, oldestSavedFigures } from "./saved-figures";
import { installTestStorage } from "./test-storage";

/**
 * Two made-up people, Ana and Ben, sharing one browser. Everything below runs
 * on a real (in-memory) IndexedDB, because the promise is about what is left in
 * it, not about which functions were called.
 */
const PATH = "/v1/accounts";
const anaFigures = [{ id: "ana-account", balance: 987_654 }];
const row: CatchUpRow = {
  id: "row-1", kind: "expense_living", transactionDate: "2026-12-20", amount: "45", accountId: "ana-account",
  categoryId: "food", transactionFee: "", note: "Ana's lunch",
};

let store: Map<string, string>;
let online: boolean;
let serverSession: "ana" | "ben" | null;
let logoutStatus: number;
const deletedCaches = vi.fn();

function signInAs(user: "ana" | "ben" | null) {
  serverSession = user;
  mocks.session = { data: user ? { accessToken: `${user}-token`, user: { id: user } } : null };
}

async function call<T>(path: string, options?: Parameters<ReturnType<typeof useApiCall>>[1]) {
  const { result } = renderHook(() => useApiCall());
  return result.current<T>(path, options);
}

async function everythingCached(): Promise<string> {
  const db = await initDb();
  return new Promise((resolve) => {
    const request = db.transaction("cache").objectStore("cache").getAll();
    request.onsuccess = () => resolve(JSON.stringify(request.result));
  });
}

async function putRaw(name: "cache" | "pending_transactions", value: unknown) {
  const db = await initDb();
  await new Promise<void>((resolve) => {
    const transaction = db.transaction(name, "readwrite");
    transaction.objectStore(name).put(value);
    transaction.oncomplete = () => resolve();
  });
}

async function anaUsesTheApp() {
  signInAs("ana");
  await claimDevice("ana");
  await call(PATH);
  await vi.waitFor(async () => expect(await everythingCached()).toContain("ana-account"));
  saveDraft([row]);
  rememberAccountForEntryKind("expense_living", "ana-account");
}

beforeEach(async () => {
  store = installTestStorage();
  const db = await initDb();
  await new Promise<void>((resolve) => {
    const transaction = db.transaction(["cache", "pending_transactions"], "readwrite");
    transaction.objectStore("cache").clear();
    transaction.objectStore("pending_transactions").clear();
    transaction.oncomplete = () => resolve();
  });
  completeSignOut();
  clearSavedFigures();
  online = true;
  logoutStatus = 204;
  signInAs(null);
  deletedCaches.mockReset().mockResolvedValue(true);
  vi.stubGlobal("caches", { delete: deletedCaches });
  mocks.nextAuthSignOut.mockReset().mockImplementation(async () => {
    if (!online) throw new TypeError("offline");
    serverSession = null;
  });
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (!online) throw new TypeError("offline");
    if (url.endsWith("/v1/auth/logout")) return new Response(null, { status: logoutStatus });
    if (url === "/api/auth/session") return Response.json(serverSession ? { user: { id: serverSession } } : {});
    return Response.json(serverSession === "ana" ? anaFigures : [{ id: "ben-account", balance: 1 }]);
  }));
});

describe("signing out on a device that is not trusted", () => {
  it("leaves none of the person's figures, typing or choices behind", async () => {
    await anaUsesTheApp();
    await signOutEverywhere();

    expect(await everythingCached()).toBe("[]");
    expect([...store.values()].join()).not.toMatch(/ana/i);
    expect(deletedCaches).toHaveBeenCalledWith("expenses-pages");
    expect(signOutPending()).toBe(false);
  });

  it("keeps entries that were never uploaded, still filed under their owner", async () => {
    await anaUsesTheApp();
    online = false;
    await call("/v1/transactions", { method: "POST", body: { transactionDate: "2026-12-20", entryKind: "expense_living", amount: 100, currency: "ZMW" } });
    online = true;
    await signOutEverywhere();

    expect(await getPendingTransactions()).toMatchObject([{ userId: "ana", payload: { amount: 100 } }]);
  });

  it("does not let a response that arrives late put figures back", async () => {
    await anaUsesTheApp();
    await signOutEverywhere();
    await setCachedData("ana", PATH, anaFigures);

    expect(await everythingCached()).toBe("[]");
  });
});

describe("signing out with words in a note that were never saved", () => {
  const ask = vi.fn();
  beforeEach(() => { ask.mockReset(); window.confirm = ask; });
  const type = () => writeDraft("note:new:a", { fields: { body: "On the bus" }, at: 1 });

  it("asks first, and stays signed in when told no", async () => {
    await anaUsesTheApp();
    type();
    ask.mockReturnValue(false);
    await signOutEverywhere();
    expect(deviceUser()).toBe("ana");
    expect(readDraft("note:new:a")).not.toBeNull();

    ask.mockReturnValue(true);
    await signOutEverywhere();
    expect(deviceUser()).toBeNull();
    expect([...store.values()].join()).not.toContain("On the bus");
  });

  it("does not ask on a trusted device, which keeps them", async () => {
    await anaUsesTheApp();
    setDeviceTrusted("ana", true);
    type();
    await signOutEverywhere();
    expect(ask).not.toHaveBeenCalled();
    expect([...store.values()].join()).toContain("On the bus");
  });
});

describe("signing out on a trusted device", () => {
  it("keeps the person's data, shows it to nobody, and gives it back when they return", async () => {
    await anaUsesTheApp();
    setDeviceTrusted("ana", true);
    await signOutEverywhere();
    signInAs(null);
    online = false;

    await expect(call(PATH)).rejects.toThrow(/Could not reach/);
    expect(loadDraft()).toEqual([]);

    signInAs("ana");
    await claimDevice("ana");
    await expect(call(PATH)).resolves.toEqual(anaFigures);
    expect(loadDraft()).toMatchObject([{ note: "Ana's lunch" }]);
    expect(recallAccountForEntryKind("expense_living")).toBe("ana-account");
  });

  it("does not extend one person's trust to the next", async () => {
    setDeviceTrusted("ben", true);
    await anaUsesTheApp();
    await signOutEverywhere();

    expect(await everythingCached()).toBe("[]");
  });
});

describe("a second person on the same device", () => {
  it.each([["trusted", true], ["not trusted", false]])("never sees the first one's data offline (%s)", async (_, trusted) => {
    await anaUsesTheApp();
    setDeviceTrusted("ana", trusted);
    // Ana's session ran out; she never signed out.
    signInAs("ben");
    await claimDevice("ben");
    online = false;

    await expect(call(PATH)).rejects.toThrow(/Could not reach/);
    expect(loadDraft()).toEqual([]);
    expect(recallAccountForEntryKind("expense_living")).toBeUndefined();
    expect((await everythingCached()).includes("ana-account")).toBe(trusted);
  });
});

describe("an offline sign-out", () => {
  it("clears the device now and stays pending until the server has been told", async () => {
    await anaUsesTheApp();
    online = false;
    await signOutEverywhere();

    expect(await everythingCached()).toBe("[]");
    expect(deviceUser()).toBeNull();
    expect(signOutPending()).toBe(true);
    expect(serverSession).toBe("ana");

    online = true;
    await expect(finishSignOut()).resolves.toBe(true);
    expect(serverSession).toBeNull();
    expect(signOutPending()).toBe(false);
  });

  it("signs out again when a late session reply has put the cookie back", async () => {
    await anaUsesTheApp();
    mocks.nextAuthSignOut.mockImplementationOnce(async () => {});
    await signOutEverywhere();

    expect(mocks.nextAuthSignOut).toHaveBeenCalledTimes(2);
    expect(serverSession).toBeNull();
    expect(signOutPending()).toBe(false);
  });

  it("is not called finished while the API still accepts the browser", async () => {
    await anaUsesTheApp();
    logoutStatus = 429;
    await signOutEverywhere();

    expect(signOutPending()).toBe(true);
    expect(mocks.nextAuthSignOut).not.toHaveBeenCalled();
  });
});

describe("using the app offline", () => {
  it("still shows a signed-in person their own figures, marked with when they were saved", async () => {
    await anaUsesTheApp();
    // Opened without a connection, next-auth has no session to give.
    mocks.session = { data: null };
    online = false;

    await expect(call(PATH)).resolves.toEqual(anaFigures);
    expect(oldestSavedFigures()).toBe((await getCachedData("ana", PATH))?.timestamp);

    online = true;
    await call(PATH);
    expect(oldestSavedFigures()).toBeNull();
  });

  it("files an entry made without a session under whoever is using the device", async () => {
    await anaUsesTheApp();
    mocks.session = { data: null };
    online = false;
    await call("/v1/transactions", { method: "POST", body: { transactionDate: "2026-12-20", entryKind: "expense_living", amount: 100, currency: "ZMW" } });

    expect(await getPendingTransactions()).toMatchObject([{ userId: "ana" }]);
  });

  it("saves nothing before it knows whose response it is", async () => {
    await call(PATH);
    expect(await everythingCached()).toBe("[]");
  });
});

describe("an expired session", () => {
  it("clears saved figures but keeps unfinished typing for the person's return", async () => {
    await anaUsesTheApp();
    await releaseDevice();

    expect(await everythingCached()).toBe("[]");
    expect(loadDraft()).toEqual([]);
    await claimDevice("ana");
    expect(loadDraft()).toMatchObject([{ note: "Ana's lunch" }]);
  });
});

it("treats a session as over once its API token has run out, whatever next-auth says", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ user: { id: "ana" }, error: "RefreshAccessTokenError", expired: true })));
  await expect(readSessionState()).resolves.toBe("signed-out");
  // A refresh that failed because the API was unreachable is not an ending.
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ user: { id: "ana" }, error: "RefreshAccessTokenError", expired: false })));
  await expect(readSessionState()).resolves.toBe("signed-in");
});

it("offers another try when a sign-out request never gets an answer", async () => {
  await anaUsesTheApp();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    mocks.nextAuthSignOut.mockReturnValue(new Promise(() => {}));
    beginSignOut();
    const attempt = finishSignOut();
    await vi.waitFor(() => expect(mocks.nextAuthSignOut).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(attempt).resolves.toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

describe("updating from a version that did not record owners", () => {
  it("drops unowned figures, keeps queued entries, and files typing under the signed-in person", async () => {
    await putRaw("cache", { key: PATH, data: anaFigures, timestamp: 1 });
    await putRaw("pending_transactions", { id: "local_1", createdAt: 1, payload: { amount: 5 } });
    store.set("expenses.catchUpDraft", JSON.stringify([row]));
    await claimDevice("ana");

    expect(await everythingCached()).toBe("[]");
    expect(await getPendingTransactions()).toHaveLength(1);
    expect(loadDraft()).toMatchObject([{ note: "Ana's lunch" }]);
    expect(store.has("expenses.catchUpDraft")).toBe(false);
  });
});

it("does not hand one person's unowned typing to the next", async () => {
  await anaUsesTheApp();
  store.set("expenses.catchUpDraft", JSON.stringify([row]));
  await claimDevice("ben");
  expect(loadDraft()).toEqual([]);
  expect(store.has("expenses.catchUpDraft")).toBe(false);
});

it("clears saved pages for anyone but the person already using the device", async () => {
  await claimDevice("ana");
  expect(deletedCaches).toHaveBeenCalledWith("expenses-pages");
  deletedCaches.mockClear();
  await claimDevice("ana");
  expect(deletedCaches).not.toHaveBeenCalled();
  await claimDevice("ben");
  expect(deletedCaches).toHaveBeenCalledWith("expenses-pages");
});

it("keeps nothing personal when the browser blocks storage", async () => {
  const blocked = () => { throw new Error("blocked"); };
  Object.defineProperty(window, "localStorage", { configurable: true, value: { getItem: blocked, setItem: blocked, removeItem: blocked } });
  signInAs("ana");
  await claimDevice("ana");
  await call(PATH);
  await signOutEverywhere();

  expect(await everythingCached()).toBe("[]");
  expect(serverSession).toBeNull();
  expect(signOutPending()).toBe(false);
});
