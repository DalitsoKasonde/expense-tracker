import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ProjectPage from "@/app/(app)/projects/[id]/page";
import ProjectsPage from "@/app/(app)/projects/page";
import TaskPage from "@/app/(app)/tasks/[id]/page";
import TasksPage from "@/app/(app)/tasks/page";
import TodayPage from "@/app/(app)/today/page";
import { QuickAddButton } from "@/components/quick-add/quick-add";
import { ApiRequestError } from "@/lib/api-error";
import { setSpace } from "@/lib/space";
import { planningDate, type Project, type Task } from "@/lib/planning";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn(), path: "/today", query: "", entry: { open: false, onFinished: () => {} }, router: { push: vi.fn(), replace: vi.fn() } }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { accessToken: "t", user: { id: "me", name: "Dalitso K" } }, status: "authenticated" }) }));
vi.mock("next/navigation", () => ({ usePathname: () => mocks.path, useRouter: () => mocks.router, useParams: () => ({ id: "x1" }), useSearchParams: () => new URLSearchParams(mocks.query) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));
vi.mock("@/lib/use-unified-dashboard", () => ({ useUnifiedDashboard: () => ({ data: { cashBalance: 1_248_000, expenseToday: 18_500, currency: "ZMW", lastEntryDate: null }, loading: false, error: null, reload: () => {} }) }));
// The entry form has tests of its own; what matters here is when it is open.
vi.mock("@/components/add-entry-dialog", () => ({ AddEntryDialog: ({ open, aside, tabs, onFinished }: { open: boolean; aside?: boolean; tabs: React.ReactNode; onFinished: () => void }) => {
  mocks.entry = { open, onFinished };
  return open && !aside ? <div data-testid="expense">{tabs}</div> : null;
} }));

const today = planningDate();
const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id, projectId: null, projectName: null, projectArea: null, parentId: null, parentTitle: null, title: id, details: "", status: "todo",
  dueDate: null, focusDate: null, completedAt: null, subtaskCount: 0, doneSubtaskCount: 0, updatedAt: "1", ...extra,
});
const project = (extra: Partial<Project> = {}): Project => ({ id: "x1", name: "Clinic", area: "work", description: "", status: "active", dueDate: null, nextTask: null, openTaskCount: 1, doneTaskCount: 0, ...extra });

let answers: Record<string, unknown>;
const writes = () => mocks.apiCall.mock.calls.filter(([, call]) => call?.method).map(([path, call]) => [call.method, path, call.body]);

beforeEach(() => {
  setSpace("all");
  mocks.path = "/today";
  mocks.router.push.mockClear();
  mocks.router.replace.mockClear();
  answers = { "/v1/projects": { projects: [project()] } };
  mocks.apiCall.mockReset().mockImplementation(async (path: string, call?: { method?: string }) => {
    if (call?.method) return {};
    const answer = answers[Object.keys(answers).sort((a, b) => b.length - a.length).find((known) => path.startsWith(known)) ?? ""];
    if (answer === undefined) throw new Error("unreachable");
    if (answer instanceof Error) throw answer;
    return answer;
  });
  // jsdom has dialogs but cannot open them.
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); };
});

