import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const signedIn = { data: { accessToken: "t", user: { id: "me" } }, status: "authenticated" };
  return { queue: vi.fn(), cached: vi.fn(), fetch: vi.fn(), signedIn, session: signedIn as { data: unknown; status: string } };
});
vi.mock("next-auth/react", () => ({ useSession: () => mocks.session }));
vi.mock("./device-user", () => ({ deviceUser: () => "me" }));
vi.mock("./offline-db", () => ({ queuePendingTransaction: mocks.queue, getCachedData: mocks.cached, setCachedData: vi.fn() }));

import { useEffect } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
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

describe("asking before it is known who is signed in", () => {
  const answer = () => Promise.resolve(new Response(JSON.stringify([1])));
  const loading = { data: null, status: "loading" };
  const flush = () => act(async () => undefined);

  beforeEach(() => {
    mocks.session = loading;
    mocks.fetch.mockReset().mockImplementation(answer);
    vi.stubGlobal("fetch", mocks.fetch);
  });
  afterEach(() => {
    mocks.session = mocks.signedIn;
  });

  it("waits, and then asks as that person", async () => {
    const { result, rerender } = renderHook(() => useApiCall());
    const early = result.current("/v1/accounts");
    await flush();
    expect(mocks.fetch).not.toHaveBeenCalled();

    mocks.session = mocks.signedIn;
    rerender();
    await expect(early).resolves.toEqual([1]);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch.mock.calls[0][1].headers.Authorization).toBe("Bearer t");
  });

  it("asks once when the page asks again as the session arrives", async () => {
    const answers: unknown[] = [];
    const { rerender } = renderHook(() => {
      const apiCall = useApiCall();
      useEffect(() => void apiCall("/v1/accounts").then((found) => answers.push(found)), [apiCall]);
    });
    await flush();
    mocks.session = mocks.signedIn;
    rerender();
    await waitFor(() => expect(answers).toEqual([[1], [1]]));
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
  });

  it("sends every save, even from something closed in the meantime", async () => {
    const page = renderHook(() => useApiCall());
    const form = renderHook(() => useApiCall());
    const saves = [1, 2].map(() => form.result.current("/v1/notes", { method: "POST", body: { title: "a" } }));
    form.unmount();
    mocks.session = mocks.signedIn;
    page.rerender();
    await Promise.all(saves);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });

  it("still opens the saved figures when there is no connection to ask over", async () => {
    mocks.fetch.mockRejectedValue(new TypeError("offline"));
    mocks.cached.mockResolvedValue({ data: [7], timestamp: 1 });
    const { result, rerender } = renderHook(() => useApiCall());
    const early = result.current("/v1/accounts");
    mocks.session = { data: null, status: "unauthenticated" };
    rerender();
    await expect(early).resolves.toEqual([7]);
  });

  it("does not hand one answer to a later question", async () => {
    mocks.session = mocks.signedIn;
    const { result } = renderHook(() => useApiCall());
    await Promise.all([result.current("/v1/accounts"), result.current("/v1/accounts")]);
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
  });
});
