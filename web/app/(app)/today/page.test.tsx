import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

const session = { data: { accessToken: "t", user: { id: "me" } } };
const apiCall = () => Promise.resolve([]);
vi.mock("next-auth/react", () => ({ useSession: () => session }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => apiCall }));
vi.mock("@/lib/offline-db", () => ({ belongsTo: () => true, getPendingTransactions: () => Promise.resolve([]) }));
vi.mock("@/lib/use-unified-dashboard", () => ({
  useUnifiedDashboard: () => ({
    loading: false, error: "", reload: vi.fn(),
    // A 1,000 savings transfer: the server's figure counts it, spending does not.
    data: { currency: "USD", asOfDate: "2026-12-20", lastEntryDate: null, income: 500000, expense: 200000, netCashFlow: 200000, cashBalance: 0, netWorth: 0, freeCashFlow: 0, accountBalances: [], assets: [] },
  }),
}));

import TodayPage from "./page";

it("does not count money moved to savings as spent", async () => {
  render(<TodayPage />);
  expect(await screen.findByText("Left after spending")).toBeInTheDocument();
  expect(screen.getAllByText(/3,000\.00/).length).toBeGreaterThan(0);
  expect(screen.queryByText("Net cash flow")).not.toBeInTheDocument();
});
