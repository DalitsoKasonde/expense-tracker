import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ExpectedMoneyPage from "@/app/(app)/forecast/expected/page";
import ForecastPage from "@/app/(app)/forecast/page";
import { ShortWarning } from "@/components/planning/forecast-parts";
import { setDeviceUser } from "@/lib/device-user";
import { axisAmount, eventText, forecastChart, laterText, lowestText, ordinalDay, roughly, withLeft, type Forecast, type ForecastEvent } from "@/lib/forecast";
import { addDays } from "@/lib/planning";
import { installTestStorage } from "@/lib/test-storage";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "me" }, accessToken: "token" }, status: "authenticated" }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/forecast", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));

const date = "2027-01-18";
const event = (day: string, name: string, amountMinor: number, more: Partial<ForecastEvent> = {}): ForecastEvent => ({ day, kind: amountMinor > 0 ? "income" : "bill", name, amountMinor, wasDue: null, estimated: false, ...more });

function forecastOf(startMinor: number, events: ForecastEvent[], more: Partial<Forecast> = {}): Forecast {
  let balanceMinor = startMinor;
  const days = Array.from({ length: 61 }, (_, index) => {
    const day = addDays(date, index);
    balanceMinor += events.filter((one) => one.day === day).reduce((sum, one) => sum + one.amountMinor, index ? -12000 : 0);
    return { day, balanceMinor };
  });
  return {
    date, currency: "ZMW", startMinor, everydayMinor: 12000, usualEverydayMinor: 12000, everydayIsSet: false, days, events,
    lowest: days.reduce((low, one) => (one.balanceMinor < low.balanceMinor ? one : low)), short: null, unknownBills: [], suggestion: null, otherCurrencies: [],
    income: [{ id: "pay", name: "Salary", amountMinor: 1200000, currency: "ZMW", frequency: "monthly", nextOn: "2027-01-25" }], ...more,
  };
}
const fine = forecastOf(520000, [event("2027-01-20", "Internet", -45000), event("2027-01-25", "Salary", 1200000), event("2027-01-25", "Rent", -350000), event("2027-02-25", "Salary", 1200000)]);
const fees = [event("2027-01-22", "School fees", -250000), event("2027-01-25", "Salary", 1200000), event("2027-02-25", "Salary", 1200000)];
const tight = forecastOf(210000, fees, { short: { from: "2027-01-22", day: "2027-01-24", shortMinor: 112000, untilDay: "2027-01-25", untilName: "Salary", advice: { name: "School fees", day: "2027-01-25", after: "Salary" } } });

let answer: Forecast;
const writes = () => mocks.apiCall.mock.calls.filter(([, call]) => call?.method).map(([path, call]) => [call.method, path, call.body]);
const text = (element: Element) => (element.textContent ?? "").replace(/\s/g, " ");

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: new Date("2027-01-18T10:00:00Z") });
  installTestStorage();
  setDeviceUser("me");
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  answer = fine;
  mocks.apiCall.mockReset().mockImplementation(async () => structuredClone(answer));
});
afterEach(() => vi.useRealTimers());

describe("Forecast", () => {
  it("leads with the least there should be, and why then", async () => {
    render(<ForecastPage />);
    const card = text(await screen.findByRole("region", { name: "The lowest point" }));
    expect(card).toMatch(/The least you should have.*4,030.*on Sun 24 Jan, just before Salary arrives/);
    expect(card).toContain("You have 5,200 to spend today. Savings are not counted.");
    expect(screen.getByText("The next 60 days, to 19 March")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "What could help" })).not.toBeInTheDocument();
  });

  it("says how short, until when, and what would help", async () => {
    answer = tight;
    render(<ForecastPage />);
    expect(text(await screen.findByRole("region", { name: "The lowest point" }))).toMatch(/You could be short by.*1,120.*on Sun 24 Jan, until Salary arrives on Mon 25 Jan/);
    expect(screen.getByRole("region", { name: "What could help" })).toHaveTextContent("Paying School fees on Mon 25 Jan, once Salary has arrived, would keep you above zero.");
  });

  it("does not hide a deeper shortage behind the first one", () => {
    expect(laterText({ ...tight, lowest: { day: "2027-03-19", balanceMinor: -300000 } })).toMatch(/Later it could be more: .*3,000 short on Fri 19 Mar\./);
    expect(laterText(tight)).toBe("");
  });

  it("shows any day under the finger", async () => {
    const { container } = render(<ForecastPage />);
    await screen.findByText("Touch or point at the chart to see any day.");
    const touch = container.querySelector(".forecastTouch")!;
    touch.getBoundingClientRect = () => ({ left: 100, width: 600 }) as DOMRect;
    fireEvent(touch, new MouseEvent("pointermove", { bubbles: true, clientX: 122 }));
    expect(text(container.querySelector(".forecastLook")!)).toMatch(/^Wed 20 Jan: .*4,510$/);
  });

  it("changes the everyday amount, allows nothing, and can go back to usual", async () => {
    render(<ForecastPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Change everyday spending" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("button", { name: "Use my usual" })).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText(/Each day/), { target: { value: "0" } });
    answer = { ...fine, everydayMinor: 0, everydayIsSet: true };
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes()).toEqual([["POST", "/v1/forecast/everyday", { amountMinor: 0 }]]));
    expect(await screen.findByRole("region", { name: "Everyday spending" })).toHaveTextContent("Everyday spending: 0 a day");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Change everyday spending" }));
    expect(screen.getByLabelText(/Each day/)).toHaveValue("0");
    fireEvent.click(screen.getByRole("button", { name: "Use my usual" }));
    await waitFor(() => expect(writes().at(-1)).toEqual(["POST", "/v1/forecast/everyday", { amountMinor: null }]));
  });

  it("says what it has left out, and asks for the money expected", async () => {
    answer = { ...fine, income: [], unknownBills: ["ZESCO"], otherCurrencies: ["USD"] };
    render(<ForecastPage />);
    expect(await screen.findByText(/amount is not known yet: ZESCO/)).toBeInTheDocument();
    expect(screen.getByText(/in USD is left out/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add expected money" })).toHaveAttribute("href", "/forecast/expected");
  });
});

