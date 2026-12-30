import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import CalendarPage from "@/app/(app)/calendar/page";
import { setDeviceUser } from "@/lib/device-user";
import { addMonths, monthDays, type Calendar, type CalendarTask } from "@/lib/planning";
import { installTestStorage } from "@/lib/test-storage";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn(), query: "" }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "me", name: "Dalitso K" } }, status: "authenticated" }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/calendar", useSearchParams: () => new URLSearchParams(mocks.query), useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));

// A Tuesday.
const today = "2026-12-29";
const task = (id: string, day: string, extra: Partial<CalendarTask> = {}): CalendarTask => ({
  id, day, projectId: null, projectName: null, projectArea: null, parentId: null, parentTitle: null, title: id, details: "", status: "todo",
  dueDate: day, focusDate: null, completedAt: null, subtaskCount: 0, doneSubtaskCount: 0, updatedAt: "1", ...extra,
});
const calendar = (extra: Partial<Calendar> = {}): Calendar => ({ date: today, month: "2026-12", tasks: [], hasMoreTasks: false, projects: [], money: [], ...extra });

let answers: Record<string, unknown>;
let write: () => unknown;
const writes = () => mocks.apiCall.mock.calls.filter(([, call]) => call?.method).map(([path, call]) => [call.method, path, call.body]);
const day = (name: RegExp) => screen.getByRole("button", { name });
const list = (name: string) => screen.findByRole("region", { name });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(`${today}T10:00:00Z`) });
  installTestStorage();
  setDeviceUser("me");
  mocks.query = "";
  write = () => ({});
  answers = { "/v1/calendar?month=2026-12": calendar() };
  mocks.apiCall.mockReset().mockImplementation(async (path: string, call?: { method?: string }) => {
    if (call?.method) return write();
    if (!(path in answers)) throw new Error("unreachable");
    return structuredClone(answers[path]);
  });
});

afterEach(() => vi.useRealTimers());

describe("the days of a month", () => {
  it("are whole weeks, from a Monday to a Sunday", () => {
    const december = monthDays("2026-12");
    expect([december[0], december.at(-1), december.length]).toEqual(["2026-11-30", "2027-01-03", 35]);
    expect(monthDays("2027-02")).toHaveLength(28);
    expect(monthDays("2026-11")).toHaveLength(42);
    expect([addMonths("2026-12", 1), addMonths("2027-01", -1)]).toEqual(["2027-01", "2026-12"]);
  });
});

