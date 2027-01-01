import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import BondsDashboardPage from "./page";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn(), signedIn: null as unknown }));

vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.signedIn ?? mocks.apiCall }));
vi.mock("@/lib/use-user-currency", () => ({ useUserCurrency: () => ({ currency: "ZMW", loading: false }) }));
vi.mock("@/lib/use-unified-dashboard", () => ({
  useUnifiedDashboard: () => ({
    loading: false,
    data: {
      currency: "ZMW",
      assets: [{
        assetId: "bond-1",
        name: "ZM1000007659",
        symbol: "ZM1000007659",
        assetClass: "bond",
        currency: "ZMW",
        investedAmountMinor: 200_000,
        currentValueMinor: 200_000,
        hasPosition: true,
      }],
    },
  }),
}));

const summary = {
  currency: "ZMW",
  holdingCount: 1,
  principalMinor: 200_000,
  couponGrossReceivedMinor: 20_000,
  couponTaxWithheldMinor: 3_000,
  couponNetReceivedMinor: 17_000,
  couponsReceivedCount: 2,
  reinvestedMinor: 0,
  paidToCashMinor: 17_000,
  principalRedeemedMinor: 0,
  couponNetOutstandingMinor: 51_000,
  nextCouponDate: "2027-03-08",
  nextCouponNetMinor: 8_500,
};

