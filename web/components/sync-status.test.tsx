import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ pending: vi.fn(), remove: vi.fn(), retry: vi.fn(), claim: vi.fn(), upload: vi.fn() }));
const session: { data: null | { accessToken: string; user: { id: string } } } = { data: { accessToken: "t", user: { id: "me" } } };
vi.mock("next-auth/react", () => ({ useSession: () => session }));
vi.mock("@/lib/client-api", () => ({ getApiBaseUrl: () => "/api", useApiCall: () => () => Promise.resolve([]) }));
vi.mock("@/lib/offline-db", () => ({
  belongsTo: (item: { userId?: string }, userId?: string) => item.userId === userId,
  getPendingTransactions: mocks.pending,
  deletePendingTransaction: mocks.remove,
}));
vi.mock("@/lib/offline-sync", () => ({ retryPendingEntry: mocks.retry, claimPendingEntry: mocks.claim, uploadPendingEntries: mocks.upload }));

import { clearSavedFigures, noteSavedFigures } from "@/lib/saved-figures";
import { SyncStatus } from "./sync-status";

const entry = (id: string, extra: object) => ({
  id, createdAt: 1, payload: { transactionDate: "2026-12-20", entryKind: "expense_living", amount: 4321, currency: "ZMW", note: id }, ...extra,
});

describe("SyncStatus", () => {
  beforeEach(() => {
    Object.values(mocks).forEach((mock) => mock.mockReset().mockResolvedValue(undefined));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}", { status: 200 })));
  });

  it("shows a refused entry with its reason, and discards it only after confirming", async () => {
    mocks.pending.mockResolvedValue([entry("Lunch", { userId: "me", rejection: "the account must be active" })]);
    render(<SyncStatus />);
    fireEvent.click(await screen.findByRole("button", { name: "1 entry needs your attention" }));
    expect(screen.getByText("the account must be active")).toBeInTheDocument();
    expect(mocks.upload).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Discard Lunch" }));
    expect(mocks.remove).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Discard entry" }));
    await waitFor(() => expect(mocks.remove).toHaveBeenCalledWith("Lunch"));
  });

  it("asks before saving entries of unknown owner and never mentions another person's", async () => {
    mocks.pending.mockResolvedValue([entry("Old", {}), entry("Private", { userId: "someone-else" })]);
    render(<SyncStatus />);
    fireEvent.click(await screen.findByRole("button", { name: "1 entry needs your attention" }));
    expect(screen.queryByText("Private")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save Old to my account" }));
    await waitFor(() => expect(mocks.claim).toHaveBeenCalledWith(expect.objectContaining({ id: "Old" }), "me"));
  });

  it("tells open pages to reload once entries have been uploaded", async () => {
    const refreshed = vi.fn();
    window.addEventListener("expense-tracker:entries-changed", refreshed);
    mocks.pending.mockResolvedValue([entry("Lunch", { userId: "me" })]);
    mocks.upload.mockImplementation(async () => {
      mocks.pending.mockResolvedValue([]);
      return { changed: true, paused: false };
    });
    render(<SyncStatus />);
    await waitFor(() => expect(refreshed).toHaveBeenCalled());
    window.removeEventListener("expense-tracker:entries-changed", refreshed);
  });

  it("says when saved figures date from, even with no session to go by", async () => {
    const signedIn = session.data;
    session.data = null;
    try {
      render(<SyncStatus />);
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
      act(() => noteSavedFigures("/v1/accounts", new Date(2026, 11, 28, 14, 5).getTime()));
      expect(screen.getByRole("status")).toHaveTextContent(/Showing figures saved .*28/);
      act(() => clearSavedFigures());
      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    } finally {
      session.data = signedIn;
    }
  });
});
