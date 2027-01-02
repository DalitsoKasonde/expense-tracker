import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import ProjectPage from "@/app/(app)/projects/[id]/page";
import { AddEntryDialog } from "@/components/add-entry-dialog";
import { SavedToast } from "@/components/add-entry/saved-toast";
import { useSavedMessage } from "@/components/add-entry/use-saved-message";
import { EditTransactionDialog, type EditableTransaction } from "@/components/edit-transaction-dialog";
import { QueuedEntriesDialog } from "@/components/offline/queued-entries-dialog";
import { setDeviceUser } from "@/lib/device-user";
import type { PendingTransaction } from "@/lib/offline-db";
import type { Project } from "@/lib/planning";
import { budgetStands, projectBudget, type ProjectEntry } from "@/lib/project-money";
import { installTestStorage } from "@/lib/test-storage";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn(), retry: vi.fn() }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "me" }, accessToken: "token" }, status: "authenticated" }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/projects/paint", useParams: () => ({ id: "paint" }), useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));
vi.mock("@/lib/use-user-currency", () => ({ useUserCurrency: () => ({ currency: "ZMW", loading: false }) }));
vi.mock("@/lib/offline-sync", () => ({ retryPendingEntry: mocks.retry, claimPendingEntry: vi.fn() }));

const paint: Project = {
  id: "paint", name: "Paint the house", area: "personal", description: "", status: "active", dueDate: null, nextTask: null, openTaskCount: 0, doneTaskCount: 0,
  budgetMinor: 800000, budgetCurrency: "ZMW", spent: [{ currency: "USD", spentMinor: 2000 }, { currency: "ZMW", spentMinor: 335000 }],
};
const entry = (id: string, extra: Partial<ProjectEntry> = {}): ProjectEntry => ({ id, date: "2027-01-06", amountMinor: 80000, currency: "ZMW", note: id, categoryName: "Home", isFee: false, ...extra });
const expense: EditableTransaction = { id: "tx", transactionDate: "2027-01-06", entryKind: "expense_living", amount: 1000, currency: "ZMW", accountId: "cash", projectId: "paint", source: "manual" };
const cash = { id: "cash", name: "Cash", accountType: "cash", accountClass: "asset", currency: "ZMW" };

let answers: Record<string, unknown>;
const writes = () => mocks.apiCall.mock.calls.filter(([, call]) => call?.method).map(([path, call]) => [call.method, path, call.body]);
const text = (element: Element) => (element.textContent ?? "").replace(/\s/g, " ");

beforeEach(() => {
  installTestStorage();
  setDeviceUser("me");
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  answers = {
    "/v1/projects": { projects: [paint] }, "/v1/projects/paint": paint, "/v1/accounts": [cash], "/v1/categories": [], "/v1/businesses": [],
    "/v1/projects/paint/spending": { entries: [entry("Painter"), entry("Transaction fee - Painter", { amountMinor: 2000, isFee: true })], hasMore: false },
    "/v1/spending-without-project": { entries: [entry("Brushes"), entry("Lunch")], hasMore: false },
    "/v1/tasks": { tasks: [], hasMore: false }, "/v1/notes": { notes: [] },
  };
  mocks.retry.mockReset().mockResolvedValue(undefined);
  mocks.apiCall.mockReset().mockImplementation(async (path: string, call?: { method?: string }) => {
    if (call?.method) return {};
    const found = answers[path.split("?")[0]];
    if (found === undefined) throw new Error("unreachable");
    return structuredClone(found);
  });
});

