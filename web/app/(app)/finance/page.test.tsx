import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

const session = { data: { accessToken: "t", user: { id: "me" } } };
const mocks = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock("next-auth/react", () => ({ useSession: () => session }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));
vi.mock("@/lib/offline-db", () => ({ belongsTo: () => true, getPendingTransactions: () => Promise.resolve([]) }));
vi.mock("@/lib/use-user-currency", () => ({ useUserCurrency: () => ({ currency: "USD", loading: false }) }));
vi.mock("@/lib/use-unified-dashboard", () => ({
  useUnifiedDashboard: () => ({
    loading: false, error: "", reload: vi.fn(),
    // A 1,000 savings transfer: the server's figure counts it, spending does not.
    data: { currency: "USD", asOfDate: "2026-12-20", lastEntryDate: null, income: 500000, expense: 200000, netCashFlow: 200000, cashBalance: 0, netWorth: 0, freeCashFlow: 0, accountBalances: [], assets: [] },
  }),
}));

import FinancePage from "./page";

beforeEach(() => { mocks.apiCall.mockReset().mockResolvedValue([]); });

it("does not count money moved to savings as spent", async () => {
  render(<FinancePage />);
  expect(await screen.findByText("Left after spending")).toBeInTheDocument();
  expect(screen.getAllByText(/3,000\.00/).length).toBeGreaterThan(0);
  expect(screen.queryByText("Net cash flow")).not.toBeInTheDocument();
});

it("asks for insights in the currency it labels them with", async () => {
  mocks.apiCall.mockImplementation((path: string) =>
    Promise.resolve(path === "/v1/dashboard/insights?currency=USD" ? { currency: "USD", freeCashFlow: 777700, alerts: ["Look at this"] } : []));
  render(<FinancePage />);
  expect(await screen.findByText(/7,777\.00/)).toBeInTheDocument();
  expect(screen.getByText("Look at this")).toBeInTheDocument();
});

it("ignores insights about another currency rather than relabelling them", async () => {
  mocks.apiCall.mockImplementation((path: string) =>
    Promise.resolve(path.startsWith("/v1/dashboard/insights") ? { currency: "ZMW", freeCashFlow: 777700, alerts: ["Look at this"] } : []));
  render(<FinancePage />);
  await screen.findByText("Free cash flow");
  expect(screen.queryByText(/7,777\.00/)).not.toBeInTheDocument();
  expect(screen.queryByText("Look at this")).not.toBeInTheDocument();
});
