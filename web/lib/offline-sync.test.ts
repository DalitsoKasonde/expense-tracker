import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingTransaction } from "./offline-db";

const store = vi.hoisted(() => ({ items: new Map<string, PendingTransaction>() }));

vi.mock("./offline-db", () => ({
  belongsTo: (item: PendingTransaction, userId?: string) => Boolean(userId) && item.userId === userId,
  getPendingTransactions: () => Promise.resolve([...store.items.values()]),
  deletePendingTransaction: async (id: string) => void store.items.delete(id),
  updatePendingTransaction: async (id: string, change: (item: PendingTransaction) => PendingTransaction) => {
    const item = store.items.get(id);
    if (item) store.items.set(id, change(item));
  },
}));

import { claimPendingEntry, classifyUpload, retryPendingEntry, uploadPendingEntries } from "./offline-sync";

const fetchMock = vi.fn();
const upload = () => uploadPendingEntries({ baseUrl: "/api", token: "t", userId: "me" });

function queue(id: string, extra: Partial<PendingTransaction> = {}) {
  const item: PendingTransaction = {
    id,
    createdAt: store.items.size,
    userId: "me",
    idempotencyKey: `entry:${id}`,
    payload: { transactionDate: "2026-12-20", entryKind: "expense_living", amount: 4321, currency: "ZMW", accountId: "wallet" },
    ...extra,
  };
  store.items.set(id, item);
  return item;
}

const answer = (status: number, body = "") => new Response(body, { status });

describe("uploading queued entries", () => {
  beforeEach(() => {
    store.items.clear();
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  it("keeps an entry the server refuses, with the reason, and still uploads the rest", async () => {
    queue("bad");
    queue("good");
    fetchMock.mockResolvedValueOnce(answer(400, "the account must be active")).mockResolvedValueOnce(answer(201, "{}"));
    expect(await upload()).toEqual({ changed: true, paused: false });
    expect([...store.items.values()]).toEqual([expect.objectContaining({ id: "bad", rejection: "the account must be active" })]);
  });

  it("does not send a refused entry again until the person asks", async () => {
    const item = queue("bad", { rejection: "no" });
    await upload();
    expect(fetchMock).not.toHaveBeenCalled();

    await retryPendingEntry(item, { ...item.payload, accountId: "other" });
    fetchMock.mockResolvedValue(answer(201, "{}"));
    await upload();
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({ accountId: "other" });
    expect(store.items.size).toBe(0);
  });

  it.each([401, 429, 503])("stops on %i without blaming the entry", async (status) => {
    queue("one");
    queue("two");
    fetchMock.mockResolvedValue(answer(status, "later"));
    expect(await upload()).toEqual({ changed: false, paused: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect([...store.items.values()].some((item) => item.rejection)).toBe(false);
  });

  it("sends the same key every time, so a lost response cannot save it twice", async () => {
    queue("one");
    fetchMock.mockRejectedValueOnce(new TypeError("offline")).mockResolvedValueOnce(answer(201, "{}"));
    await upload();
    expect(store.items.size).toBe(1);
    await upload();
    expect(fetchMock.mock.calls.map(([, init]) => init.headers["X-Idempotency-Key"])).toEqual(["entry:one", "entry:one"]);
    expect(store.items.size).toBe(0);
  });

  it("never uploads another person's entry, or one whose owner is unknown until it is claimed", async () => {
    queue("theirs", { userId: "someone-else" });
    const unknown = queue("unknown", { userId: undefined, idempotencyKey: undefined });
    await upload();
    expect(fetchMock).not.toHaveBeenCalled();

    await claimPendingEntry(unknown, "me");
    fetchMock.mockResolvedValue(answer(201, "{}"));
    await upload();
    expect([...store.items.keys()]).toEqual(["theirs"]);
  });

  it("reads a reused SMS key as already recorded, but asks about any other", () => {
    const message = "idempotency key validation failed: idempotency key reused with different request";
    expect(classifyUpload(400, message, "catch-up:sms-MP1").kind).toBe("recorded");
    expect(classifyUpload(400, message, "entry:1").kind).toBe("rejected");
  });
});
