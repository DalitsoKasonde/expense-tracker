import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import BudgetsPage from "@/app/(app)/budgets/page";
import { billNote, billsSentence, budgetLeft, daysToGo, shortMoney, type Budget } from "@/lib/budgets";
import { setDeviceUser } from "@/lib/device-user";
import { budgetMessage } from "@/lib/saved-feedback";
import { installTestStorage } from "@/lib/test-storage";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn(), search: "" }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "me" }, accessToken: "token" }, status: "authenticated" }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/budgets", useSearchParams: () => new URLSearchParams(mocks.search), useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));

const choice = (categoryId: string, name: string, usualMinor = 0, budgetId: string | null = null) => ({ categoryId, name, hasSubcategories: false, budgetId, usualMinor, ownUsualMinor: usualMinor });
const empty: Budget = {
  date: "2027-01-18", month: "2027-01", currency: "ZMW", budgetedMinor: 0, spentMinor: 0, billsMinor: 0, categories: [], otherSpentMinor: 24000, otherBillsMinor: 0, otherCurrencies: [],
  choices: [choice("gifts", "Gifts"), choice("food", "Food", 246000), choice("fares", "Transport", 118000)],
};
const set: Budget = {
  ...empty, budgetedMinor: 370000, spentMinor: 295000, billsMinor: 50000,
  categories: [
    { categoryId: "food", name: "Food", amountMinor: 250000, spentMinor: 164000, essential: true, bills: [{ name: "Milk", day: "2027-01-28", amountMinor: 50000 }] },
    { categoryId: "fares", name: "Transport", amountMinor: 120000, spentMinor: 131000, essential: false, bills: [] },
  ],
  choices: [choice("gifts", "Gifts"), choice("food", "Food", 246000, "food"), choice("fares", "Transport", 118000, "fares")],
};
const money = (minor: number) => shortMoney(minor, "ZMW").replace(/\s/g, " ");
const text = (element: Element) => (element.textContent ?? "").replace(/\s/g, " ");

let answers: Record<string, unknown>;
const writes = () => mocks.apiCall.mock.calls.filter(([, call]) => call?.method).map(([path, call]) => [call.method, path, call.body]);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date("2027-01-18T10:00:00Z") });
  installTestStorage();
  setDeviceUser("me");
  mocks.search = "";
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  answers = { "/v1/budgets": set };
  mocks.apiCall.mockReset().mockImplementation(async (path: string, call?: { method?: string }) => {
    if (call?.method) return structuredClone(answers["/v1/budgets"] = set);
    if (!(path in answers)) throw new Error("unreachable");
    return structuredClone(answers[path]);
  });
});
afterEach(() => vi.useRealTimers());