describe("a project's money", () => {
  it("says what is left, and keeps other currencies apart", async () => {
    render(<ProjectPage />);
    const budget = await screen.findByRole("region", { name: "Budget" });
    expect(text(budget)).toMatch(/Left to spend.*4,650.*3,350 spent of.*8,000.*not counted here:.*20/);
    expect(projectBudget({ ...paint, spent: [] })?.leftMinor).toBe(800000);
    expect(budgetStands({ ...paint, budgetMinor: 300000 })).toMatch(/350 over budget$/);
    expect(budgetStands({ ...paint, budgetMinor: 335000 })).toBe("Budget all used");
    expect(budgetStands({ ...paint, budgetMinor: null })).toBe("");
  });

  it("still opens from a copy kept since before projects had money", async () => {
    answers["/v1/projects/paint"] = { ...paint, budgetMinor: undefined, budgetCurrency: undefined, spent: undefined };
    render(<ProjectPage />);
    expect(await screen.findByText("No budget for this project")).toBeInTheDocument();
  });

  it("takes an entry out, but not a fee by itself", async () => {
    render(<ProjectPage />);
    const list = await screen.findByRole("list", { name: "Spending on this project" });
    fireEvent.click(await within(list).findByRole("button", { name: 'Take "Painter" out of this project' }));
    expect(within(list).getAllByRole("button")).toHaveLength(1);
    await waitFor(() => expect(writes()).toEqual([["DELETE", "/v1/projects/paint/spending/Painter", undefined]]));
  });

  it("adds past entries, keeping what was ticked while searching again", async () => {
    render(<ProjectPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Add past entries" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: /Brushes/ }));
    answers["/v1/spending-without-project"] = { entries: [entry("Ladder")], hasMore: false };
    fireEvent.change(screen.getByLabelText("Search your spending"), { target: { value: "ladder" } });
    fireEvent.click(await screen.findByRole("checkbox", { name: /Ladder/ }));
    fireEvent.click(screen.getByRole("button", { name: "Add 2 entries" }));
    await waitFor(() => expect(writes()).toEqual([["POST", "/v1/projects/paint/spending", { entryIds: ["Brushes", "Ladder"] }]]));
    await waitFor(() => expect(screen.queryByLabelText("Search your spending")).not.toBeInTheDocument());
  });

  it("sets, refuses and removes a budget", async () => {
    render(<ProjectPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Change the budget" }));
    const budget = screen.getByLabelText("Budget (ZMW)");
    expect(budget).toHaveValue("8000.00");
    fireEvent.change(budget, { target: { value: "lots" } });
    fireEvent.click(screen.getByRole("button", { name: "Save project" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a budget such as 8000");
    expect(writes()).toEqual([]);
    fireEvent.change(budget, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save project" }));
    await waitFor(() => expect(writes()[0]?.[2]).toMatchObject({ name: "Paint the house", budgetMinor: 0, budgetCurrency: "ZMW" }));
  });
});

describe("choosing a project for an expense", () => {
  function Adding({ projectId }: { projectId?: string }) {
    const { message, dismiss, confirm } = useSavedMessage();
    return <><AddEntryDialog open onClose={vi.fn()} onSaved={(saved) => void confirm(saved)} initialEntryKind="expense_living" initialProjectId={projectId} /><SavedToast message={message} onDismiss={dismiss} /></>;
  }

  it("starts on the project it was opened from, and says what is left of it", async () => {
    render(<Adding projectId="paint" />);
    fireEvent.change(await screen.findByLabelText("Amount"), { target: { value: "430" } });
    await waitFor(() => expect(screen.getByLabelText("Project")).toHaveValue("paint"));
    fireEvent.click(screen.getByRole("button", { name: "Save entry" }));
    await waitFor(() => expect(writes()[0]?.[2]).toMatchObject({ amount: 43000, projectId: "paint" }));
    expect(await screen.findByText(/4,650 left for Paint the house/)).toBeInTheDocument();
  });

  it("does not ask someone who keeps no projects", async () => {
    answers["/v1/projects"] = { projects: [{ ...paint, status: "done" }] };
    render(<Adding />);
    await screen.findByLabelText("Amount");
    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith("/v1/projects", expect.anything()));
    expect(screen.queryByLabelText("Project")).not.toBeInTheDocument();
  });

  const edit = (transaction: EditableTransaction) => render(<EditTransactionDialog transaction={transaction} accounts={[cash]} categories={[]} onClose={vi.fn()} />);

  it("changes it afterwards, and only says so when it did change", async () => {
    edit(expense);
    await screen.findByRole("option", { name: "Paint the house" });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0][2].projectId).toBeUndefined();
    await waitFor(() => expect(screen.getByRole("button", { name: "Save changes" })).toBeEnabled());
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(writes()[1]?.[2].projectId).toBe(""));
  });

  it("leaves a fee with its payment", () => {
    edit({ ...expense, originEventType: "transaction_fee" });
    expect(screen.queryByLabelText("Project")).not.toBeInTheDocument();
  });

  it("keeps the project of an entry still waiting to be sent when something else is corrected", async () => {
    const item: PendingTransaction = { id: "q", createdAt: 1, userId: "me", rejection: "no", payload: { transactionDate: "2027-01-06", entryKind: "expense_living", amount: 1000, currency: "ZMW", accountId: "cash", note: "Paint", projectId: "paint" } };
    render(<QueuedEntriesDialog open userId="me" rejected={[item]} unowned={[]} onChanged={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit Paint" }));
    fireEvent.change(await screen.findByLabelText(/Amount/), { target: { value: "12" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.retry).toHaveBeenCalledWith(item, expect.objectContaining({ amount: 1200, projectId: "paint" })));
  });
});
