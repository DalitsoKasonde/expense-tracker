import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "@/lib/api-error";
import TransactionsPage from "./page";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn(), pending: vi.fn(), session: { data: { accessToken: "token", user: { id: "me" } } } }));

vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));
vi.mock("@/lib/offline-db", () => ({ getPendingTransactions: mocks.pending, belongsTo: () => true }));
vi.mock("next-auth/react", () => ({ useSession: () => mocks.session }));
vi.mock("@/components/add-entry-button", () => ({ AddEntryButton: () => null }));

const entry = (id: string, note: string, entryKind = "expense_living") => ({ id, note, entryKind, transactionDate: "2026-03-01", amount: 100, currency: "ZMW", accountId: "a" });
const recent = [entry("1", "Shoprite"), entry("2", "Salary", "income_earned")];
let search: (path: string) => Promise<unknown>;

const type = (text: string) => fireEvent.change(screen.getByLabelText("Search"), { target: { value: text } });
const searches = () => mocks.apiCall.mock.calls.map(([path]) => path as string).filter((path) => path.startsWith("/v1/activity"));

describe("Activity", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.pending.mockResolvedValue([]);
    search = () => Promise.resolve({ items: [], total: 0 });
    mocks.apiCall.mockImplementation((path: string) => {
      if (path.includes("q=")) return search(path);
      if (path.startsWith("/v1/activity")) return Promise.resolve({ items: recent, total: 342 });
      return Promise.resolve([]);
    });
  });

  it("finds an entry that is not among the latest ones", async () => {
    search = () => Promise.resolve({ items: [entry("old", "Plumber deposit")], total: 1 });
    render(<TransactionsPage />);
    await screen.findByText("Shoprite");
    type("plum");
    type("plumber");
    expect(await screen.findByText("Plumber deposit")).toBeTruthy();
    expect(screen.queryByText("Shoprite")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("1 entry");
    // Typing asks once, when it pauses, and a search leaves no copy behind.
    expect(searches()).toEqual(["/v1/activity?limit=100", "/v1/activity?limit=100&q=plumber"]);
    expect(mocks.apiCall).toHaveBeenLastCalledWith("/v1/activity?limit=100&q=plumber", { keepCopy: false });
  });

  it("says how many entries there are and shows more when asked", async () => {
    render(<TransactionsPage />);
    expect(await screen.findByText("Showing 2 of 342 entries")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(searches()).toContain("/v1/activity?limit=200"));
  });

  it("does not say nothing matches while still searching, or when the search failed", async () => {
    let fail: (reason: Error) => void = () => {};
    search = () => new Promise((_, reject) => { fail = reject; });
    render(<TransactionsPage />);
    await screen.findByText("Shoprite");
    type("plumber");
    expect(screen.getByRole("status").textContent).toBe("Searching…");
    await waitFor(() => expect(searches()).toHaveLength(2));
    fail(new ApiRequestError("failed to load activity", 500));
    expect((await screen.findByRole("alert")).textContent).toBe("failed to load activity");
    expect(screen.queryByText("No matching transactions")).toBeNull();
    expect(screen.queryByText("Shoprite")).toBeNull();
  });

  it("searches the saved entries while offline, and says so", async () => {
    search = () => Promise.reject(new Error("Could not reach the API"));
    render(<TransactionsPage />);
    await screen.findByText("Shoprite");
    type("salary");
    expect(await screen.findByText("You are offline, so only the 2 entries saved on this device were searched. 1 found.")).toBeTruthy();
    expect(screen.getByText("Salary")).toBeTruthy();
    expect(screen.queryByText("Shoprite")).toBeNull();
  });

  it("ignores the answer to an earlier search that arrives late", async () => {
    const answers: Record<string, (value: unknown) => void> = {};
    search = (path) => new Promise((resolve) => { answers[path.split("q=")[1]] = resolve; });
    render(<TransactionsPage />);
    await screen.findByText("Shoprite");
    type("first");
    await waitFor(() => expect(answers.first).toBeDefined());
    type("second");
    await waitFor(() => expect(answers.second).toBeDefined());
    answers.second({ items: [entry("b", "Second")], total: 1 });
    await screen.findByText("Second");
    answers.first({ items: [entry("a", "First")], total: 1 });
    await Promise.resolve();
    expect(screen.queryByText("First")).toBeNull();
  });

  it("lists only entries waiting to upload under Pending", async () => {
    mocks.pending.mockResolvedValue([{ id: "local", payload: entry("local", "Bus fare") }]);
    render(<TransactionsPage />);
    await screen.findByText("Bus fare");
    fireEvent.change(screen.getByLabelText("Direction"), { target: { value: "pending" } });
    await waitFor(() => expect(screen.queryByText("Shoprite")).toBeNull());
    expect(screen.getByText("Bus fare")).toBeTruthy();
    expect(searches()).toHaveLength(1);
  });
});