const day = (value: string) => new Date(`${value}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

const payment = (changed: object) => ({ assetId: "bond-1", name: "ZM1000007659", currency: "ZMW", eventType: "coupon", netAmountMinor: 8_500, ...changed });

function answerPayments(payments: object[]) {
  mocks.apiCall.mockImplementation((path: string) => {
    if (path === "/v1/bonds") return Promise.resolve([{ assetId: "bond-1", issueDate: "2026-03-08", maturityDate: "2029-03-08" }]);
    return Promise.resolve(path === "/v1/bonds/payments" ? payments : []);
  });
}

describe("BondsDashboardPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.signedIn = null;
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/bonds") {
        return Promise.resolve([{ assetId: "bond-1", issueDate: "2026-03-08", maturityDate: "2029-03-08" }]);
      }
      if (path === "/v1/bonds/summary") {
        return Promise.resolve([summary]);
      }
      return Promise.resolve([]);
    });
  });

  it("shows what each bond pays next and when it matures", async () => {
    answerPayments([payment({ id: "c2", scheduledDate: "2027-09-08", due: false })]);
    render(<BondsDashboardPage />);

    const matures = new Date("2029-03-08T00:00:00").toLocaleDateString(undefined, { month: "short", year: "numeric" });
    expect(await screen.findByText(`Next payment ZMW 85.00 on ${day("2027-09-08")} · Matures ${matures}`)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "To confirm" })).not.toBeInTheDocument();
  });

  it("puts what is due first, one line for each bond, and opens the right payment", async () => {
    answerPayments([
      payment({ id: "c1", scheduledDate: "2026-09-08", due: true }),
      payment({ id: "c2", scheduledDate: "2027-03-08", due: true }),
      payment({ id: "c3", scheduledDate: "2027-09-08", due: false }),
    ]);
    render(<BondsDashboardPage />);

    const due = await screen.findByRole("region", { name: "To confirm" });
    expect(within(due).getAllByRole("listitem")).toHaveLength(1);
    expect(due).toHaveTextContent(`Coupon due ${day("2026-09-08")} 1 more`);
    expect(within(due).getByRole("link", { name: "Confirm coupon from ZM1000007659" })).toHaveAttribute("href", "/investments/bond-1?confirm=c1");
    const headings = screen.getAllByRole("heading").map(({ textContent }) => textContent);
    expect(headings.indexOf("To confirm")).toBeLessThan(headings.indexOf("Your bonds"));
  });

  it("says so when it could not check what is due", async () => {
    mocks.apiCall.mockImplementation((path: string) => path === "/v1/bonds/payments" ? Promise.reject(new Error("offline")) : Promise.resolve([]));
    render(<BondsDashboardPage />);

    expect(await screen.findByText(/couldn't check which payments are due/)).toBeInTheDocument();
  });

  it("takes that back when the try before the session was known is followed by one that works", async () => {
    mocks.apiCall.mockRejectedValue(new Error("unauthorized"));
    const { rerender } = render(<BondsDashboardPage />);
    expect(await screen.findByText(/couldn't check which payments are due/)).toBeInTheDocument();

    const due = [payment({ id: "c1", scheduledDate: "2026-09-08", due: true })];
    mocks.signedIn = (path: string) => Promise.resolve(path === "/v1/bonds/payments" ? due : []);
    rerender(<BondsDashboardPage />);

    expect(await screen.findByRole("region", { name: "To confirm" })).toBeInTheDocument();
    expect(screen.queryByText(/couldn't check which payments are due/)).not.toBeInTheDocument();
  });

  it("still lists holdings when the bond dates cannot be loaded", async () => {
    mocks.apiCall.mockRejectedValue(new Error("offline"));
    render(<BondsDashboardPage />);

    expect(await screen.findByRole("link", { name: /ZM1000007659/ })).toBeInTheDocument();
    expect(screen.queryByText(/Matures \w/)).not.toBeInTheDocument();
  });

  it("reports coupon income received as the gain, not the change in carrying value", async () => {
    render(<BondsDashboardPage />);

    expect(await screen.findByText("Coupon income received")).toBeInTheDocument();
    // Value less principal is structurally zero for a bond, so a +0.00 gain
    // would be the meaningless figure this replaced.
    expect(screen.getByText(/\+ZMW\s?170\.00/)).toBeInTheDocument();
    expect(screen.getByText(/2 payments/)).toBeInTheDocument();
    expect(screen.getByText(/8\.5% of principal/)).toBeInTheDocument();
  });

  it("shows the withholding tax that produced the net figure", async () => {
    render(<BondsDashboardPage />);

    expect(await screen.findByText(/ZMW\s?200\.00 gross, less ZMW\s?30\.00 withholding tax/)).toBeInTheDocument();
  });

  it("keeps scheduled coupons out of the gain and labels them as still to come", async () => {
    render(<BondsDashboardPage />);

    const outstanding = await screen.findByText(/Still scheduled/);
    expect(outstanding).toHaveTextContent(/ZMW\s?510\.00/);
    expect(outstanding).toHaveTextContent(/next ZMW\s?85\.00/);
    // The projected total must never be presented as income received.
    expect(screen.queryByText(/\+ZMW\s?510\.00/)).not.toBeInTheDocument();
  });

  it("separates no coupons yet from an unavailable figure", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/bonds") {
        return Promise.resolve([{ assetId: "bond-1", issueDate: "2026-03-08", maturityDate: "2029-03-08" }]);
      }
      if (path === "/v1/bonds/summary") {
        return Promise.reject(new Error("offline"));
      }
      return Promise.resolve([]);
    });
    render(<BondsDashboardPage />);

    // Reporting a confident zero here would misstate income.
    expect(await screen.findByText(/couldn't load coupon income/i)).toBeInTheDocument();
    expect(screen.queryByText(/No coupons paid yet/)).not.toBeInTheDocument();
  });

  it("reports no coupons yet when none have been paid", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/bonds") {
        return Promise.resolve([{ assetId: "bond-1", issueDate: "2026-03-08", maturityDate: "2029-03-08" }]);
      }
      if (path === "/v1/bonds/summary") {
        return Promise.resolve([{
          ...summary,
          couponGrossReceivedMinor: 0,
          couponTaxWithheldMinor: 0,
          couponNetReceivedMinor: 0,
          couponsReceivedCount: 0,
          paidToCashMinor: 0,
        }]);
      }
      return Promise.resolve([]);
    });
    render(<BondsDashboardPage />);

    expect(await screen.findByText(/No coupons paid yet/)).toBeInTheDocument();
  });

  it("measures how long bonds have been held from their issue date, since bonds have no purchase lots", async () => {
    const months = Array.from({ length: 12 }, (_, index) => ({
      month: new Date(Date.UTC(2025, 10 + index, 1)).toISOString().slice(0, 7),
      investedMinor: index === 4 ? 200_000 : 0,
    }));
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/bonds") return Promise.resolve([{ assetId: "bond-1", issueDate: "2026-03-08", maturityDate: "2029-03-08" }]);
      if (path === "/v1/bonds/summary") return Promise.resolve([summary]);
      if (path === "/v1/investments/activity") {
        return Promise.resolve({
          asOf: "2026-10-01",
          scopes: {
            bond: [{ currency: "ZMW", months, monthsInARow: 0, averageHoldingDays: null, firstPurchaseDate: "2026-03-08", totalContributedMinor: 200_000 }],
          },
          holdings: [],
          targets: {},
        });
      }
      return Promise.resolve([]);
    });
    render(<BondsDashboardPage />);

    // 8 March to 1 October is 207 days, which reads as 7 months.
    expect(await screen.findByText("Held for")).toBeInTheDocument();
    expect(screen.getByText("7 months")).toBeInTheDocument();
    expect(screen.getByText("Matures next").nextSibling).toHaveTextContent(/ZM1000007659 in 29 months/);
  });
});
