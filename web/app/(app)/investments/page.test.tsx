import { render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InvestmentsPage from "./page";

const mocks = vi.hoisted(() => ({
  apiCall: vi.fn(),
  dashboard: vi.fn(),
}));

vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));
vi.mock("@/lib/use-user-currency", () => ({ useUserCurrency: () => ({ currency: "ZMW", loading: false }) }));
vi.mock("@/lib/use-unified-dashboard", () => ({
  useUnifiedDashboard: () => mocks.dashboard(),
}));

const assets = [
  {
    assetId: "stock-1",
    name: "Zambeef",
    symbol: "ZMBF",
    assetClass: "stock",
    currency: "ZMW",
    investedAmountMinor: 100_000,
    currentValueMinor: 120_000,
    hasPosition: true,
  },
  {
    assetId: "bond-1",
    name: "GRZ 2029",
    symbol: null,
    assetClass: "bond",
    currency: "ZMW",
    investedAmountMinor: 500_000,
    currentValueMinor: 500_000,
    hasPosition: true,
  },
  {
    assetId: "stock-2",
    name: "Untraded",
    symbol: "UNT",
    assetClass: "stock",
    currency: "ZMW",
    investedAmountMinor: 0,
    currentValueMinor: 0,
    hasPosition: false,
  },
];

/** The card, and not the shortcut to the same place at the top of the page. */
const dashboard = (name: RegExp) => within(screen.getByRole("region", { name: "Investment dashboards" })).getByRole("link", { name });

describe("InvestmentsPage", () => {
  beforeEach(() => {
    mocks.apiCall.mockReset();
    mocks.dashboard.mockReset();
    mocks.dashboard.mockReturnValue({ data: { currency: "ZMW", assets }, loading: false });
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/savings-groups") return Promise.resolve([{
        id: "group-1",
        name: "Chilimba",
        currency: "ZMW",
        isShareoutGroup: true,
        currentBalance: 50_000,
        contributedMinor: 45_000,
      }]);
      if (path === "/v1/savings-pockets") return Promise.resolve([{
        id: "pocket-1",
        accountId: "account-1",
        name: "Patumba Pocket",
        currency: "ZMW",
        currentBalanceMinor: 25_000,
        netContributionsMinor: 24_000,
        interestEarnedMinor: 1_000,
      }]);
      return Promise.resolve([]);
    });
  });

  it("links to a compact dashboard for every managed investment type", async () => {
    render(<InvestmentsPage />);

    await screen.findByRole("region", { name: "Investment dashboards" });
    expect(dashboard(/Stocks/)).toHaveAttribute("href", "/investments/stocks");
    expect(dashboard(/Government bonds/)).toHaveAttribute("href", "/investments/bonds");
    expect(within(screen.getByRole("navigation", { name: "Jump to" })).getByRole("link", { name: "Government bonds" })).toHaveAttribute("href", "/investments/bonds");
    expect(dashboard(/Savings pockets/)).toHaveAttribute("href", "/investments/savings-pockets");
    await waitFor(() => expect(dashboard(/Savings groups/)).toHaveAttribute("href", "/investments/savings-groups"));
    // The overview is not a holdings list; each dashboard has its own.
    const dashboards = screen.getByRole("region", { name: "Investment dashboards" });
    expect(within(dashboards).queryByText("Zambeef")).not.toBeInTheDocument();
    expect(within(dashboards).queryByText("GRZ 2029")).not.toBeInTheDocument();
  });

  it("keeps holdings with no position out of totals and summarizes them on the type card", async () => {
    render(<InvestmentsPage />);

    const summary = await screen.findByRole("region", { name: "ZMW portfolio summary" });
    // 120,000 + 500,000 + 50,000 + 25,000 minor units, excluding the untraded stock.
    await waitFor(() =>
      expect(within(summary).getByText(/6,950\.00/)).toBeInTheDocument(),
    );
    expect(within(summary).getByText(/4 active holdings/)).toBeInTheDocument();
    expect(dashboard(/Stocks/)).toHaveTextContent("1 waiting");
  });

  it("never adds currencies together", async () => {
    mocks.dashboard.mockReturnValue({
      data: {
        currency: "ZMW",
        assets: [
          { ...assets[0], currency: "USD", currentValueMinor: 900_000, investedAmountMinor: 800_000 },
          assets[1],
        ],
      },
      loading: false,
    });
    mocks.apiCall.mockResolvedValue([]);

    render(<InvestmentsPage />);

    const usd = await screen.findByRole("region", { name: "USD portfolio summary" });
    const zmw = screen.getByRole("region", { name: "ZMW portfolio summary" });
    expect(within(usd).getByText("Portfolio value").parentElement).toHaveTextContent(/9,000\.00/);
    expect(within(zmw).getByText("Portfolio value").parentElement).toHaveTextContent(/5,000\.00/);
    expect(within(zmw).queryByText(/9,000\.00/)).not.toBeInTheDocument();
  });

  it("counts each kind's own return: dividends, coupons, interest", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/investments/activity") {
        return Promise.resolve({
          asOf: "2026-10-01",
          scopes: {},
          targets: {},
          holdings: [
            { kind: "stock", id: "stock-1", lastContributionDate: null, incomeMinor: 3_000 },
            { kind: "bond", id: "bond-1", lastContributionDate: null, incomeMinor: 40_000 },
          ],
        });
      }
      return Promise.resolve([]);
    });

    render(<InvestmentsPage />);

    const summary = await screen.findByRole("region", { name: "ZMW portfolio summary" });
    // Stock price +200 and dividends +30; bond coupons +400. A bond's value
    // less cost is zero and adds nothing.
    await waitFor(() => expect(within(summary).getByText("Total return").parentElement).toHaveTextContent(/\+.*630\.00/));
    const income = within(summary).getByText("Income received").parentElement;
    expect(income).toHaveTextContent(/dividends ZMW\s?30\.00/);
    expect(income).toHaveTextContent(/coupons ZMW\s?400\.00/);
    expect(dashboard(/Government bonds/)).toHaveTextContent(/400\.00.*in coupons/);
  });

  it("does not show a return it cannot work out", async () => {
    mocks.apiCall.mockImplementation((path: string) =>
      path === "/v1/investments/activity" ? Promise.reject(new Error("down")) : Promise.resolve([]),
    );
    render(<InvestmentsPage />);
    const summary = await screen.findByRole("region", { name: "ZMW portfolio summary" });
    await waitFor(() => expect(within(summary).getByText(/Income could not be loaded/)).toBeInTheDocument());
  });
});
