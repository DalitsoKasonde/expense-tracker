import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import HabitsPage from "@/app/(app)/habits/page";
import TodayPage from "@/app/(app)/today/page";
import WeekPage from "@/app/(app)/week/page";
import { DraftSender } from "@/components/planning/draft-sender";
import { ApiRequestError } from "@/lib/api-error";
import { setDeviceUser } from "@/lib/device-user";
import { readDraft, writeDraft } from "@/lib/plan-drafts";
import { installTestStorage } from "@/lib/test-storage";
import { addDays, type Habit, type PlannedDay, type Task, type Week } from "@/lib/planning";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn(), path: "/week", query: "" }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "me", name: "Dalitso K" } }, status: "authenticated" }) }));
vi.mock("next/navigation", () => ({ usePathname: () => mocks.path, useRouter: () => ({ push: vi.fn(), replace: vi.fn() }), useSearchParams: () => new URLSearchParams(mocks.query) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));
vi.mock("@/lib/use-unified-dashboard", () => ({ useUnifiedDashboard: () => ({ data: null, loading: false, error: null, reload: () => {} }) }));

// A Tuesday.
const today = "2026-12-29";
const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id, projectId: null, projectName: null, projectArea: null, parentId: null, parentTitle: null, title: id, details: "", status: "todo",
  dueDate: null, focusDate: null, completedAt: null, subtaskCount: 0, doneSubtaskCount: 0, updatedAt: "1", ...extra,
});
const blankDays = (): PlannedDay[] => Array.from({ length: 14 }, (_, index) => ({ date: addDays(today, index - 13), tasksDone: 0, tasksPlanned: 0, habitsKept: 0, habitsDue: 0 }));
const week = (extra: Partial<Week> = {}): Week => ({
  date: today, days: blankDays(), earlier: [], hasMoreTasks: false, spent: 158_500, currency: "ZMW",
  ahead: Array.from({ length: 7 }, (_, index) => ({ date: addDays(today, index), tasks: [] })), ...extra,
});

let answers: Record<string, unknown>;
let write: (path: string, body: Record<string, unknown>) => unknown;
const writes = () => mocks.apiCall.mock.calls.filter(([, call]) => call?.method).map(([path, call]) => [call.method, path, call.body]);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date(`${today}T10:00:00Z`) });
  installTestStorage();
  setDeviceUser("me");
  mocks.path = "/week";
  mocks.query = "";
  write = () => ({});
  answers = { "/v1/week": week(), "/v1/weeks/2026-12-28": { week: "2026-12-28", review: "", updatedAt: null } };
  mocks.apiCall.mockReset().mockImplementation(async (path: string, call?: { method?: string; body: Record<string, unknown> }) => {
    if (call?.method) return write(path, call.body);
    if (!(path in answers)) throw new Error("unreachable");
    return structuredClone(answers[path]);
  });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); };
});

afterEach(() => vi.useRealTimers());

