import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BillsPage from "@/app/(app)/bills/page";
import CalendarPage from "@/app/(app)/calendar/page";
import type { Bill } from "@/lib/bills";
import { setDeviceUser } from "@/lib/device-user";
import { installTestStorage } from "@/lib/test-storage";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "me", name: "Dalitso K" }, accessToken: "token" }, status: "authenticated" }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/bills", useSearchParams: () => new URLSearchParams(), useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));

const today = "2026-12-30";
const bill = (extra: Partial<Bill> = {}): Bill => ({
  id: "rent", name: "Rent", amountMinor: 350000, currency: "ZMW", accountId: "bank", categoryId: "home", frequency: "monthly", nextDue: "2027-01-01", overdueCount: 0, lastPaidOn: null, ...extra,
});
const account = (id: string, name: string) => ({ id, name, currency: "ZMW", accountType: "bank", accountClass: "asset", isActive: true });

let answers: Record<string, unknown>;
const writes = () => mocks.apiCall.mock.calls.filter(([, call]) => call?.method).map(([path, call]) => [call.method, path, call.body]);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(`${today}T10:00:00Z`) });
  installTestStorage();
  setDeviceUser("me");
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  answers = {
    "/v1/bills": { date: today, bills: [bill()] },
    "/v1/accounts": [account("cash", "Cash"), account("bank", "Zanaco")],
    "/v1/categories": [{ id: "home", name: "Home", categoryGroup: "expense" }, { id: "pay", name: "Salary", categoryGroup: "income" }],
    "/v1/businesses": [],
  };
  mocks.apiCall.mockReset().mockImplementation(async (path: string, call?: { method?: string }) => {
    if (call?.method) return {};
    if (!(path in answers)) throw new Error("unreachable");
    return structuredClone(answers[path]);
  });
});

afterEach(() => vi.useRealTimers());

describe("Bills", () => {
  it("pays from the bill's own account and says which due date it was for", async () => {
    render(<BillsPage />);
    fireEvent.click(await screen.findByRole("button", { name: 'Pay "Rent"' }));
    expect(await screen.findByRole("heading", { name: 'Pay "Rent"' })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Save entry" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual(["POST", "/v1/transactions", expect.objectContaining({
      entryKind: "expense_living", amount: 350000, accountId: "bank", categoryId: "home", note: "Rent", billId: "rent", billDueDate: "2027-01-01",
    })]);
    // A second entry in a row would pay the same bill again.
    expect(screen.queryByRole("button", { name: /add another/ })).not.toBeInTheDocument();
  });

  it("skips a date, and takes that back", async () => {
    render(<BillsPage />);
    fireEvent.click(await screen.findByRole("button", { name: 'Skip "Rent" this time' }));
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    await waitFor(() => expect(writes()).toEqual([
      ["POST", "/v1/bills/rent/skip", { date: "2027-01-01", skipped: true }],
      ["POST", "/v1/bills/rent/skip", { date: "2027-01-01", skipped: false }],
    ]));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument());
  });

  it("adds a bill whose amount changes each time", async () => {
    answers["/v1/bills"] = { date: today, bills: [] };
    render(<BillsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "New bill" }));
    const form = within(await screen.findByRole("dialog", { name: "New bill" }));
    fireEvent.change(form.getByLabelText("What it is for"), { target: { value: "ZESCO" } });
    fireEvent.change(form.getByLabelText("Amount (ZMW)"), { target: { value: "lots" } });
    fireEvent.click(form.getByRole("button", { name: "Save bill" }));
    expect(await form.findByRole("alert")).toHaveTextContent("leave it empty");
    fireEvent.change(form.getByLabelText("Amount (ZMW)"), { target: { value: "" } });
    fireEvent.click(form.getByRole("button", { name: "Save bill" }));
    await waitFor(() => expect(writes()).toEqual([["POST", "/v1/bills", { name: "ZESCO", amountMinor: 0, currency: "ZMW", frequency: "monthly", nextDue: today, accountId: "", categoryId: "" }]]));
  });
});

describe("a bill on the calendar", () => {
  it("can be paid on its day, and only once", async () => {
    const one = { billId: "rent", name: "Rent", day: today, amountMinor: 350000, currency: "ZMW", accountId: "bank", categoryId: "home", paid: false };
    answers["/v1/calendar?month=2026-12"] = { date: today, month: "2026-12", tasks: [], hasMoreTasks: false, projects: [], money: [], bills: [one, { ...one, billId: "tv", name: "DStv", paid: true }] };
    render(<CalendarPage />);
    const list = within(await screen.findByRole("region", { name: "Today, Wednesday 30 December" }));
    expect(list.getByText("Bill paid")).toBeInTheDocument();
    expect(list.getAllByRole("button").map((button) => button.getAttribute("aria-label"))).toEqual(['Pay "Rent"']);
    expect(screen.getByRole("button", { name: "Wednesday 30 December, 2 things" })).toBeInTheDocument();
  });
});