describe("Today", () => {
  const plan = { date: today, focus: [], overdue: [], dueToday: [], earlier: [], hasMoreTasks: false, projects: [], notes: [] };

  it("shows the day, and moves tasks onto and off it", async () => {
    answers["/v1/today"] = { ...plan, focus: [task("write", { status: "done", focusDate: today })], overdue: [task("rent", { dueDate: "2020-01-02" })], earlier: [task("tiler", { focusDate: "2020-01-02" })] };
    render(<TodayPage />);
    expect(await screen.findByText("1 of 1 done")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(/, Dalitso$/);
    // What is late is counted, and shown when asked for.
    fireEvent.click(screen.getByRole("button", { name: /Waiting.*1 late, 1 left from earlier/ }));
    fireEvent.click(screen.getByRole("button", { name: 'Do "rent" today' }));
    fireEvent.click(screen.getByRole("button", { name: 'Let "tiler" wait' }));
    fireEvent.click(screen.getByRole("button", { name: 'Work on "write" today' }));
    expect(writes()).toEqual([
      ["PATCH", "/v1/tasks/rent", { focusDate: today }], ["PATCH", "/v1/tasks/tiler", { focusDate: null }], ["PATCH", "/v1/tasks/write", { focusDate: null }],
    ]);
  });

  it("still shows the money when the tasks cannot be loaded", async () => {
    render(<TodayPage />);
    expect(await screen.findByText("We couldn't load your tasks")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^More/ }));
    expect(screen.getByText(/12,480\.00/)).toBeInTheDocument();
    answers["/v1/today"] = plan;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("What would make today a good day?")).toBeInTheDocument();
  });

  it("keeps to three main tasks, and opens the others once those are done", async () => {
    const chosen = (id: string, status: Task["status"] = "todo") => task(id, { focusDate: today, status });
    answers["/v1/today"] = { ...plan, focus: [chosen("a", "done"), chosen("b"), chosen("c"), chosen("d")] };
    const view = render(<TodayPage />);
    await screen.findByText("Your main three");
    expect(screen.queryByText("d")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "1 more if there is time" }));
    fireEvent.click(screen.getByRole("button", { name: 'Do "d" first' }));
    expect(writes()).toEqual([["PATCH", "/v1/tasks/d", { first: true }]]);
    view.unmount();
    answers["/v1/today"] = { ...plan, focus: [chosen("a", "done"), chosen("b", "done"), chosen("c", "done"), chosen("d")] };
    render(<TodayPage />);
    expect(await screen.findByText("d")).toBeInTheDocument();
  });

  it("shows bills that are due, leaves the rest under More, and keeps what the person puts at the top", async () => {
    const bill = (id: string, nextDue: string) => ({ id, name: id, amountMinor: 100, currency: "ZMW", frequency: "monthly", nextDue, overdueCount: 0 });
    answers["/v1/today"] = { ...plan, notes: [{ id: "n", title: "Paint", preview: "", updatedAt: "2027-01-01T08:00:00Z" }], bills: [bill("Rent", today), bill("DStv", "2999-01-01")] };
    answers["/v1/readings"] = { date: today, on: false, day: null };
    render(<TodayPage />);
    expect(await screen.findByText("Rent")).toBeInTheDocument();
    expect(screen.queryByText("DStv")).not.toBeInTheDocument();
    expect(screen.queryByText("Paint")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Choose what stays on Today" }));
    // Turned off in Settings, they are not something to choose here.
    expect(screen.queryByRole("switch", { name: "Readings of the day" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Recent notes" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.getByText("Paint")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^More/ }));
    expect(screen.getByText("DStv")).toBeInTheDocument();
  });

  it("puts a tick back when it was not saved, and says so", async () => {
    answers["/v1/today"] = { ...plan, focus: [task("write", { focusDate: today })] };
    render(<TodayPage />);
    const tick = await screen.findByRole("checkbox", { name: "write" });
    mocks.apiCall.mockRejectedValueOnce(new TypeError("offline"));
    fireEvent.click(tick);
    expect(tick).toBeChecked();
    expect(await screen.findByRole("alert")).toHaveTextContent(/not saved/);
    expect(tick).not.toBeChecked();
  });
});

describe("the space that is shown", () => {
  const plan = { date: today, focus: [], overdue: [], dueToday: [], earlier: [], hasMoreTasks: false, projects: [], notes: [], habits: [], days: [] };

  it("is offered on Today only once there is something for work", async () => {
    answers["/v1/today"] = { ...plan, hasWork: false };
    render(<TodayPage />);
    await screen.findByText("What would make today a good day?");
    expect(screen.queryByRole("group", { name: "Show on Today" })).not.toBeInTheDocument();
  });

  it("leaves only work on Today, and holds on the other pages and for what is added", async () => {
    answers["/v1/today"] = { ...plan, hasWork: true };
    answers["/v1/today?area=work"] = { ...plan, hasWork: true, focus: [task("report", { area: "work", focusDate: today })] };
    const view = render(<TodayPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Work" }));
    expect(await screen.findByText("report")).toBeInTheDocument();
    expect(screen.queryByText(/12,480\.00/)).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Habits" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^More/ }));
    expect(screen.queryByText(/12,480\.00/)).not.toBeInTheDocument();
    expect(screen.getByText(/Only work is shown here/)).toBeInTheDocument();
    view.unmount();

    answers["/v1/tasks?status=open"] = { tasks: [task("invoice", { area: "work" }), task("passport", { area: "personal" })], hasMore: false };
    answers["/v1/tasks?status=done"] = { tasks: [], hasMore: false };
    render(<><TasksPage /><QuickAddButton className="" initialTab="task">Add</QuickAddButton></>);
    expect(await screen.findByText("invoice")).toBeInTheDocument();
    expect(screen.queryByText("passport")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.change(await screen.findByLabelText("Task"), { target: { value: "Timesheet" } });
    fireEvent.click(screen.getByRole("button", { name: "Save task" }));
    await waitFor(() => expect(writes()[0]?.[2]).toMatchObject({ title: "Timesheet", area: "work" }));
  });
});

describe("Tasks", () => {
  it("filters by area, counting a task without a project as personal", async () => {
    answers["/v1/tasks?status=open"] = { tasks: [task("invoice", { projectArea: "work" }), task("passport")], hasMore: false };
    answers["/v1/tasks?status=done"] = { tasks: [task("stock", { status: "done", projectArea: "work" })], hasMore: true };
    render(<TasksPage />);
    await screen.findByText("invoice");
    // Not all of the finished ones are here, so they are not counted.
    expect(screen.getByRole("heading", { name: "Done" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Personal" }));
    expect(screen.queryByText("invoice")).not.toBeInTheDocument();
    expect(screen.getByText("passport")).toBeInTheDocument();
  });
});

describe("a project", () => {
  beforeEach(() => {
    answers["/v1/projects/x1"] = project({ doneTaskCount: 1, openTaskCount: 3 });
    answers["/v1/notes"] = { notes: [], hasMore: false };
    answers["/v1/tasks"] = { tasks: [task("a"), task("b"), task("c"), task("z", { status: "done" })], hasMore: false };
  });

  it("moves a task up, down and to another column from its menu", async () => {
    render(<ProjectPage />);
    const move = async (name: string, item: string) => {
      fireEvent.click(await screen.findByRole("button", { name: `Move "${name}"` }));
      fireEvent.click(screen.getByRole("menuitem", { name: item }));
    };
    await move("b", "Move up");
    await move("a", "Move down");
    await move("b", "Doing");
    expect(writes()).toEqual([
      ["POST", "/v1/tasks/b/move", { status: "todo", beforeId: "a" }], ["POST", "/v1/tasks/a/move", { status: "todo", beforeId: "c" }], ["POST", "/v1/tasks/b/move", { status: "doing", beforeId: "" }],
    ]);
    fireEvent.click(screen.getByRole("button", { name: 'Move "a"' }));
    expect(screen.getByRole("menuitem", { name: "Move up" })).toBeDisabled();
    expect(screen.getByRole("menuitem", { name: /To do/ })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: 'Move "z"' }));
    expect(screen.queryByRole("menuitem", { name: "Move up" })).not.toBeInTheDocument();
  });

  it("puts a dragged card before the one it is dropped on", async () => {
    render(<ProjectPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Board" }));
    const card = (await screen.findByText("a")).closest("li")!;
    fireEvent.drop(card, { dataTransfer: { getData: () => "c" } });
    fireEvent.drop(screen.getByRole("region", { name: "Doing" }), { dataTransfer: { getData: () => "a" } });
    expect(writes()).toEqual([["POST", "/v1/tasks/c/move", { status: "todo", beforeId: "a" }], ["POST", "/v1/tasks/a/move", { status: "doing", beforeId: "" }]]);
  });

  it("says when it has been deleted elsewhere, and does not offer to try again", async () => {
    answers["/v1/projects/x1"] = new ApiRequestError("this no longer exists", 404);
    render(<ProjectPage />);
    expect(await screen.findByText("This project no longer exists")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });
});

it("keeps projects on hold apart from active ones", async () => {
  answers["/v1/projects"] = { projects: [project({ nextTask: "send invoice" }), project({ id: "k", name: "Kitchen", status: "on_hold" })] };
  render(<ProjectsPage />);
  expect(within(await screen.findByRole("region", { name: "On hold" })).getByText("Kitchen")).toBeInTheDocument();
  expect(within(screen.getByRole("region", { name: "Active" })).getByText("Next: send invoice")).toBeInTheDocument();
});

describe("a task", () => {
  it("saves a date only once it has been typed in full", async () => {
    answers["/v1/tasks/x1"] = { ...task("x1", { title: "Confirm" }), subtasks: [] };
    render(<TaskPage />);
    const due = await screen.findByLabelText("Due date");
    fireEvent.change(due, { target: { value: "0002-12-30" } });
    fireEvent.change(due, { target: { value: "2026-12-30" } });
    expect(writes()).toEqual([]);
    fireEvent.blur(due);
    expect(writes()).toEqual([["PATCH", "/v1/tasks/x1", { dueDate: "2026-12-30" }]]);
  });
});

describe("Add", () => {
  it("opens on an expense, and keeps open when another tab is chosen", async () => {
    render(<QuickAddButton className="" label="Add">+</QuickAddButton>);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByTestId("expense")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Task" }));
    fireEvent.change(screen.getByLabelText("Task"), { target: { value: "Buy ink" } });
    fireEvent.click(screen.getByRole("button", { name: "Save task" }));
    await waitFor(() => expect(screen.queryByLabelText("Task")).not.toBeInTheDocument());
    // Opened from Today, so it is for today unless switched off.
    expect(writes()).toEqual([["POST", "/v1/tasks", { area: "personal", title: "Buy ink", dueDate: "", projectId: "", focusDate: today }]]);
  });

  it("tries again under the same key after losing the connection", async () => {
    mocks.path = "/notes";
    render(<QuickAddButton className="" label="Add" initialTab="note">+</QuickAddButton>);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Rail\nK 380" } });
    await screen.findByRole("option", { name: "Clinic" });
    mocks.apiCall.mockRejectedValueOnce(new TypeError("offline"));
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(/offline/);
    fireEvent.click(await screen.findByRole("button", { name: "Save note" }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    const keys = mocks.apiCall.mock.calls.filter(([, call]) => call?.method).map(([, call]) => call.headers["X-Idempotency-Key"]);
    expect(keys[0]).toBe(keys[1]);
  });

  it("finishes only the form that was saved when another is being typed in", async () => {
    render(<QuickAddButton className="" label="Add">+</QuickAddButton>);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    const expenseSaved = mocks.entry.onFinished;
    fireEvent.click(screen.getByRole("button", { name: "Task" }));
    fireEvent.change(screen.getByLabelText("Task"), { target: { value: "Buy ink" } });
    // The slow expense lands: emptied, or pressing Save again would record it twice.
    expect(mocks.entry.open).toBe(true);
    act(() => expenseSaved());
    expect(mocks.entry.open).toBe(false);
    expect(screen.getByLabelText("Task")).toHaveValue("Buy ink");

    let answer = () => {};
    mocks.apiCall.mockImplementationOnce(() => new Promise((resolve) => { answer = () => resolve({}); }));
    fireEvent.click(screen.getByRole("button", { name: "Save task" }));
    fireEvent.click(screen.getByRole("button", { name: "Note" }));
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Rail" } });
    await act(async () => answer());
    expect(screen.getByLabelText("Note")).toHaveValue("Rail");
    expect(screen.queryByLabelText("Task")).not.toBeInTheDocument();
  });

  it("goes to a half typed form instead of closing over it", async () => {
    render(<QuickAddButton className="" label="Add">+</QuickAddButton>);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.click(screen.getByRole("button", { name: "Note" }));
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Rail" } });
    fireEvent.click(screen.getByRole("button", { name: "Expense" }));
    act(() => mocks.entry.onFinished());
    expect(screen.getByLabelText("Note")).toHaveValue("Rail");
    fireEvent.click(screen.getByRole("button", { name: "Save note" }));
    await waitFor(() => expect(screen.queryByLabelText("Note")).not.toBeInTheDocument());
    expect(screen.queryByTestId("expense")).not.toBeInTheDocument();
  });

  it("is not closed by a save from the last time it was open", () => {
    render(<QuickAddButton className="" label="Add">+</QuickAddButton>);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    const expenseSaved = mocks.entry.onFinished;
    fireEvent.click(screen.getByRole("button", { name: "Task" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    act(() => expenseSaved());
    expect(screen.getByTestId("expense")).toBeInTheDocument();
  });

  it("keeps what was typed while another tab is looked at", async () => {
    render(<QuickAddButton className="" label="Add" initialTab="task">+</QuickAddButton>);
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    fireEvent.change(screen.getByLabelText("Task"), { target: { value: "Buy ink" } });
    fireEvent.click(screen.getByRole("button", { name: "Note" }));
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Rail" } });
    fireEvent.click(screen.getByRole("button", { name: "Expense" }));
    fireEvent.click(screen.getByRole("button", { name: "Task" }));
    expect(screen.getByLabelText("Task")).toHaveValue("Buy ink");
    fireEvent.click(screen.getByRole("button", { name: "Note" }));
    expect(screen.getByLabelText("Note")).toHaveValue("Rail");
    // Finished with, it starts afresh.
    fireEvent.click(within(screen.getByLabelText("Note").closest("form")!).getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByLabelText("Task")).toHaveValue("");
  });
});
