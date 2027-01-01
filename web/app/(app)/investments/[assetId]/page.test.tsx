import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { notifyEntriesChanged } from "@/lib/entries-bus";
import AssetDetailPage from "./page";

const mocks = vi.hoisted(() => ({
  apiCall: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  reload: vi.fn(),
  assetClass: "stock",
  loading: false,
  dividends: [] as Array<Record<string, unknown>>,
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ assetId: "asset-1" }),
  useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { accessToken: "token" }, status: "authenticated" }),
}));

vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));

vi.mock("@/lib/use-unified-dashboard", () => ({
  useUnifiedDashboard: () => ({
    loading: mocks.loading,
    reload: mocks.reload,
    data: {
      currency: "ZMW",
      assets: [{
        assetId: "asset-1",
        name: "Zanaco",
        symbol: "ZNCO",
        assetClass: mocks.assetClass,
        currency: "ZMW",
        investedAmountMinor: 10_000,
        currentValueMinor: 11_000,
        hasPosition: true,
      }],
    },
  }),
}));

describe("AssetDetailPage", () => {
  beforeEach(() => {
    mocks.apiCall.mockReset();
    mocks.push.mockReset();
    mocks.refresh.mockReset();
    mocks.assetClass = "stock";
    mocks.loading = false;
    mocks.dividends = [];
    mocks.apiCall.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === "/v1/accounts") return Promise.resolve([]);
      if (path === "/v1/assets/asset-1/holding") {
        return Promise.resolve({
          quantity: 10,
          totalCost: 10_000,
          avgCostBasis: 1_000,
          unrealizedPnl: 1_000,
          currentValueMinor: 11_000,
          lots: [{
            id: "lot-1",
            quantity: 5,
            remainingQuantity: 5,
            unitPrice: 200,
            fees: 12,
            totalCost: 1012,
            acquisitionDate: "2026-08-01",
          }],
        });
      }
      if (path.startsWith("/v1/transactions")) return Promise.resolve(mocks.dividends);
      if (path === "/v1/market-data/luse") {
        return Promise.resolve({ stocks: [], updatedAt: "", sourceName: "Mansa Markets", sourceUrl: "https://www.mansamarkets.com/zambia/" });
      }
      if (path === "/v1/assets/asset-1" && options?.method === "DELETE") return Promise.resolve(undefined);
      if (path === "/v1/assets/asset-1" && options?.method === "PATCH") return Promise.resolve(undefined);
      if (path === "/v1/assets/asset-1/dividends" && options?.method === "POST") return Promise.resolve({});
      if (path === "/v1/bonds/asset-1/projection") return Promise.resolve({
        bond: {
          cashAccountId: "",
          principalMinor: 100_000,
          purchaseFeeMinor: 0,
          issueDate: "2024-01-01",
          maturityDate: "2028-01-01",
        },
        totalProjectedPayoutMinor: 126_000,
        totalGrossCouponMinor: 6_500,
        totalCouponTaxMinor: 500,
        totalCouponMinor: 6_000,
        totalCashBalanceMinor: 0,
        totalReinvestedMinor: 0,
        cashflows: [{
          id: "coupon-1",
          eventType: "coupon",
          disposition: "cash_balance",
          scheduledDate: "2025-08-01",
          grossAmountMinor: 6_500,
          taxAmountMinor: 500,
          netAmountMinor: 6_000,
          status: "projected",
        }, ...["2020-01-01", "2999-01-01"].map((scheduledDate) => ({
          id: `principal-${scheduledDate}`,
          eventType: "principal_redemption",
          disposition: "cash_balance",
          scheduledDate,
          grossAmountMinor: 100_000,
          taxAmountMinor: 0,
          netAmountMinor: 100_000,
          status: "projected",
        }))],
      });
      if (path === "/v1/bonds/asset-1/cashflows/coupon-1/confirm" && options?.method === "POST") return Promise.resolve({});
      return Promise.reject(new Error(`unexpected path ${path}`));
    });
  });

  it("places a stock under the stocks category in the breadcrumb trail", () => {
    render(<AssetDetailPage />);

    const trail = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(trail).getByRole("link", { name: "Stocks" })).toHaveAttribute("href", "/investments/stocks");
    expect(within(trail).getAllByRole("listitem").map((item) => item.textContent?.replace(/^\//, "").trim())).toEqual([
      "Money",
      "Portfolio",
      "Stocks",
      "Zanaco",
    ]);
  });

  it("places a bond under the bonds category in the breadcrumb trail", () => {
    mocks.assetClass = "bond";
    render(<AssetDetailPage />);

    const trail = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(trail).getByRole("link", { name: "Government bonds" })).toHaveAttribute("href", "/investments/bonds");
  });

  it("shows bond-specific summary cards instead of stock statistics", async () => {
    mocks.assetClass = "bond";
    render(<AssetDetailPage />);

    const summary = await screen.findByRole("region", { name: "Bond summary" });
    for (const label of ["Next payment", "Coupons received", "Invested", "Matures"]) expect(within(summary).getByText(label)).toBeInTheDocument();
    expect(summary).toHaveTextContent(new Date("2028-01-01T00:00:00").toLocaleDateString(undefined, {
      day: "numeric",
      month: "short",
      year: "numeric",
    }));
    expect(screen.queryByText("Shares owned")).not.toBeInTheDocument();
    expect(screen.queryByText("Average cost per share")).not.toBeInTheDocument();
    expect(screen.queryByText("Gain or loss")).not.toBeInTheDocument();
  });

  it("deletes a mistaken investment after confirmation", async () => {
    render(<AssetDetailPage />);

    fireEvent.click(screen.getByRole("button", { name: "Delete investment" }));
    const dialog = screen.getByRole("dialog", { name: "Delete Zanaco?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete investment" }));

    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith("/v1/assets/asset-1", { method: "DELETE" }),
    );
    expect(mocks.push).toHaveBeenCalledWith("/investments");
  });

  it("edits an investment without changing its accounting currency", async () => {
    render(<AssetDetailPage />);

    fireEvent.click(screen.getByRole("button", { name: "Edit investment" }));
    fireEvent.change(screen.getByLabelText("Investment name"), { target: { value: "Zanaco Plc" } });
    fireEvent.change(screen.getByLabelText("Ticker symbol (optional)"), { target: { value: "ZNCO" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith("/v1/assets/asset-1", {
        method: "PATCH",
        body: {
          name: "Zanaco Plc",
          symbol: "ZNCO",
          assetClass: "stock",
          currency: "ZMW",
        },
      }),
    );
    expect(mocks.reload).toHaveBeenCalled();
  });

  it("counts dividends into the return, cost recovered and break-even price", async () => {
    mocks.dividends = [{
      id: "dividend-1",
      transactionDate: "2026-03-01",
      entryKind: "investment_income",
      originEventType: "equity_dividend",
      amount: 2_500,
      currency: "ZMW",
      assetId: "asset-1",
    }];
    render(<AssetDetailPage />);

    // Invested 100.00, worth 110.00, dividends 25.00 -> price +10.00, total +35.00 (35%).
    expect(await screen.findByText("+35.0% · Price +ZMW 10.00 · Dividends +ZMW 25.00")).toBeInTheDocument();
    expect(screen.getByText("Total return").nextElementSibling).toHaveTextContent("+ZMW 35.00");
    // (100.00 - 25.00) across 10 shares.
    expect(screen.getByText("1 payment · 25.0% of cost repaid · break-even ZMW 7.50 a share")).toBeInTheDocument();
  });

  it("shows each stock purchase lot with its one-off brokerage fee", async () => {
    render(<AssetDetailPage />);

    expect(await screen.findByRole("heading", { name: "Purchase lots" })).toBeInTheDocument();
    const table = screen.getByRole("table");
    // Whole shares read as "5", not "5.0000".
    expect(within(table).getAllByText("5")).toHaveLength(2);
    expect(within(table).getByText("ZMW 2.00")).toBeInTheDocument();
    expect(within(table).getByText("ZMW 0.12")).toBeInTheDocument();
    expect(within(table).getByText("ZMW 10.12")).toBeInTheDocument();
    expect(within(table).getByText("ZMW 2.02")).toBeInTheDocument();
    expect(await screen.findByText("10 shares · average cost ZMW 10.00")).toBeInTheDocument();
  });

  it("shows what a share is carried at, from the last valuation", async () => {
    render(<AssetDetailPage />);

    // 110.00 across 10 shares.
    expect(await screen.findByText("ZMW 11.00 per share on your books")).toBeInTheDocument();
  });

  it("prices the holding from the LuSE close and saves that as the valuation", async () => {
    mocks.apiCall.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === "/v1/accounts") return Promise.resolve([]);
      if (path === "/v1/assets/asset-1/holding") {
        return Promise.resolve({ quantity: 10, totalCost: 10_000, avgCostBasis: 1_000, unrealizedPnl: 0, currentValueMinor: 11_000, lots: [] });
      }
      if (path.startsWith("/v1/transactions")) return Promise.resolve([]);
      if (path === "/v1/market-data/luse") return Promise.resolve({ stocks: [], updatedAt: "", sourceName: "", sourceUrl: "" });
      if (path === "/v1/market-data/luse/ZNCO") {
        return Promise.resolve({
          ticker: "ZNCO", name: "Zanaco", priceMinor: 1_250, changeMinor: 25, changePercent: 2.04, currency: "ZMW",
          quotedAt: "2026-09-04T15:00:00Z", marketDate: "2026-09-04", sourceName: "Mansa Markets",
          sourceUrl: "https://mansaapi.com", refreshInterval: "daily",
        });
      }
      if (path === "/v1/assets/asset-1/valuations" && options?.method === "POST") return Promise.resolve({});
      return Promise.reject(new Error(`unexpected path ${path}`));
    });
    render(<AssetDetailPage />);

    const button = await screen.findByRole("button", { name: "Get market price" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);

    await screen.findByText(/Valued at the .* LuSE close/);
    expect(mocks.apiCall).toHaveBeenCalledWith("/v1/assets/asset-1/valuations", {
      method: "POST",
      body: { valuationDate: "2026-09-04", currentValueMinor: 12_500, currency: "ZMW", source: "mansa_market" },
    });
    expect(screen.getByText(/ZMW 12\.50 per share · LuSE close .*, \+2\.0% on the day/)).toBeInTheDocument();
    expect(mocks.reload).toHaveBeenCalled();
  });

  it("dates a value typed over the market price today, and counts shares added meanwhile", async () => {
    let quantity = 10;
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/assets/asset-1/holding") {
        return Promise.resolve({ quantity, totalCost: 10_000, avgCostBasis: 1_000, unrealizedPnl: 0, currentValueMinor: 11_000, lots: [] });
      }
      if (path === "/v1/market-data/luse") return Promise.resolve({ stocks: [], updatedAt: "", sourceName: "", sourceUrl: "" });
      if (path === "/v1/market-data/luse/ZNCO") {
        return Promise.resolve({
          ticker: "ZNCO", name: "Zanaco", priceMinor: 1_250, changeMinor: 25, changePercent: 2.04, currency: "ZMW",
          quotedAt: "2026-09-04T15:00:00Z", marketDate: "2026-09-04", sourceName: "Mansa Markets",
          sourceUrl: "https://mansaapi.com", refreshInterval: "daily",
        });
      }
      return Promise.resolve([]);
    });
    const saved = () => mocks.apiCall.mock.calls.filter(([path]) => path === "/v1/assets/asset-1/valuations").map(([, options]) => options.body);
    render(<AssetDetailPage />);
    const button = await screen.findByRole("button", { name: "Get market price" });
    await waitFor(() => expect(button).toBeEnabled());

    quantity = 20;
    act(() => notifyEntriesChanged());
    await waitFor(() => expect(mocks.apiCall.mock.calls.filter(([path]) => path === "/v1/assets/asset-1/holding")).toHaveLength(2));
    await act(async () => undefined);
    fireEvent.click(button);
    await screen.findByText(/Valued at the .* LuSE close/);
    expect(saved()[0]).toMatchObject({ valuationDate: "2026-09-04", currentValueMinor: 25_000 });

    fireEvent.click(screen.getByRole("button", { name: "Update current value" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Get market price" }));
    await waitFor(() => expect(screen.getByLabelText("Value on")).toHaveValue("2026-09-04"));
    fireEvent.change(screen.getByLabelText("Current value (ZMW)"), { target: { value: "260" } });
    expect(screen.getByLabelText("Value on")).not.toHaveValue("2026-09-04");
    fireEvent.click(within(dialog).getByRole("button", { name: "Update value" }));
    await waitFor(() => expect(saved()).toHaveLength(2));
    expect(saved()[1]).toMatchObject({ currentValueMinor: 26_000, source: "manual" });
    expect(saved()[1].valuationDate > "2026-09-04").toBe(true);
  });

  it("dates the next value today only once the last one is saved and shown", async () => {
    let online = true;
    mocks.apiCall.mockImplementation((path: string) => path === "/v1/assets/asset-1/holding" && !online
      ? Promise.reject(new Error("No connection"))
      : Promise.resolve(path === "/v1/assets/asset-1/holding"
      ? { quantity: 10, totalCost: 10_000, avgCostBasis: 1_000, unrealizedPnl: 0, currentValueMinor: 11_000, lots: [] }
      : path === "/v1/market-data/luse" ? { stocks: [], updatedAt: "", sourceName: "", sourceUrl: "" } : []));
    render(<AssetDetailPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Update current value" }));
    fireEvent.change(screen.getByLabelText("Current value (ZMW)"), { target: { value: "150" } });
    fireEvent.change(screen.getByLabelText("Value on"), { target: { value: "2026-03-01" } });
    online = false;
    fireEvent.click(screen.getByRole("button", { name: "Update value" }));
    await screen.findAllByText("No connection");
    expect(screen.getByLabelText("Value on")).toHaveValue("2026-03-01");
    online = true;
    fireEvent.click(screen.getByRole("button", { name: "Update value" }));
    await screen.findByText("Valuation updated.");

    fireEvent.click(screen.getByRole("button", { name: "Update current value" }));
    expect(screen.getByLabelText("Value on")).not.toHaveValue("2026-03-01");
    expect(screen.getByLabelText("Current value (ZMW)")).toHaveValue(null);
  });

  it("keeps a half-filled form when entries sync in the background", async () => {
    mocks.assetClass = "bond";
    const { rerender } = render(<AssetDetailPage />);
    fireEvent.click(await screen.findByRole("button", { name: /^Confirm principal due/ }));
    const received = () => within(screen.getByRole("dialog", { name: "Confirm principal received" })).getByLabelText("Date received");
    fireEvent.change(received(), { target: { value: "2020-02-02" } });

    mocks.loading = true;
    rerender(<AssetDetailPage />);
    mocks.loading = false;
    rerender(<AssetDetailPage />);

    expect(received()).toHaveValue("2020-02-02");
  });

  it("links from a stock to the add form with that stock preselected", async () => {
    render(<AssetDetailPage />);

    expect(screen.getByRole("link", { name: /Add to this stock/ })).toHaveAttribute(
      "href",
      "/investments/add?type=stock&mode=existing&stock=asset-1",
    );
  });

  it("links from a bond to the add form with that bond preselected", async () => {
    mocks.assetClass = "bond";
    render(<AssetDetailPage />);

    expect(screen.getByRole("link", { name: /Add to this bond/ })).toHaveAttribute(
      "href",
      "/investments/add?type=bond&mode=existing&bond=asset-1",
    );
  });

  it("offers no reinvestment choice for a dividend that is happening now", async () => {
    render(<AssetDetailPage />);

    fireEvent.click(await screen.findByRole("button", { name: /^Record a dividend/ }));
    const dialog = screen.getByRole("dialog", { name: "Record a dividend" });
    expect(within(dialog).queryByLabelText("What happened to the payment?")).not.toBeInTheDocument();
    expect(within(dialog).getByText(/paid into your account/i)).toBeInTheDocument();

    // The choice only appears for a payment that already happened, where both
    // legs are in the past.
    fireEvent.change(within(dialog).getByLabelText("Date received"), { target: { value: "2025-08-01" } });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Record as a historical dividend/ }));
    expect(within(dialog).getByLabelText("What happened to the payment?")).toBeInTheDocument();
  });

  it("offers no reinvestment choice for a coupon that is happening now", async () => {
    mocks.assetClass = "bond";
    render(<AssetDetailPage />);

    fireEvent.click(await screen.findByRole("button", { name: /^Confirm coupon due/ }));
    const dialog = screen.getByRole("dialog", { name: "Confirm coupon payment" });
    expect(within(dialog).queryByLabelText("Use net coupon for")).not.toBeInTheDocument();
    expect(within(dialog).getByText(/paid into the settlement account/i)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Record as a historical coupon/ }));
    expect(within(dialog).getByLabelText("Use net coupon for")).toBeInTheDocument();
  });

  it("records a past dividend as historical without a cash account", async () => {
    render(<AssetDetailPage />);

    fireEvent.click(await screen.findByRole("button", { name: /^Record a dividend/ }));
    const dialog = screen.getByRole("dialog", { name: "Record a dividend" });
    fireEvent.change(within(dialog).getByLabelText("Dividend amount (ZMW)"), { target: { value: "125.50" } });
    fireEvent.change(within(dialog).getByLabelText("Date received"), { target: { value: "2025-08-01" } });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Record as a historical dividend/ }));
    expect(within(dialog).getByText("No account will be changed")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save dividend" }));

    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith(
      "/v1/assets/asset-1/dividends",
      {
        method: "POST",
        body: {
          cashAccountId: undefined,
          amountMinor: 12_550,
          reinvestmentPriceMinor: undefined,
          dividendDisposition: "cash",
          currency: "ZMW",
          executionDate: "2025-08-01",
          note: undefined,
          historicalBackfill: true,
        },
      },
    ));
  });

  it("asks for the principal to be confirmed only once the bond has matured", async () => {
    mocks.assetClass = "bond";
    render(<AssetDetailPage />);

    // The schedule holds one matured principal and one far in the future.
    fireEvent.click(await screen.findByRole("button", { name: /^Confirm principal due/ }));
    const dialog = screen.getByRole("dialog", { name: "Confirm principal received" });
    expect(within(dialog).getByLabelText("Date received")).toHaveAttribute("min", "2020-01-01");
  });

  it("records a past coupon as historical without a settlement account", async () => {
    mocks.assetClass = "bond";
    render(<AssetDetailPage />);

    fireEvent.click(await screen.findByRole("button", { name: /^Confirm coupon due/ }));
    const dialog = screen.getByRole("dialog", { name: "Confirm coupon payment" });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Record as a historical coupon/ }));
    expect(within(dialog).getByText("No account will be changed")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm coupon" }));

    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith(
      "/v1/bonds/asset-1/cashflows/coupon-1/confirm",
      {
        method: "POST",
        body: {
          cashAccountId: undefined,
          grossAmountMinor: 6_500,
          taxAmountMinor: 500,
          paymentDate: "2025-08-01",
          destination: "cash",
          destinationAssetId: undefined,
          unitPriceMinor: undefined,
          purchaseFeeMinor: undefined,
          historicalBackfill: true,
        },
      },
    ));
  });

  it("turns the withholding tax rate into the amount deducted from the coupon", async () => {
    mocks.assetClass = "bond";
    render(<AssetDetailPage />);

    fireEvent.click(await screen.findByRole("button", { name: /^Confirm coupon due/ }));
    const dialog = screen.getByRole("dialog", { name: "Confirm coupon payment" });
    fireEvent.change(within(dialog).getByLabelText("Withholding tax (%)"), { target: { value: "15" } });
    expect(within(dialog).getByText("ZMW 9.75 deducted from this coupon.")).toBeInTheDocument();
    expect(within(dialog).getByText("ZMW 55.25")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /Record as a historical coupon/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm coupon" }));

    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith(
      "/v1/bonds/asset-1/cashflows/coupon-1/confirm",
      expect.objectContaining({
        body: expect.objectContaining({ grossAmountMinor: 6_500, taxAmountMinor: 975 }),
      }),
    ));
  });

  it("separates what is due from what is coming, and shows only the next few", async () => {
    mocks.assetClass = "bond";
    const answer = mocks.apiCall.getMockImplementation() as (path: string) => Promise<unknown>;
    const coupon = (id: string, scheduledDate: string, status = "projected") => ({ id, eventType: "coupon", disposition: "reinvest", scheduledDate, grossAmountMinor: 6_500, taxAmountMinor: 0, netAmountMinor: 6_500, status });
    mocks.apiCall.mockImplementation((path: string) => path === "/v1/bonds/asset-1/projection"
      ? Promise.resolve({
          bond: { cashAccountId: "", principalMinor: 100_000, purchaseFeeMinor: 0, issueDate: "2024-01-01", maturityDate: "2995-01-01" },
          couponNetReceivedMinor: 6_500,
          couponsReceivedCount: 1,
          purchases: [{ date: "2026-02-10", amountMinor: 40_000 }, { date: "2026-01-10", amountMinor: 60_000 }],
          cashflows: [coupon("a", "2024-07-01", "posted"), coupon("b", "2025-01-01"), ...["2990", "2991", "2992", "2993"].map((year) => coupon(year, `${year}-01-01`))],
        })
      : answer(path));
    render(<AssetDetailPage />);

    const coming = await screen.findByRole("region", { name: "Coming up" });
    expect(within(coming).getAllByRole("listitem")).toHaveLength(3);
    // A payment that is not due has nothing to confirm.
    expect(within(coming).queryByRole("button", { name: /Confirm/ })).not.toBeInTheDocument();
    fireEvent.click(within(coming).getByRole("button", { name: "Show all 4" }));
    expect(within(coming).getAllByRole("listitem")).toHaveLength(4);
    expect(within(screen.getByRole("region", { name: "To confirm" })).getAllByRole("listitem")).toHaveLength(1);
    expect(within(screen.getByRole("region", { name: "Received" })).getAllByRole("listitem")).toHaveLength(1);
    expect(within(screen.getByRole("region", { name: "What you bought" })).getAllByRole("listitem")).toHaveLength(2);
    // Whether a coupon is reinvested is not for the schedule to say.
    for (const list of ["To confirm", "Coming up", "Received"]) expect(screen.getByRole("region", { name: list })).not.toHaveTextContent(/reinvest/i);
  });

  it("opens the payment the Bonds page linked to, once", async () => {
    mocks.assetClass = "bond";
    window.history.pushState({}, "", "/investments/asset-1?confirm=coupon-1");
    render(<AssetDetailPage />);

    const dialog = await screen.findByRole("dialog", { name: "Confirm coupon payment" });
    expect(within(dialog).getByLabelText("Gross coupon (ZMW)")).toHaveValue(65);
    expect(window.location.search).toBe("");
  });
});
