import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queue: vi.fn(), fetch: vi.fn() }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { accessToken: "t", user: { id: "me" } } }) }));
vi.mock("./offline-db", () => ({ queuePendingTransaction: mocks.queue, getCachedData: vi.fn(), setCachedData: vi.fn() }));

import { renderHook } from "@testing-library/react";
import { useApiCall } from "./client-api";

const body = { transactionDate: "2026-12-20", entryKind: "expense_living", amount: 100, currency: "ZMW" };

describe("saving an entry without a connection", () => {
  beforeEach(() => {
    mocks.queue.mockReset();
    mocks.fetch.mockReset().mockRejectedValue(new TypeError("offline"));
    vi.stubGlobal("fetch", mocks.fetch);
  });

  it("queues it under the key already sent, and under the person who made it", async () => {
    mocks.queue.mockResolvedValue("local_1");
    const { result } = renderHook(() => useApiCall());
    await expect(result.current("/v1/transactions", { method: "POST", body })).resolves.toMatchObject({ isPending: true });
    const sent = mocks.fetch.mock.calls[0][1].headers["X-Idempotency-Key"];
    expect(sent).toMatch(/^entry:[0-9a-f]{32}$/);
    expect(mocks.queue).toHaveBeenCalledWith(body, { idempotencyKey: sent, userId: "me" });
  });

  it("keeps a key the caller chose", async () => {
    const { result } = renderHook(() => useApiCall());
    await result.current("/v1/transactions", { method: "POST", body, headers: { "X-Idempotency-Key": "catch-up:1" } });
    expect(mocks.queue).toHaveBeenCalledWith(body, expect.objectContaining({ idempotencyKey: "catch-up:1" }));
  });

  it("does not claim to have saved an entry the device could not keep", async () => {
    mocks.queue.mockRejectedValue(new Error("quota"));
    const { result } = renderHook(() => useApiCall());
    await expect(result.current("/v1/transactions", { method: "POST", body })).rejects.toThrow(/could not keep the entry/);
  });
});