describe("Calendar", () => {
  it("opens on today and lists the day that is chosen", async () => {
    answers["/v1/calendar?month=2026-12"] = calendar({ tasks: [task("invoice", today), task("flights", "2026-12-31")], projects: [{ id: "roof", name: "Roof", day: "2026-12-31" }] });
    render(<CalendarPage />);
    expect(screen.getByRole("heading", { level: 1, name: "December 2026" })).toBeInTheDocument();
    expect(within(await list("Today, Tuesday 29 December")).getByRole("link", { name: /invoice/ })).toHaveAttribute("href", "/tasks/invoice");
    expect(screen.queryByRole("link", { name: "Today" })).not.toBeInTheDocument();
    fireEvent.click(day(/^Thursday 31 December, 2 things$/));
    const thursday = await list("Thursday 31 December");
    expect(within(thursday).getByRole("link", { name: /flights/ })).toBeInTheDocument();
    expect(within(thursday).getByRole("link", { name: /Roof/ })).toHaveAttribute("href", "/projects/roof");
    fireEvent.click(day(/^Wednesday 30 December$/));
    expect(within(await list("Wednesday 30 December")).getByText("Nothing on this day.")).toBeInTheDocument();
  });

  it("does not call bond money received until it is confirmed", async () => {
    const coupon = { assetId: "bond", name: "Bond 2030", kind: "coupon" as const, amountMinor: 90_000, currency: "ZMW" };
    answers["/v1/calendar?month=2026-12"] = calendar({ money: [
      { ...coupon, id: "a", day: "2026-12-03", received: true },
      { ...coupon, id: "b", day: "2026-12-10", received: false },
      { ...coupon, id: "c", day: "2026-12-31", received: false, kind: "principal_redemption" },
    ] });
    render(<CalendarPage />);
    await list("Today, Tuesday 29 December");
    fireEvent.click(day(/^Thursday 3 December/));
    expect(screen.getByText("Coupon received")).toBeInTheDocument();
    expect(screen.getByText(/900\.00/)).toBeInTheDocument();
    fireEvent.click(day(/^Thursday 10 December/));
    expect(screen.getByText("Coupon was expected. Not confirmed yet")).toBeInTheDocument();
    fireEvent.click(day(/^Thursday 31 December/));
    expect(screen.getByText("Bond repayment expected")).toBeInTheDocument();
  });

  it("says how many more there are than fit in a day", async () => {
    answers["/v1/calendar?month=2026-12"] = calendar({ tasks: ["one", "two", "three", "four"].map((id) => task(id, "2026-12-30")) });
    render(<CalendarPage />);
    expect(await screen.findByText("2 more")).toBeInTheDocument();
    expect(screen.queryByText("three")).not.toBeInTheDocument();
    fireEvent.click(day(/^Wednesday 30 December, 4 things$/));
    expect(screen.getByText("three")).toBeInTheDocument();
  });

  it("moves a task to the day chosen next, but not to one that has passed", async () => {
    answers["/v1/calendar?month=2026-12"] = calendar({ tasks: [task("invoice", today)] });
    render(<CalendarPage />);
    fireEvent.click(await screen.findByRole("button", { name: 'Move "invoice"' }));
    // The keyboard is taken to the days, where the choice is made.
    expect(day(/^Tuesday 29 December/)).toHaveFocus();
    expect(screen.queryByRole("button", { name: "No day" })).not.toBeInTheDocument();
    expect(day(/^Monday 28 December/)).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(day(/^Monday 28 December/));
    expect(writes()).toEqual([]);
    fireEvent.click(day(/^Friday 1 January/));
    await waitFor(() => expect(writes()).toEqual([["PATCH", "/v1/tasks/invoice", { focusDate: "2027-01-01" }]]));
    expect(await screen.findByText('Moved "invoice" to Friday 1 January.')).toBeInTheDocument();
    expect(await list("Friday 1 January")).toBeInTheDocument();
    expect(screen.queryByText(/Choose a day/)).not.toBeInTheDocument();
  });

  it("takes a task off its day, and leaves it alone when the move is cancelled", async () => {
    answers["/v1/calendar?month=2026-12"] = calendar({ tasks: [task("invoice", today, { focusDate: today, dueDate: null })] });
    render(<CalendarPage />);
    fireEvent.click(await screen.findByRole("button", { name: 'Move "invoice"' }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(day(/^Tuesday 29 December/)).toHaveFocus();
    fireEvent.click(day(/^Wednesday 30 December/));
    fireEvent.click(day(/^Tuesday 29 December/));
    expect(writes()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: 'Move "invoice"' }));
    fireEvent.click(screen.getByRole("button", { name: "No day" }));
    await waitFor(() => expect(writes()).toEqual([["PATCH", "/v1/tasks/invoice", { focusDate: null }]]));
  });

  it("moves a dragged task, unless it is dropped where it was or on a day gone by", async () => {
    answers["/v1/calendar?month=2026-12"] = calendar({ tasks: [task("invoice", "2026-12-30")] });
    render(<CalendarPage />);
    await screen.findByText("invoice");
    const drop = (name: RegExp) => fireEvent.drop(day(name).closest("li")!, { dataTransfer: { getData: () => "invoice" } });
    drop(/^Wednesday 30 December/);
    drop(/^Monday 28 December/);
    drop(/^Saturday 2 January/);
    await waitFor(() => expect(writes()).toEqual([["PATCH", "/v1/tasks/invoice", { focusDate: "2027-01-02" }]]));
  });

  it("says so when a move was not saved", async () => {
    answers["/v1/calendar?month=2026-12"] = calendar({ tasks: [task("invoice", today)] });
    write = () => { throw new Error("offline"); };
    render(<CalendarPage />);
    fireEvent.click(await screen.findByRole("button", { name: 'Move "invoice"' }));
    fireEvent.click(day(/^Thursday 31 December/));
    expect(await screen.findByRole("alert")).toHaveTextContent("offline");
    expect(screen.queryByText(/^Moved/)).not.toBeInTheDocument();
  });

  it("goes to the months either side, and back to today", async () => {
    mocks.query = "month=2027-01";
    answers["/v1/calendar?month=2027-01"] = calendar({ month: "2027-01" });
    render(<CalendarPage />);
    expect(await list("Friday 1 January")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Previous month" })).toHaveAttribute("href", "/calendar?month=2026-12");
    expect(screen.getByRole("link", { name: "Next month" })).toHaveAttribute("href", "/calendar?month=2027-02");
    expect(screen.getByRole("link", { name: "Today" })).toHaveAttribute("href", "/calendar");
  });

  it("shows this month for an address that names none, and says when a month cannot be loaded", async () => {
    mocks.query = "month=2026-13";
    answers = {};
    render(<CalendarPage />);
    expect(screen.getByRole("heading", { level: 1, name: "December 2026" })).toBeInTheDocument();
    expect(await screen.findByText("We couldn't load this month")).toBeInTheDocument();
    expect(screen.queryByText("Nothing on this day.")).not.toBeInTheDocument();
  });
});
