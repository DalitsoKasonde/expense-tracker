import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import GoalsPage from "@/app/(app)/vision/page";
import { ApiRequestError } from "@/lib/api-error";
import { setDeviceUser } from "@/lib/device-user";
import { notifyEntriesChanged } from "@/lib/entries-bus";
import { goalMoney, percentOf, type GoalDetail, type GoalSaving } from "@/lib/planning";
import { installTestStorage } from "@/lib/test-storage";
import { GoalEditor } from "./goal-editor";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn(), entry: vi.fn() }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "me" } }, status: "authenticated" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));
vi.mock("@/lib/use-user-currency", () => ({ useUserCurrency: () => ({ currency: "ZMW", loading: false }) }));
vi.mock("@/components/add-entry-dialog", () => ({ AddEntryDialog: (props: { open: boolean }) => { if (props.open) mocks.entry(props); return null; } }));

const saving = (id: string, savedMinor: number, targetMinor: number | null, currency = "ZMW"): GoalSaving => ({ id, name: id, accountId: `account-${id}`, currency, savedMinor, targetMinor });
let goal: GoalDetail;
let groups: unknown[];
let refuse: Error | null;
const writes = () => mocks.apiCall.mock.calls.filter(([, call]) => call?.method);
// The closed dialogs are in the page too.
const field = (label: RegExp) => within(document.querySelector<HTMLElement>("dialog[open]")!).getByLabelText(label);
const type = (label: RegExp, value: string) => fireEvent.change(field(label), { target: { value } });

beforeEach(() => {
  installTestStorage();
  setDeviceUser("me");
  goal = { id: "g1", name: "Ocean", reason: "", photoId: null, reachedAt: null, nextStepId: null, nextStep: null, stepCount: 0, doneStepCount: 0, updatedAt: "2026-12-29T12:32:00Z", steps: [], savings: [] };
  groups = [];
  refuse = null;
  mocks.entry.mockReset();
  mocks.apiCall.mockReset().mockImplementation(async (path: string, call: { method?: string } = {}) => {
    if (call.method && refuse) throw refuse;
    if (path === "/v1/savings-groups") return groups;
    if (path === "/v1/goals") return { goals: [goal] };
    return structuredClone(goal);
  });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); };
});

it("never adds one currency to another, or savings without a target to a target", () => {
  expect(goalMoney({ savings: [saving("a", 100, 400), saving("b", 50, 100), saving("c", 999, null), saving("d", 7, 10, "USD")] })).toEqual([
    { currency: "ZMW", savedMinor: 150, targetMinor: 500 }, { currency: "USD", savedMinor: 7, targetMinor: 10 },
  ]);
  expect(goalMoney({ savings: [saving("c", 999, null)] })).toEqual([{ currency: "ZMW", savedMinor: 999, targetMinor: null }]);
  expect(goalMoney({})).toEqual([]);
  expect([percentOf(999, 1000), percentOf(1200, 1000), percentOf(-5, 1000)]).toEqual([99, 100, 0]);
});

it("shows on the board how much is saved", async () => {
  goal.savings = [saving("Flights", 3_840_000, 4_800_000)];
  render(<GoalsPage />);
  expect(await screen.findByText(/38,400\.00/)).toBeInTheDocument();
  expect(screen.getByRole("progressbar", { name: "Ocean, saved in ZMW" }).firstChild).toHaveStyle({ width: "80%" });
  // It has no steps, and that is nothing to point out once money measures it.
  expect(screen.queryByText("No steps yet")).not.toBeInTheDocument();
});

it("starts savings with exact amounts, under the same key until they are saved", async () => {
  render(<GoalEditor id="g1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Add savings" }));
  expect(field(/What it is for/)).toHaveValue("Ocean");
  const submit = () => fireEvent.click(screen.getByRole("button", { name: "Start saving" }));
  type(/How much you need/, "lots");
  submit();
  expect(await screen.findByRole("alert")).toHaveTextContent("Enter how much you need");
  expect(writes()).toHaveLength(0);
  type(/How much you need/, "48,000.29");
  type(/Already saved/, "0.29");
  refuse = new Error("answer lost");
  submit();
  await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("offline"));
  refuse = null;
  submit();
  await waitFor(() => expect(screen.queryByRole("button", { name: "Start saving" })).not.toBeInTheDocument());
  const [first, second] = writes();
  expect(first[1].body).toEqual({ goalId: "g1", name: "Ocean", targetMinor: 4_800_029, alreadySavedMinor: 29, currency: "ZMW" });
  expect(second).toEqual(first);
});