describe("Budgets", () => {
  it("starts from what is usually spent, and leaves out what was emptied", async () => {
    answers["/v1/budgets"] = empty;
    render(<BudgetsPage />);
    expect(await screen.findByLabelText(/^Food/)).toHaveValue("2460");
    fireEvent.change(screen.getByLabelText(/^Transport/), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Add another category"), { target: { value: "gifts" } });
    fireEvent.change(screen.getByLabelText("Gifts"), { target: { value: "50.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save budget" }));
    await waitFor(() => expect(writes()).toEqual([["POST", "/v1/budgets", { currency: "ZMW", amounts: [{ categoryId: "food", amountMinor: 246000 }, { categoryId: "gifts", amountMinor: 5050 }] }]]));
    expect(await screen.findByRole("heading", { name: "Budgets" })).toBeInTheDocument();
  });

  it("names the amount it cannot read, and saves nothing", async () => {
    answers["/v1/budgets"] = empty;
    render(<BudgetsPage />);
    fireEvent.change(await screen.findByLabelText(/^Transport/), { target: { value: "lots" } });
    fireEvent.click(screen.getByRole("button", { name: "Save budget" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter an amount for Transport");
    expect(writes()).toEqual([]);
  });

  it("says in words what is left, what is over and what the bills will take", async () => {
    render(<BudgetsPage />);
    const list = await screen.findByRole("list", { name: "Your budget" });
    expect(text(list)).toContain(`${money(86000)} left`);
    expect(text(list)).toContain(`${money(11000)} over`);
    expect(text(list)).toContain("Milk due 28 January");
    expect(text(screen.getByRole("region", { name: "The whole budget" }))).toContain(`${money(50000)} of this is for bills still to pay, so ${money(25000)} is free to spend.`);
    expect(text(screen.getByRole("region", { name: "Not in your budget" }))).toContain(money(24000));
    expect(text(screen.getByRole("region", { name: "Essentials" }))).toContain(`Food. Three months of emergency savings would be ${money(750000)}.`);
  });

  it("changes one category, and can remove it", async () => {
    render(<BudgetsPage />);
    fireEvent.click(await screen.findByRole("button", { name: 'Change the budget for "Transport"' }));
    let dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByLabelText(/Each month/)).toHaveValue("1200.00");
    fireEvent.click(within(dialog).getByRole("checkbox"));
    fireEvent.change(within(dialog).getByLabelText(/Each month/), { target: { value: "1,400" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: 'Change the budget for "Food"' }));
    dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(writes().map(([, , body]) => body.amounts[0])).toEqual([
      { categoryId: "fares", amountMinor: 140000, essential: true },
      { categoryId: "food", amountMinor: 0, essential: true },
    ]));
  });

  it("only offers a category that has no budget yet", async () => {
    render(<BudgetsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Add category" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getAllByRole("option").map((one) => one.textContent)).toEqual(["Choose one", "Gifts"]);
  });

  it("shows an earlier month without letting it be changed", async () => {
    mocks.search = "month=2026-12";
    answers["/v1/budgets?month=2026-12"] = { ...set, month: "2026-12", billsMinor: 0 };
    render(<BudgetsPage />);
    expect(await screen.findByText("Left at the end of the month")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Change the budget|Add category/ })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Next month" })).toHaveAttribute("href", "/budgets");
  });
});

describe("the words about a budget", () => {
  it("counts today among the days to go", () => {
    expect(daysToGo("2027-01-18")).toBe("14 days to go");
    expect(daysToGo("2028-02-29")).toBe("Last day of the month");
  });

  it("does not call money free when the bills need more than there is", () => {
    const sentence = (spentMinor: number) => billsSentence({ budgetedMinor: 10000, spentMinor, billsMinor: 5000, currency: "ZMW" }).replace(/\s/g, " ");
    expect(sentence(7000)).toBe(`Bills still to pay come to ${money(5000)}, which is ${money(2000)} more than this.`);
    expect(sentence(12000)).toBe(`Bills still to pay this month come to ${money(5000)}.`);
  });

  it("says a bill is late, and that there are others", () => {
    const bill = (day: string) => ({ name: "Rent", day, amountMinor: null });
    expect(billNote([bill("2027-01-05"), bill("2027-01-28")], "2027-01-18")).toBe("Rent was due 5 January, and 1 more bill");
  });

  it("tells what is left after an entry, only for its own month and currency", () => {
    const entry = { categoryId: "food", currency: "ZMW", transactionDate: "2027-01-18", amountMinor: 8500 };
    const left = budgetLeft(set, entry);
    expect(left).toEqual({ name: "Food", leftMinor: 86000 });
    expect(budgetMessage(entry, left!)).toMatch(/left for Food in January$/);
    expect(budgetMessage(entry, { name: "Food", leftMinor: -100 })).toMatch(/over budget for Food in January$/);
    expect(budgetLeft(set, { ...entry, currency: "USD" })).toBeNull();
    expect(budgetLeft(set, { ...entry, transactionDate: "2026-12-31" })).toBeNull();
    expect(budgetLeft(set, { ...entry, categoryId: "gifts" })).toBeNull();
  });
});