describe("Week", () => {
  it("says how the seven days went", async () => {
    const days = blankDays();
    Object.assign(days[1], { tasksPlanned: 2, tasksDone: 1 });
    Object.assign(days[12], { tasksPlanned: 2, tasksDone: 2, habitsDue: 1 });
    Object.assign(days[13], { tasksPlanned: 1, habitsDue: 1, habitsKept: 1 });
    answers["/v1/week"] = week({ days });
    render(<WeekPage />);
    expect(await screen.findByRole("heading", { level: 1, name: "60% of what you planned" })).toBeInTheDocument();
    expect(screen.getByText("Tasks and habits over seven days, 17 points up on last week.")).toBeInTheDocument();
    expect(screen.getByText("Today: 0 of 1 task, 1 of 1 habit.")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "Tasks finished" })).toHaveAttribute("aria-valuenow", "2");
    expect(screen.getByText(/1,585\.00/)).toBeInTheDocument();
  });

  it("does not call an empty week a failure", async () => {
    render(<WeekPage />);
    expect(await screen.findByRole("heading", { level: 1, name: "Your week" })).toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });

  it("moves a task to another day, and off every day, from its menu", async () => {
    const plan = week({ earlier: [task("library", { focusDate: "2026-12-27" })] });
    plan.ahead[2].tasks = [task("flights", { dueDate: "2026-12-31" })];
    answers["/v1/week"] = plan;
    render(<WeekPage />);
    fireEvent.click(await screen.findByRole("button", { name: 'Move "flights"' }));
    // Only due that day, so it can still be chosen for it, and there is no day to take away.
    expect(screen.getByRole("menuitem", { name: /Thursday/ })).toBeEnabled();
    expect(screen.queryByRole("menuitem", { name: "No day" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: /Friday/ }));
    await waitFor(() => expect(writes()).toEqual([["PATCH", "/v1/tasks/flights", { focusDate: "2027-01-01" }]]));
    expect(await screen.findByText('Moved "flights" to Friday.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: 'Move "library"' }));
    fireEvent.click(screen.getByRole("menuitem", { name: "No day" }));
    await waitFor(() => expect(writes()[1]).toEqual(["PATCH", "/v1/tasks/library", { focusDate: null }]));
  });

  it("keeps the keyboard with a task it moved, and leaves the page alone otherwise", async () => {
    const plan = week();
    plan.ahead[0].tasks = [task("invoice", { focusDate: today })];
    answers["/v1/week"] = plan;
    let fail = false;
    write = (_, body) => {
      if (fail) throw new Error("offline");
      const next = week();
      next.ahead.find(({ date }) => date === body.focusDate)!.tasks = [task("invoice", { focusDate: String(body.focusDate) })];
      answers["/v1/week"] = next;
      return {};
    };
    render(<WeekPage />);
    const choose = async (day: RegExp, detail: number) => {
      fireEvent.click(await screen.findByRole("button", { name: 'Move "invoice"' }));
      fireEvent.click(screen.getByRole("menuitem", { name: day }), { detail });
    };
    const button = (day: string) => within(screen.getByRole("listitem", { name: day })).findByRole("button", { name: 'Move "invoice"' });
    await choose(/Friday/, 0);
    const there = await button("Friday");
    // Just after the card is shown, not in the same breath.
    await waitFor(() => expect(there).toHaveFocus());
    await choose(/Sunday/, 1);
    await button("Sunday");
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(document.body).toHaveFocus();
    fail = true;
    await choose(/Monday/, 0);
    await screen.findByRole("alert");
    act(() => (document.activeElement as HTMLElement).blur());
    await act(async () => { window.dispatchEvent(new Event("online")); await vi.advanceTimersByTimeAsync(50); });
    expect(document.body).toHaveFocus();
  });

  it("moves a dragged task, unless it is dropped where it was", async () => {
    const plan = week();
    plan.ahead[0].tasks = [task("invoice", { dueDate: "2026-12-20" })];
    answers["/v1/week"] = plan;
    render(<WeekPage />);
    const drop = (day: string) => fireEvent.drop(screen.getByRole("listitem", { name: day }), { dataTransfer: { getData: () => "invoice" } });
    await screen.findByText("Was due Sun 20 Dec");
    drop("Today");
    drop("Saturday");
    await waitFor(() => expect(writes()).toEqual([["PATCH", "/v1/tasks/invoice", { focusDate: "2027-01-02" }]]));
  });

  it("says so when a move was not saved", async () => {
    const plan = week();
    plan.ahead[1].tasks = [task("shelves", { focusDate: "2026-12-30" })];
    answers["/v1/week"] = plan;
    write = () => { throw new Error("offline"); };
    render(<WeekPage />);
    fireEvent.click(await screen.findByRole("button", { name: 'Move "shelves"' }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Today/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("offline");
    expect(screen.queryByText(/^Moved/)).not.toBeInTheDocument();
  });

  it("saves what is written about the week, over the words it was typed over", async () => {
    answers["/v1/weeks/2026-12-28"] = { week: "2026-12-28", review: "Slept", updatedAt: "2026-12-29T08:00:00Z" };
    write = (_, body) => ({ week: "2026-12-28", review: body.review, updatedAt: "2026-12-29T09:00:00Z" });
    render(<WeekPage />);
    const box = await screen.findByLabelText("What went well, and what will you change?");
    fireEvent.change(box, { target: { value: "Slept well" } });
    fireEvent.blur(box);
    await waitFor(() => expect(writes()).toEqual([["PATCH", "/v1/weeks/2026-12-28", { review: "Slept well", typedOver: { review: "Slept" } }]]));
    await waitFor(() => expect(readDraft("week:2026-12-28")).toBeNull());
  });

  it("asks before replacing what another device wrote", async () => {
    write = (_, body) => {
      if ((body.typedOver as { review: string }).review !== "Theirs") {
        answers["/v1/weeks/2026-12-28"] = { week: "2026-12-28", review: "Theirs", updatedAt: "2026-12-29T09:00:00Z" };
        throw new ApiRequestError("changed", 409);
      }
      return { week: "2026-12-28", review: body.review, updatedAt: "2026-12-29T10:00:00Z" };
    };
    render(<WeekPage />);
    const box = await screen.findByLabelText("What went well, and what will you change?");
    fireEvent.change(box, { target: { value: "Mine" } });
    fireEvent.blur(box);
    const choice = await screen.findByRole("alertdialog");
    expect(within(choice).getByText("Theirs")).toBeInTheDocument();
    fireEvent.click(within(choice).getByRole("button", { name: "Use this device's" }));
    await waitFor(() => expect(writes().at(-1)).toEqual(["PATCH", "/v1/weeks/2026-12-28", { review: "Mine", typedOver: { review: "Theirs" } }]));
  });

  it("goes back to another week, and never past this one", async () => {
    mocks.query = "of=2026-12-23";
    answers["/v1/weeks/2026-12-21"] = { week: "2026-12-21", review: "Long week", updatedAt: "2026-12-27T09:00:00Z" };
    const { rerender } = render(<WeekPage />);
    expect(await screen.findByDisplayValue("Long week")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Week before" })).toHaveAttribute("href", "/week?of=2026-12-14");
    expect(screen.getByRole("link", { name: "Week after" })).toHaveAttribute("href", "/week");
    mocks.query = "of=2027-02-01";
    rerender(<WeekPage key="again" />);
    expect(await screen.findByText("This week")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Week after" })).not.toBeInTheDocument();
  });

  it("points from other pages to a review that needs a decision", async () => {
    mocks.path = "/tasks";
    writeDraft("week:2026-12-21", { fields: { review: "Mine" }, at: 1, stuck: true });
    render(<DraftSender />);
    expect(await screen.findByRole("link", { name: "Open the weekly review" })).toHaveAttribute("href", "/week?of=2026-12-21");
  });
});

describe("Habits", () => {
  const yesterday = "2026-12-28";
  const habit = (id: string, days: string, streak = 0): Habit => ({ id, name: id, streak, days: [...days].map((day) => day === "x") });

  it("corrects any day, and says how today stands", async () => {
    answers["/v1/habits"] = { date: today, habits: [habit("Walk", "xx.xxxx", 4), habit("Read", "x......")] };
    render(<HabitsPage />);
    expect(await screen.findByText("One of two kept today. Tap any day to correct it.")).toBeInTheDocument();
    expect(screen.getByText("4 days")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Walk, Friday 25 December" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Walk, today" }));
    await waitFor(() => expect(writes()).toEqual([
      ["POST", "/v1/habits/Walk/days", { date: "2026-12-25", kept: true }],
      ["POST", "/v1/habits/Walk/days", { date: today, kept: false }],
    ]));
  });

  it("does not take a copy from yesterday for today", async () => {
    const old = { date: yesterday, habits: [habit("Walk", "......x")] };
    answers["/v1/habits"] = old;
    const { unmount } = render(<HabitsPage />);
    // Its last day is named for what it is, so what is tapped is what changes.
    expect(await screen.findByRole("checkbox", { name: "Walk, Monday 28 December" })).toBeChecked();
    expect(screen.queryByText(/kept today/i)).not.toBeInTheDocument();
    unmount();
    answers["/v1/today"] = { date: yesterday, focus: [], overdue: [task("late", { dueDate: "2026-12-01" })], dueToday: [], earlier: [], hasMoreTasks: false, projects: [], notes: [], habits: old.habits, days: blankDays() };
    render(<TodayPage />);
    expect(await screen.findByText(/from Monday 28 December/)).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Walk" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: 'Do "late" today' }));
    await waitFor(() => expect(writes()).toEqual([["PATCH", "/v1/tasks/late", { focusDate: today }]]));
  });

  it("asks again when the day changes while it is open", async () => {
    answers["/v1/habits"] = { date: today, habits: [habit("Walk", "......x")] };
    render(<HabitsPage />);
    expect(await screen.findByRole("checkbox", { name: "Walk, today" })).toBeChecked();
    answers["/v1/habits"] = { date: "2026-12-30", habits: [habit("Walk", ".....x.")] };
    vi.setSystemTime(new Date("2026-12-29T22:01:00Z"));
    await act(async () => { await vi.advanceTimersByTimeAsync(61_000); });
    expect(screen.getByRole("checkbox", { name: "Walk, today" })).not.toBeChecked();
  });

  it("adds the next one after the last was saved without saying so", async () => {
    answers["/v1/habits"] = { date: today, habits: [] };
    const taken = new Map<string, unknown>();
    mocks.apiCall.mockImplementation(async (path: string, call?: { method?: string; body: { name: string }; headers: Record<string, string> }) => {
      if (!call?.method) return answers[path];
      const key = call.headers["X-Idempotency-Key"];
      if (!taken.has(key)) { taken.set(key, call.body.name); if (taken.size === 1) throw new Error("answer lost"); return {}; }
      if (taken.get(key) !== call.body.name) throw new ApiRequestError("this was already saved, before you changed it", 409);
      return {};
    });
    render(<HabitsPage />);
    const box = await screen.findByLabelText("Add a habit");
    const add = async (name: string, says: string) => {
      fireEvent.change(box, { target: { value: name } });
      fireEvent.submit(box);
      if (says) await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(says));
      else await waitFor(() => expect(box).toHaveValue(""));
    };
    await add("Read", "offline");
    await add("Read ten pages", "already saved");
    await add("Read ten pages", "");
    expect([...taken.values()]).toEqual(["Read", "Read ten pages"]);
  });

  it("keeps the second tick while the first one's answer arrives", async () => {
    const habits = [habit("Walk", "......."), habit("Read", ".......")];
    answers["/v1/habits"] = { date: today, habits };
    let finishRead = () => {};
    write = (path) => {
      if (path.includes("Read")) return new Promise((resolve) => { finishRead = () => { habits[1].days[6] = true; resolve({}); }; });
      habits[0].days[6] = true;
      return {};
    };
    render(<HabitsPage />);
    const read = await screen.findByRole("checkbox", { name: "Read, today" });
    fireEvent.click(read);
    fireEvent.click(screen.getByRole("checkbox", { name: "Walk, today" }));
    expect(await screen.findByText(/^One of two kept today/)).toBeInTheDocument();
    expect(read).toBeChecked();
    await act(async () => finishRead());
    expect(await screen.findByText(/^All two kept today/)).toBeInTheDocument();
    expect(read).toBeChecked();
    expect(read).toBeEnabled();
  });

  it("puts a tick back when it was not saved, and says so", async () => {
    answers["/v1/habits"] = { date: today, habits: [habit("Walk", ".......")] };
    write = () => { throw new Error("offline"); };
    render(<HabitsPage />);
    const walk = await screen.findByRole("checkbox", { name: "Walk, today" });
    fireEvent.click(walk);
    expect(await screen.findByRole("alert")).toHaveTextContent("offline");
    expect(walk).not.toBeChecked();
  });

  it("adds one under the same key until it is saved, and asks before removing one", async () => {
    answers["/v1/habits"] = { date: today, habits: [habit("Walk", ".......")] };
    let fail = true;
    write = () => { if (fail) throw new Error("offline"); return {}; };
    render(<HabitsPage />);
    const box = await screen.findByLabelText("Add a habit");
    fireEvent.change(box, { target: { value: "Water" } });
    fireEvent.submit(box);
    await screen.findByRole("alert");
    fail = false;
    fireEvent.submit(box);
    await waitFor(() => expect(box).toHaveValue(""));
    const keys = mocks.apiCall.mock.calls.filter(([, call]) => call?.method).map(([, call]) => call.headers["X-Idempotency-Key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);

    fireEvent.click(screen.getByRole("button", { name: 'Remove "Walk"' }));
    expect(writes()).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Remove habit" }));
    await waitFor(() => expect(writes().at(-1)).toEqual(["DELETE", "/v1/habits/Walk", undefined]));
  });

  it("are ticked on Today, which still opens from a copy kept before they existed", async () => {
    const plan = { date: today, focus: [], overdue: [], dueToday: [], earlier: [], hasMoreTasks: false, projects: [], notes: [] };
    answers["/v1/today"] = plan;
    const { unmount } = render(<TodayPage />);
    await screen.findByText("What would make today a good day?");
    expect(screen.queryByText("Weekly progress")).not.toBeInTheDocument();
    unmount();
    answers["/v1/today"] = { ...plan, habits: [habit("Walk", "xx....."), habit("Read", "......x")], days: blankDays() };
    render(<TodayPage />);
    expect(await screen.findByRole("link", { name: "1 of 2 today" })).toHaveAttribute("href", "/habits");
    fireEvent.click(screen.getByRole("checkbox", { name: "Walk" }));
    await waitFor(() => expect(writes()).toEqual([["POST", "/v1/habits/Walk/days", { date: today, kept: true }]]));
  });
});