describe("Expected money", () => {
  it("offers regular pay, and adds it or stops asking", async () => {
    answer = { ...fine, income: [], suggestion: { name: "December pay", amountMinor: 1210000, lastOn: "2026-12-24", nextOn: "2027-01-24" } };
    render(<ExpectedMoneyPage />);
    expect(await screen.findByRole("region", { name: "Regular money" })).toHaveTextContent("Is this your salary?You received about 12,100 near the 24th in each of the last 3 months.");
    fireEvent.click(screen.getByRole("button", { name: "No" }));
    await waitFor(() => expect(writes()).toEqual([["POST", "/v1/forecast/decline", { amountMinor: 1210000 }]]));
    fireEvent.click(await screen.findByRole("button", { name: "Yes, add it" }));
    await waitFor(() => expect(writes()[1]).toEqual(["POST", "/v1/expected-income", { name: "Salary", amountMinor: 1210000, currency: "ZMW", frequency: "monthly", nextOn: "2027-01-24" }]));
  });

  it("adds, changes and deletes", async () => {
    render(<ExpectedMoneyPage />);
    expect(await screen.findByText("Next expected Mon 25 Jan. Every month.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add expected money" }));
    let dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Bonus" } });
    fireEvent.change(within(dialog).getByLabelText(/Amount/), { target: { value: "0" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("Enter an amount");
    fireEvent.change(within(dialog).getByLabelText(/Amount/), { target: { value: "2,000" } });
    fireEvent.change(within(dialog).getByLabelText("How often"), { target: { value: "once" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes()).toEqual([["POST", "/v1/expected-income", { name: "Bonus", amountMinor: 200000, currency: "ZMW", frequency: "once", nextOn: date }]]));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: 'Change "Salary"' }));
    dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(/Amount/), { target: { value: "13000" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes()[1]).toEqual(["PATCH", "/v1/expected-income/pay", { name: "Salary", amountMinor: 1300000, frequency: "monthly", nextOn: "2027-01-25" }]));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: 'Delete "Salary"' }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(writes()[2]?.slice(0, 2)).toEqual(["DELETE", "/v1/expected-income/pay"]));
  });
});

describe("the words and the chart", () => {
  it("warns on Today with the day, the amount and the end of it", () => {
    render(<ShortWarning short={{ ...tight.short!, currency: "ZMW" }} date={date} />);
    expect(text(screen.getByRole("region", { name: "Money may run short" }))).toMatch(/You may run short on Fri 22 JanBy Sun 24 Jan you could be .*1,120 short, until Salary arrives on Mon 25 Jan\./);
  });

  it("says what is left once a day, after the last thing on it", () => {
    expect(withLeft(fine).slice(0, 3).map(({ leavesMinor }) => leavesMinor)).toEqual([451000, null, 1241000]);
  });

  it("says when something is late or only a guess", () => {
    expect(eventText(event(date, "Rent", -1, { wasDue: "2026-12-28" }), date)).toBe("Today · Bill, was due Mon 28 Dec");
    expect(eventText(event("2027-01-20", "ZESCO", -1, { estimated: true }), date)).toBe("Wed 20 Jan · Bill, same as last time");
    expect(lowestText({ lowest: { day: date, balanceMinor: 1 }, events: [], date })).toBe("today");
    expect(["2027-01-01", "2027-01-11", "2027-01-22", "2027-01-23"].map(ordinalDay)).toEqual(["the 1st", "the 11th", "the 22nd", "the 23rd"]);
    expect([roughly(12345), roughly(450)]).toEqual([12300, 450]);
  });

  it("keeps every point and zero on the chart, whatever the amounts", () => {
    for (const days of [fine.days, tight.days, fine.days.map((one) => ({ ...one, balanceMinor: 0 })), fine.days.map((one) => ({ ...one, balanceMinor: -one.balanceMinor })), fine.days.map((one) => ({ ...one, balanceMinor: 7 }))]) {
      const chart = forecastChart(days);
      for (const { balanceMinor } of days) {
        expect(chart.y(balanceMinor)).toBeGreaterThanOrEqual(0);
        expect(chart.y(balanceMinor)).toBeLessThanOrEqual(100);
      }
      expect(chart.ticks.map(({ minor }) => axisAmount(minor))).toContain("0");
      expect(chart.ticks.length).toBeLessThanOrEqual(7);
      expect(new Set(chart.ticks.map(({ minor }) => axisAmount(minor))).size).toBe(chart.ticks.length);
    }
    expect(forecastChart(fine.days).months.map(({ day }) => day)).toEqual(["2027-02-01", "2027-03-01"]);
  });
});
