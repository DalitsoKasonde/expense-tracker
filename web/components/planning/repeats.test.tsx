import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import TasksPage from "@/app/(app)/tasks/page";
import { QuickAddButton } from "@/components/quick-add/quick-add";
import type { Task } from "@/lib/planning";
import { reminderDays, repeatText } from "@/lib/repeats";
import { FollowedNotice } from "./followed-notice";
import { TaskEditor } from "./task-editor";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "me" }, accessToken: "t" }, status: "authenticated" }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/tasks", useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));
vi.mock("@/components/add-entry-dialog", () => ({ AddEntryDialog: () => null }));

let task: Task & { subtasks: Task[] };
let fails = false;
const writes = () => mocks.apiCall.mock.calls.filter(([, call]) => call?.method).map(([path, call]) => [call.method, path, call.body]);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date("2027-01-08T10:00:00Z") });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  fails = false;
  task = {
    id: "t1", projectId: null, projectName: null, projectArea: null, parentId: null, parentTitle: null, title: "Report", details: "", status: "todo", dueDate: "2027-01-08", focusDate: null,
    completedAt: null, subtaskCount: 0, doneSubtaskCount: 0, updatedAt: "1", repeats: "weekly", repeatsFrom: "2027-01-08", remindDays: 1, nextDue: null, subtasks: [],
  };
  mocks.apiCall.mockReset().mockImplementation(async (path: string, call?: { method?: string; body?: Partial<Task> }) => {
    if (path.startsWith("/v1/projects")) return { projects: [] };
    if (call?.method) {
      if (fails) throw new TypeError("offline");
      if (call.body?.status) Object.assign(task, { status: call.body.status, nextDue: call.body.status === "done" ? "2027-01-15" : null });
      return structuredClone(task);
    }
    if (path.startsWith("/v1/tasks?")) return { tasks: path.includes("status=open") === (task.status !== "done") ? [structuredClone(task)] : [], hasMore: false };
    return structuredClone(task);
  });
});
afterEach(() => vi.useRealTimers());

describe("a repeating task", () => {
  it("says when the next one is due once it is ticked, and takes that back", async () => {
    render(<><TasksPage /><FollowedNotice /></>);
    expect(await screen.findByText("Due today · every week")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Report" }));
    expect(await screen.findByText('Done. The next "Report" is due Fri 15 Jan.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument());
    expect(writes()).toEqual([["PATCH", "/v1/tasks/t1", { status: "done" }], ["PATCH", "/v1/tasks/t1", { status: "todo" }]]);
  });

  it("keeps the offer, and says why, when taking it back was not saved", async () => {
    render(<><TasksPage /><FollowedNotice /></>);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Report" }));
    const undo = await screen.findByRole("button", { name: "Undo" });
    fails = true;
    fireEvent.click(undo);
    expect(await screen.findByText(/You seem to be offline/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
  });

  it("says nothing when a task that does not repeat is ticked", async () => {
    Object.assign(task, { repeats: null });
    mocks.apiCall.mockImplementationOnce(async () => ({ tasks: [task], hasMore: false }));
    render(<FollowedNotice />);
    const { announceFollowed } = await import("@/lib/repeats");
    act(() => announceFollowed({ status: "done" }, { ...task, status: "done", nextDue: null }));
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  it("is changed from the task, which spells out what was chosen", async () => {
    render(<TaskEditor id="t1" />);
    expect(await screen.findByText("Every week, on Friday. The next one is added when you finish this one.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Repeats"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Remind me"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Remind me"), { target: { value: "0" } });
    await waitFor(() => expect(writes().map(([, , body]) => body)).toEqual([{ repeats: "" }, { remindDays: -1 }, { remindDays: 0 }]));
  });

  it("cannot be chosen without a due date", async () => {
    Object.assign(task, { dueDate: null, repeats: null, repeatsFrom: null, remindDays: null });
    render(<TaskEditor id="t1" />);
    expect(await screen.findByLabelText("Repeats")).toBeDisabled();
    expect(screen.getByLabelText("Remind me")).toBeDisabled();
  });

  it("can be added in one go, and a choice left without a date is dropped", async () => {
    render(<QuickAddButton className="btn" initialTab="task" forToday={false}>New</QuickAddButton>);
    fireEvent.click(screen.getByRole("button", { name: "New" }));
    fireEvent.change(await screen.findByLabelText("Task"), { target: { value: "Car service" } });
    expect(screen.queryByLabelText("Repeats")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "2027-03-01" } });
    fireEvent.change(screen.getByLabelText("Repeats"), { target: { value: "half_yearly" } });
    fireEvent.change(screen.getByLabelText("Remind me"), { target: { value: "7" } });
    fireEvent.click(screen.getByRole("button", { name: "Save task" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0][2]).toEqual({ area: "personal", title: "Car service", dueDate: "2027-03-01", projectId: "", focusDate: "", repeats: "half_yearly", remindDays: 7 });
    fireEvent.click(screen.getByRole("button", { name: "New" }));
    fireEvent.change(await screen.findByLabelText("Task"), { target: { value: "Call" } });
    fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "2027-03-01" } });
    fireEvent.change(screen.getByLabelText("Repeats"), { target: { value: "weekly" } });
    fireEvent.change(screen.getByLabelText("Due date"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save task" }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()[1][2]).toEqual({ area: "personal", title: "Call", dueDate: "", projectId: "", focusDate: "" });
  });
});

describe("the words for a schedule", () => {
  it.each([
    ["fortnightly", "2027-01-08", "Every 2 weeks, on Friday."],
    ["monthly", "2027-01-22", "Every month, on the 22nd."],
    ["monthly", "2027-01-11", "Every month, on the 11th."],
    ["quarterly", "2027-01-31", "Every 3 months, on the 31st, or the last day of a shorter month."],
    ["yearly", "2027-06-10", "Every year, on 10 June."],
  ] as const)("%s from %s", (repeats, from, words) => expect(repeatText(repeats, from)).toBe(words));

  it("tells no reminder from one on the day", () => {
    expect([reminderDays(""), reminderDays("0")]).toEqual([-1, 0]);
  });
});
