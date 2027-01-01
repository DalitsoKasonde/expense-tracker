import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AddInvestmentPage from "./page";

const mocks = vi.hoisted(() => ({
  apiCall: vi.fn(),
  beforeSession: null as unknown,
  push: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }),
}));

vi.mock("@/lib/client-api", () => ({
  useApiCall: () => mocks.beforeSession ?? mocks.apiCall,
}));

vi.mock("@/lib/use-user-currency", () => ({
  useUserCurrency: () => ({ currency: "ZMW", loading: false }),
}));

describe("AddInvestmentPage", () => {
  beforeEach(() => {
    mocks.apiCall.mockReset();
    mocks.push.mockReset();
    mocks.refresh.mockReset();
    mocks.apiCall.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === "/v1/accounts") {
        return Promise.resolve([
          { id: "cash-zmw", name: "Main bank", accountClass: "asset", currency: "ZMW" },
        ]);
      }
      if (path === "/v1/investment-types") return Promise.resolve([]);
      if (path === "/v1/assets") {
        return Promise.resolve([
          { id: "stock-1", name: "Zanaco", symbol: "ZANACO", assetClass: "stock", currency: "ZMW" },
        ]);
      }
      if (path === "/v1/bonds") {
        return Promise.resolve([
          {
            assetId: "bond-1",
            name: "GRZ 3-year bond",
            symbol: "GRZ-3Y",
            currency: "ZMW",
            issueDate: "2026-01-01",
            maturityDate: "2029-01-01",
            couponRateBps: 1500,
          },
        ]);
      }
      if (path === "/v1/market-data/luse") {
        return Promise.resolve({
          stocks: [{ ticker: "ATEL", name: "Airtel Networks Zambia", currency: "ZMW", priceMinor: 19_499 }],
          updatedAt: "2026-07-31T10:55:05Z",
          sourceName: "Mansa Markets",
          sourceUrl: "https://www.mansamarkets.com/zambia/",
        });
      }
      if (path === "/v1/bonds/bond-1/purchases" && options?.method === "POST") return Promise.resolve({});
      if (path === "/v1/savings-groups" && options?.method === "POST") return Promise.resolve({});
      if (path === "/v1/savings-pockets" && options?.method === "POST") return Promise.resolve({});
      if (path === "/v1/transactions" && options?.method === "POST") return Promise.resolve({});
      return Promise.reject(new Error(`unexpected path ${path}`));
    });
  });

  it("adds another purchase lot to an existing stock", async () => {
    render(<AddInvestmentPage />);

    expect(await screen.findByRole("button", { name: "Existing stock" })).toHaveClass("active");
    expect(screen.getByRole("combobox", { name: "Stock" })).toHaveValue("stock-1");
    expect(screen.queryByLabelText("Company or fund name")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Shares purchased"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("Price per share (ZMW)"), { target: { value: "5" } });
    fireEvent.click(screen.getByRole("button", { name: "Add purchase to stock" }));

    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith("/v1/transactions", {
        method: "POST",
        body: expect.objectContaining({
          assetId: "stock-1",
          accountId: "cash-zmw",
          quantity: 10,
          unitPrice: 500,
        }),
      }),
    );
    expect(mocks.apiCall).not.toHaveBeenCalledWith("/v1/assets", expect.objectContaining({ method: "POST" }));
    expect(mocks.push).toHaveBeenCalledWith("/investments");
  });

  it("fills new-stock details from the LuSE directory", async () => {
    render(<AddInvestmentPage />);

    fireEvent.click(await screen.findByRole("button", { name: "New stock" }));
    fireEvent.change(await screen.findByRole("combobox", { name: "LuSE-listed stock (optional)" }), {
      target: { value: "ATEL" },
    });

    expect(screen.getByLabelText("Company or fund name")).toHaveValue("Airtel Networks Zambia");
    expect(screen.getByLabelText("Ticker symbol (optional)")).toHaveValue("ATEL");
    expect(screen.getByRole("combobox", { name: "Currency" })).toHaveValue("ZMW");
  });

  it("adds principal to an existing government bond", async () => {
    render(<AddInvestmentPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Government bond" }));
    fireEvent.click(screen.getByRole("button", { name: "Existing bond" }));

    expect(screen.getByLabelText("Government bond")).toHaveValue("bond-1");
    expect(screen.getByLabelText("Currency")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Additional principal (ZMW)"), { target: { value: "1000" } });
    fireEvent.change(screen.getByLabelText("Purchase charge / fee (ZMW)"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Add purchase to bond" }));

    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith("/v1/bonds/bond-1/purchases", {
        method: "POST",
        body: expect.objectContaining({
          cashAccountId: "cash-zmw",
          principalMinor: 100000,
          purchaseFeeMinor: 1000,
          purchaseDate: expect.any(String),
        }),
      }),
    );
    expect(mocks.push).toHaveBeenCalledWith("/investments/bonds");
  });

  it("does not keep showing the refusal of a request made before the session was known", async () => {
    mocks.beforeSession = () => Promise.reject(new Error("unauthorized"));
    const { rerender } = render(<AddInvestmentPage />);
    expect(await screen.findByText("unauthorized")).toBeInTheDocument();

    mocks.beforeSession = null;
    rerender(<AddInvestmentPage />);
    await waitFor(() => expect(screen.queryByText("unauthorized")).not.toBeInTheDocument());
  });

  it("offers to add to a bond already held when its code is typed as a new one", async () => {
    render(<AddInvestmentPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Government bond" }));
    fireEvent.change(screen.getByLabelText("Bond code"), { target: { value: "grz-3y" } });

    expect(await screen.findByText(/You already have this bond/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Maturity date")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add government bond" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Add to this bond" }));
    expect(screen.getByLabelText("Government bond")).toHaveValue("bond-1");
    expect(screen.getByLabelText("Additional principal (ZMW)")).toBeInTheDocument();
  });

  it("preselects the stock when opened from a stock page's Add to this stock link", async () => {
    window.history.pushState({}, "", "/investments/add?type=stock&mode=existing&stock=stock-1");
    try {
      render(<AddInvestmentPage />);

      await waitFor(() => expect(screen.getByLabelText("Stock")).toHaveValue("stock-1"));
    } finally {
      window.history.pushState({}, "", "/");
    }
  });

  it("preselects the bond when opened from a bond page's Add to this bond link", async () => {
    window.history.pushState({}, "", "/investments/add?type=bond&mode=existing&bond=bond-1");
    try {
      render(<AddInvestmentPage />);

      expect(await screen.findByRole("button", { name: "Existing bond" })).toHaveClass("active");
      await waitFor(() => expect(screen.getByLabelText("Government bond")).toHaveValue("bond-1"));
    } finally {
      window.history.pushState({}, "", "/");
    }
  });

  it("creates an interest-bearing savings pocket without spending from another account", async () => {
    render(<AddInvestmentPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Savings pocket" }));
    fireEvent.change(screen.getByLabelText("Savings pocket name"), { target: { value: "Patumba Pocket" } });
    fireEvent.change(screen.getByLabelText("Current balance (ZMW)"), { target: { value: "250" } });
    fireEvent.change(screen.getByLabelText("Annual interest rate (%, optional)"), { target: { value: "12.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Add savings pocket" }));

    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith("/v1/savings-pockets", {
      method: "POST",
      body: {
        name: "Patumba Pocket",
        currency: "ZMW",
        openingBalanceMinor: 25_000,
        annualInterestRateBps: 1_250,
      },
    }));
    expect(screen.queryByLabelText("Paid from account")).not.toBeInTheDocument();
    expect(mocks.push).toHaveBeenCalledWith("/investments/savings-pockets");
  });
});

describe("AddInvestmentPage savings groups", () => {
  beforeEach(() => {
    mocks.apiCall.mockReset();
    mocks.push.mockReset();
    mocks.refresh.mockReset();
    mocks.apiCall.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === "/v1/savings-groups" && options?.method === "POST") return Promise.resolve({});
      if (path === "/v1/market-data/luse") return Promise.reject(new Error("offline"));
      return Promise.resolve([]);
    });
  });

  async function openSavingsGroupTab() {
    render(<AddInvestmentPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Savings group" }));
  }

  it("creates a savings group from the same form as stocks and bonds", async () => {
    await openSavingsGroupTab();

    fireEvent.change(screen.getByLabelText("Savings group name"), {
      target: { value: "Month-end chilimba" },
    });
    fireEvent.change(screen.getByLabelText("Cycle start"), { target: { value: "2026-01-01" } });
    fireEvent.change(screen.getByLabelText("Cycle length (months)"), { target: { value: "6" } });
    fireEvent.change(screen.getByLabelText(/Contributed so far/), { target: { value: "1500" } });

    fireEvent.click(screen.getByRole("button", { name: "Add savings group" }));

    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith("/v1/savings-groups", {
        method: "POST",
        body: {
          name: "Month-end chilimba",
          currency: "ZMW",
          isShareoutGroup: true,
          cycleStart: "2026-01-01",
          cycleLengthMonths: 6,
          targetMinor: undefined,
          openingContributionMinor: 150_000,
        },
      }),
    );
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/investments"));
  });

  it("asks for no funding account, because the group opens its own", async () => {
    await openSavingsGroupTab();

    // Stocks and bonds pay out of an existing account; a group is funded by
    // transfers after it exists, so the picker would be a dead end here.
    expect(screen.queryByLabelText("Paid from account")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Coupon and maturity account")).not.toBeInTheDocument();
    expect(screen.getByText("Its own savings account")).toBeInTheDocument();
  });

  it("top-aligns paired fields when their helper text has different heights", async () => {
    await openSavingsGroupTab();

    expect(screen.getByLabelText("Cycle start").closest(".splitFields")).toHaveClass("items-start");
    expect(screen.getByLabelText(/Target/).closest(".splitFields")).toHaveClass("items-start");
  });

  it("sends a target only when one is entered", async () => {
    await openSavingsGroupTab();

    fireEvent.change(screen.getByLabelText("Savings group name"), {
      target: { value: "School fees pool" },
    });
    fireEvent.change(screen.getByLabelText(/Target/), { target: { value: "5000" } });
    fireEvent.click(screen.getByRole("button", { name: "Add savings group" }));

    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith(
        "/v1/savings-groups",
        expect.objectContaining({
          body: expect.objectContaining({ targetMinor: 500_000 }),
        }),
      ),
    );
  });
});