it("offers only savings that are free, and says why one was refused", async () => {
  const group = (id: string, extra = {}) => ({ id, name: id, currency: "ZMW", isShareoutGroup: false, currentBalance: 0, targetMinor: 1, ...extra });
  groups = [group("Hotel"), group("Village", { isShareoutGroup: true }), group("Taken", { goalId: "g2" })];
  render(<GoalEditor id="g1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Add savings" }));
  fireEvent.click(await screen.findByRole("button", { name: "I already have some" }));
  expect(within(screen.getByRole("combobox")).getAllByRole("option").map((option) => option.textContent)).toEqual(["Choose one", "Hotel (ZMW)"]);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "Hotel" } });
  refuse = new ApiRequestError("those savings are already part of another goal", 400);
  fireEvent.click(screen.getByRole("button", { name: "Add to this goal" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Those savings are already part of another goal.");
  expect(writes()[0][1].body).toEqual({ goalId: "g1", savingsId: "Hotel" });
});

it("puts money in, changes the target, and lets go", async () => {
  goal.savings = [saving("Flights", 29, 100_029)];
  render(<GoalEditor id="g1" />);
  fireEvent.click(await screen.findByRole("button", { name: 'Put money in "Flights"' }));
  expect(mocks.entry).toHaveBeenLastCalledWith(expect.objectContaining({ initialEntryKind: "saving_transfer", initialDestinationAccountId: "account-Flights" }));
  goal.savings = [saving("Flights", 50_029, 100_029)];
  act(() => notifyEntriesChanged());
  expect(await screen.findByText("50%")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: 'Change the target of "Flights"' }));
  expect(field(/How much you need/)).toHaveValue("1000.29");
  type(/How much you need/, "900");
  fireEvent.click(screen.getByRole("button", { name: "Save target" }));
  await waitFor(() => expect(writes().at(-1)).toMatchObject(["/v1/goal-savings/Flights", { method: "PATCH", body: { goalId: "g1", targetMinor: 90_000 } }]));
  fireEvent.click(screen.getByRole("button", { name: 'Take "Flights" off this goal' }));
  await waitFor(() => expect(writes().at(-1)).toMatchObject(["/v1/goal-savings/Flights?goalId=g1", { method: "DELETE" }]));
});

it("suggests the goal's name as it is now, and only for the first savings", async () => {
  render(<GoalEditor id="g1" />);
  const add = await screen.findByRole("button", { name: "Add savings" });
  goal.name = "Ocean with Mum";
  act(() => notifyEntriesChanged());
  await waitFor(() => expect(screen.getAllByDisplayValue("Ocean with Mum").length).toBeGreaterThan(0));
  fireEvent.click(add);
  expect(field(/What it is for/)).toHaveValue("Ocean with Mum");
  type(/How much you need/, "10");
  // The goal answered next does not show the new savings yet.
  fireEvent.click(screen.getByRole("button", { name: "Start saving" }));
  await waitFor(() => expect(document.querySelector("dialog[open]")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Add savings" }));
  expect(field(/What it is for/)).toHaveValue("");
});

it("leaves the next savings alone when a slow answer comes back", async () => {
  goal.savings = [saving("Flights", 0, 100), saving("Hotel", 0, 200)];
  render(<GoalEditor id="g1" />);
  fireEvent.click(await screen.findByRole("button", { name: 'Change the target of "Flights"' }));
  let answer: (value: unknown) => void = () => {};
  mocks.apiCall.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
  fireEvent.click(screen.getByRole("button", { name: "Save target" }));
  act(() => document.querySelector<HTMLDialogElement>("dialog[open]")!.close());
  fireEvent.click(screen.getByRole("button", { name: 'Change the target of "Hotel"' }));
  await act(async () => answer(goal));
  expect(field(/How much you need/)).toHaveValue("2.00");
});

it("goes back to starting new savings when the last free one is taken", async () => {
  groups = [{ id: "Hotel", name: "Hotel", currency: "ZMW", isShareoutGroup: false, currentBalance: 0, targetMinor: 1 }];
  render(<GoalEditor id="g1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Add savings" }));
  fireEvent.click(await screen.findByRole("button", { name: "I already have some" }));
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "Hotel" } });
  groups = [];
  refuse = new ApiRequestError("those savings are already part of another goal", 400);
  fireEvent.click(screen.getByRole("button", { name: "Add to this goal" }));
  expect(await screen.findByRole("button", { name: "Start saving" })).toBeInTheDocument();
  expect(screen.getByRole("alert")).toHaveTextContent("already part of another goal");
});

it("never tells a screen reader that more than all of it is saved", async () => {
  goal.savings = [saving("Flights", 150, 100)];
  render(<GoalsPage />);
  const bar = await screen.findByRole("progressbar", { name: "Ocean, saved in ZMW" });
  expect(bar).toHaveAttribute("aria-valuenow", "100");
  expect(bar).toHaveAttribute("aria-valuetext", "100%");
});
