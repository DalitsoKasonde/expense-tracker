import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AddEntryDialog } from "./add-entry-dialog";

const mocks = vi.hoisted(() => ({
  apiCall: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { accessToken: "test-token" } }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("@/lib/client-api", () => ({
  useApiCall: () => mocks.apiCall,
}));
vi.mock("@/lib/use-user-currency", () => ({
  useUserCurrency: () => ({ currency: "ZMW", loading: false }),
}));
vi.mock("@/lib/offline-db", () => ({
  queuePendingTransaction: vi.fn(),
  getCachedData: vi.fn(),
  setCachedData: vi.fn(),
}));

describe("AddEntryDialog", () => {
  beforeEach(() => {
    mocks.apiCall.mockReset();
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/accounts") return Promise.resolve([{ id: "account-1", name: "Mobile Money", accountClass: "asset", currency: "ZMW" }]);
      return Promise.resolve([]);
    });
  });

  it("asks what happened before showing transaction details", async () => {
    render(<AddEntryDialog open onClose={vi.fn()} />);
    expect(screen.getByRole("dialog")).toHaveClass(
      "max-h-[calc(100dvh-1rem)]",
      "max-w-[calc(100vw-1rem)]",
      "overflow-hidden",
    );
    expect(await screen.findByRole("heading", { name: "What happened?" })).toBeInTheDocument();
    expect(screen.getByTestId("add-entry-scroll-region")).toHaveClass("overflow-y-auto");
    expect(screen.queryByLabelText("Amount")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "I spent money" }));
    expect(screen.getByLabelText("Amount")).toBeInTheDocument();
    expect(screen.getByLabelText("Paid from")).toBeInTheDocument();
    expect(screen.queryByText("Destination")).not.toBeInTheDocument();
  });

  it("adds an optional categorized transaction fee to spending", async () => {
    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I spent money" }));

    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "100" } });
    fireEvent.change(screen.getByLabelText(/Transaction fee/), {
      target: { value: "2.50" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save entry" }));

    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith("/v1/transactions", {
        method: "POST",
        body: expect.objectContaining({
          entryKind: "expense_living",
          amount: 10000,
          transactionFee: 250,
        }),
      }),
    );
  });

  it("keeps a transfer's amount separate from its transaction fee", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/accounts") return Promise.resolve([
        { id: "source", name: "Mobile Money", accountClass: "asset", currency: "ZMW" },
        { id: "destination", name: "Bank", accountClass: "asset", currency: "ZMW" },
      ]);
      return Promise.resolve([]);
    });

    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I transferred money" }));
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "100" } });
    fireEvent.change(screen.getByLabelText(/Transaction fee/), {
      target: { value: "2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save entry" }));

    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith("/v1/transactions", {
        method: "POST",
        body: expect.objectContaining({
          entryKind: "saving_transfer",
          amount: 10000,
          transactionFee: 200,
          accountId: "source",
          destinationAccountId: "destination",
        }),
      }),
    );
  });

  it("opens on the savings it was asked to fill, from an account in the same currency", async () => {
    mocks.apiCall.mockImplementation((path: string) =>
      Promise.resolve(path === "/v1/accounts" ? [
        { id: "cash", name: "Cash", accountType: "cash", accountClass: "asset", currency: "ZMW" },
        { id: "dollars", name: "Dollars", accountType: "bank", accountClass: "asset", currency: "USD" },
        { id: "hotel", name: "Hotel", accountType: "savings", accountClass: "asset", currency: "USD", isSavingsGroupAccount: true },
      ] : []));

    render(<AddEntryDialog open onClose={vi.fn()} initialEntryKind="saving_transfer" initialDestinationAccountId="hotel" />);
    fireEvent.change(await screen.findByLabelText("Amount"), { target: { value: "20" } });
    expect(screen.getByLabelText("To account")).toHaveValue("hotel");
    fireEvent.click(screen.getByRole("button", { name: "Save entry" }));
    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith("/v1/transactions", expect.anything()));
    const [, request] = mocks.apiCall.mock.calls.find(([path]) => path === "/v1/transactions")!;
    expect(request.body).toMatchObject({ amount: 2000, currency: "USD", accountId: "dollars", destinationAccountId: "hotel" });
  });

  it("asks where the money goes when the savings it was asked to fill are not here", async () => {
    mocks.apiCall.mockImplementation((path: string) =>
      Promise.resolve(path === "/v1/accounts" ? [
        { id: "cash", name: "Cash", accountType: "cash", accountClass: "asset", currency: "ZMW" },
        { id: "mtn", name: "MTN", accountType: "mobile_money", accountClass: "asset", currency: "ZMW" },
        { id: "other", name: "Other savings", accountType: "savings", accountClass: "asset", currency: "ZMW", isSavingsGroupAccount: true },
      ] : []));

    render(<AddEntryDialog open onClose={vi.fn()} initialEntryKind="saving_transfer" initialDestinationAccountId="hotel" />);
    const amount = await screen.findByLabelText("Amount");
    expect(screen.getByLabelText("To account")).toHaveValue("");
    expect(screen.getByText(/The account this was going to is not available here/)).toBeInTheDocument();
    fireEvent.change(amount, { target: { value: "20" } });
    fireEvent.submit(amount.closest("form")!);
    expect(await screen.findByText("Please select a destination account")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Yesterday" }));
    fireEvent.click(await screen.findByLabelText(/Record as historical/));
    expect(screen.getByLabelText("Savings account")).toHaveValue("");
    expect(mocks.apiCall).not.toHaveBeenCalledWith("/v1/transactions", expect.anything());
  });

  it("leaves no fields behind once closed, for another dialog's labels to find", async () => {
    const { rerender } = render(<AddEntryDialog open onClose={vi.fn()} initialEntryKind="expense_living" />);
    await screen.findByLabelText("Amount");
    rerender(<AddEntryDialog open={false} onClose={vi.fn()} initialEntryKind="expense_living" />);
    expect(document.getElementById("amount")).toBeNull();
  });

  it("does not send the hidden transfer destination with an expense", async () => {
    mocks.apiCall.mockImplementation((path: string) =>
      Promise.resolve(path === "/v1/accounts" ? [
        { id: "airtel", name: "Airtel", accountClass: "asset", currency: "ZMW" },
        { id: "mtn", name: "MTN", accountClass: "asset", currency: "ZMW" },
      ] : []));

    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I spent money" }));
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "Save entry" }));

    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith("/v1/transactions", expect.anything()));
    const [, request] = mocks.apiCall.mock.calls.find(([path]) => path === "/v1/transactions")!;
    expect(request.body).toMatchObject({ entryKind: "expense_living", accountId: "airtel" });
    expect(request.body.destinationAccountId).toBeUndefined();
  });

  it("does not offer a savings-group ledger as a payment account", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/accounts") return Promise.resolve([
        { id: "group", name: "SL Savings", accountType: "savings", accountClass: "asset", currency: "ZMW", isSavingsGroupAccount: true },
        { id: "cash", name: "Cash", accountType: "cash", accountClass: "asset", currency: "ZMW" },
      ]);
      return Promise.resolve([]);
    });

    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I spent money" }));

    const source = screen.getByRole("combobox", { name: "Paid from" });
    expect(source).toHaveTextContent("Cash");
    expect(source).not.toHaveTextContent("SL Savings");
  });

  it("shows category hierarchy as readable paths", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/accounts") {
        return Promise.resolve([
          { id: "account-1", name: "Mobile Money", accountType: "mobile_money", accountClass: "asset", currency: "ZMW" },
        ]);
      }
      if (path === "/v1/categories") {
        return Promise.resolve([
          { id: "bundles", name: "Data Bundles", categoryGroup: "expense", parentId: null },
          { id: "weekly", name: "Weekly", categoryGroup: "expense", parentId: "bundles" },
          { id: "salary", name: "Salary", categoryGroup: "income", parentId: null },
        ]);
      }
      return Promise.resolve([]);
    });

    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I spent money" }));

    const picker = await screen.findByRole("combobox", { name: "Choose category" });
    expect(picker).toHaveTextContent("Data Bundles");
    expect(picker).toHaveTextContent("Data Bundles › Weekly");
    expect(picker).not.toHaveTextContent("Salary");
  });

  it("creates and selects an income category inline without asking for an income source", async () => {
    mocks.apiCall.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === "/v1/accounts") {
        return Promise.resolve([
          { id: "account-1", name: "Cash", accountType: "cash", accountClass: "asset", currency: "ZMW" },
        ]);
      }
      if (path === "/v1/categories" && options?.method === "POST") {
        return Promise.resolve({ id: "salary", name: "Salary", categoryGroup: "income", parentId: null });
      }
      if (path === "/v1/categories") return Promise.resolve([]);
      return Promise.resolve([]);
    });

    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I received money" }));

    expect(screen.queryByLabelText("Income source")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "+ Add category" }));
    fireEvent.change(screen.getByLabelText("New category"), { target: { value: "Salary" } });
    fireEvent.click(screen.getByRole("button", { name: "Create category" }));

    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith("/v1/categories", {
        method: "POST",
        body: { name: "Salary", categoryGroup: "income" },
      }),
    );
    expect(screen.getByLabelText("Choose category")).toHaveValue("salary");

    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "Save entry" }));
    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith("/v1/transactions", {
        method: "POST",
        body: expect.objectContaining({
          entryKind: "income_earned",
          categoryId: "salary",
        }),
      }),
    );
    const transactionCall = mocks.apiCall.mock.calls.find(([path]) => path === "/v1/transactions");
    expect(transactionCall?.[1]?.body).not.toHaveProperty("incomeSourceId");
  });

  it("creates stocks and government bonds without leaving quick add", async () => {
    render(<AddEntryDialog open onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "I bought an investment" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "I bought an investment" }));
    await screen.findByRole("heading", { name: "Investment" });

    expect(screen.getByRole("button", { name: "New stock" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "New government bond" }));
    expect(screen.getByLabelText("Bond code")).toBeRequired();
    expect(screen.queryByLabelText(/name|coupon rate|term|reinvest/i)).not.toBeInTheDocument();
    expect(screen.getByLabelText("Purchase charge / fee (ZMW)")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-01-01" } });
    expect(screen.getByLabelText("Maturity date")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("Maturity date"), { target: { value: "2029-01-01" } });
    expect(screen.getByText("3 years.")).toBeInTheDocument();
    expect(screen.queryByText("Create an asset first")).not.toBeInTheDocument();
  });

  it("saves a bond from its code, its coupon and its dates", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/accounts") return Promise.resolve([{ id: "account-1", name: "Bank", accountClass: "asset", currency: "ZMW" }]);
      return Promise.resolve([]);
    });
    render(<AddEntryDialog open onClose={vi.fn()} initialEntryKind="investment_buy" />);
    fireEvent.click(await screen.findByRole("button", { name: "New government bond" }));

    fireEvent.change(screen.getByLabelText("Bond code"), { target: { value: "zm1000007659" } });
    fireEvent.change(screen.getByLabelText("Principal"), { target: { value: "10000" } });
    fireEvent.change(screen.getByLabelText("Coupon each time, before tax (ZMW)"), { target: { value: "650" } });
    expect(screen.getByText("That is 13.00% a year.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-01-01" } });
    // Auction settlement moves real maturities off the round date.
    fireEvent.change(screen.getByLabelText("Maturity date"), { target: { value: "2029-01-19" } });
    fireEvent.click(screen.getByRole("button", { name: "Save entry" }));

    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith("/v1/bonds", {
        method: "POST",
        body: expect.objectContaining({
          name: "ZM1000007659",
          symbol: "ZM1000007659",
          couponAmountMinor: 65_000,
          maturityDate: "2029-01-19",
          // Nothing is counted as reinvested from the first day.
          reinvestmentCutoffDate: "2026-01-01",
        }),
      }),
    );
  });

  it("shows an explicit purchase date for stock purchases", async () => {
    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I bought an investment" }));

    expect(screen.getByLabelText("Purchase date")).toBeInTheDocument();
  });

  it("calculates stock purchase cost from shares, price, and broker fees", async () => {
    render(<AddEntryDialog open onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "I bought an investment" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "I bought an investment" }));
    await screen.findByRole("heading", { name: "Investment" });

    fireEvent.change(screen.getByLabelText("Shares purchased"), { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText(/Price per share/), { target: { value: "250" } });
    fireEvent.change(screen.getByLabelText(/Broker fees/), { target: { value: "10" } });

    expect(screen.queryByLabelText("Amount")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Calculated stock purchase total")).toHaveTextContent(/2,510\.00/);
  });

  it("mirrors the portfolio form's listed-stock picker and currency matching", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/accounts") {
        return Promise.resolve([
          { id: "zmw-account", name: "Kwacha account", accountType: "bank", accountClass: "asset", currency: "ZMW" },
          { id: "usd-account", name: "Dollar account", accountType: "bank", accountClass: "asset", currency: "USD" },
        ]);
      }
      if (path === "/v1/market-data/luse") {
        return Promise.resolve({
          stocks: [{ ticker: "TEST", name: "Test Holdings", currency: "USD", priceMinor: 1250 }],
          updatedAt: "2026-08-01T00:00:00Z",
          sourceName: "Mansa",
          sourceUrl: "https://example.com",
        });
      }
      return Promise.resolve([]);
    });

    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I bought an investment" }));

    fireEvent.change(await screen.findByLabelText("LuSE-listed stock (optional)"), {
      target: { value: "TEST" },
    });

    expect(screen.getByLabelText("Company or fund name")).toHaveValue("Test Holdings");
    expect(screen.getByLabelText("Ticker symbol (optional)")).toHaveValue("TEST");
    await waitFor(() => expect(screen.getByLabelText("Currency")).toHaveTextContent("USD"));
    expect(screen.getByLabelText("Paid from account")).toHaveValue("usd-account");
  });

  it("uses an existing stock's currency and adds the purchase as a new lot", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/accounts") {
        return Promise.resolve([
          { id: "zmw-account", name: "Kwacha account", accountType: "bank", accountClass: "asset", currency: "ZMW" },
          { id: "usd-account", name: "Dollar account", accountType: "bank", accountClass: "asset", currency: "USD" },
        ]);
      }
      if (path === "/v1/assets") {
        return Promise.resolve([
          { id: "stock-1", name: "Existing Holding", symbol: "EX", assetClass: "stock", currency: "USD" },
        ]);
      }
      return Promise.resolve([]);
    });

    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I bought an investment" }));

    // Holdings load once an investment is chosen, not on every open.
    expect(await screen.findByLabelText("Stock")).toHaveValue("stock-1");
    await waitFor(() => expect(screen.getByLabelText("Currency")).toHaveTextContent("USD"));
    // Currency is derived from the account or asset rather than picked: an
    // entry whose currency differs from its account counts toward no balance.
    expect(screen.queryByRole("combobox", { name: "Currency" })).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Paid from account")).toHaveValue("usd-account"));
    expect(screen.getByText(/new lot under the selected holding/i)).toBeInTheDocument();
  });

  it("adds principal to an existing government bond from quick add", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/accounts") {
        return Promise.resolve([
          { id: "account-1", name: "Main bank", accountType: "bank", accountClass: "asset", currency: "ZMW" },
        ]);
      }
      if (path === "/v1/bonds") {
        return Promise.resolve([
          { assetId: "bond-1", name: "GRZ 3-year bond", symbol: "GRZ-3Y", currency: "ZMW", maturityDate: "2029-01-01" },
        ]);
      }
      if (path === "/v1/bonds/bond-1/purchases") return Promise.resolve({});
      return Promise.resolve([]);
    });

    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I bought an investment" }));
    // Bought again, and entered as if it were new.
    fireEvent.click(await screen.findByRole("button", { name: "New government bond" }));
    fireEvent.change(screen.getByLabelText("Bond code"), { target: { value: "GRZ-3Y" } });
    expect(await screen.findByText(/You already have this bond/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save entry" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Add to this bond" }));

    expect(screen.getByLabelText("Government bond")).toHaveValue("bond-1");
    fireEvent.change(screen.getByLabelText("Principal"), { target: { value: "1000" } });
    fireEvent.change(screen.getByLabelText("Purchase charge / fee (ZMW)"), { target: { value: "10" } });
    fireEvent.click(screen.getByRole("button", { name: "Save entry" }));

    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith("/v1/bonds/bond-1/purchases", {
        method: "POST",
        body: expect.objectContaining({
          cashAccountId: "account-1",
          principalMinor: 100000,
          purchaseFeeMinor: 1000,
        }),
      }),
    );
  });

  it("moves money between active same-currency asset accounts", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/accounts") {
        return Promise.resolve([
          { id: "account-1", name: "Mobile Money", accountClass: "asset", currency: "ZMW" },
          { id: "account-2", name: "Bank account", accountClass: "asset", currency: "ZMW" },
          { id: "account-3", name: "Dollar account", accountClass: "asset", currency: "USD" },
          { id: "account-4", name: "Credit card", accountClass: "liability", currency: "ZMW" },
        ]);
      }
      return Promise.resolve([]);
    });

    render(<AddEntryDialog open onClose={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "I transferred money" })).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "I transferred money" }));

    expect(screen.getByLabelText("From account")).toHaveValue("account-1");
    const destination = screen.getByLabelText("To account");
    expect(destination).toHaveValue("account-2");
    expect(destination).toHaveTextContent("Bank account");
    expect(destination).not.toHaveTextContent("Dollar account");
    expect(destination).not.toHaveTextContent("Credit card");
  });

  it("records past savings without reducing a source account", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/accounts") {
        return Promise.resolve([
          {
            id: "account-1",
            name: "Main bank",
            accountType: "bank",
            accountClass: "asset",
            currency: "ZMW",
          },
          {
            id: "savings-1",
            name: "Emergency savings",
            accountType: "savings",
            accountClass: "asset",
            currency: "ZMW",
          },
        ]);
      }
      return Promise.resolve([]);
    });

    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I transferred money" }));
    fireEvent.change(screen.getByLabelText("Date"), {
      target: { value: "2020-01-10" },
    });
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /record as historical without a funding account/i,
      }),
    );
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "500" } });
    expect(screen.queryByLabelText("From account")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Savings account")).toHaveValue("savings-1");

    fireEvent.click(screen.getByRole("button", { name: "Save entry" }));

    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith("/v1/transactions", {
        method: "POST",
        body: expect.objectContaining({
          entryKind: "saving_transfer",
          amount: 50000,
          accountId: undefined,
          destinationAccountId: "savings-1",
          historicalBackfill: true,
        }),
      }),
    );
  });

  it("records a bond issued in the past without a funding account", async () => {
    render(<AddEntryDialog open onClose={vi.fn()} />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "I bought an investment" })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: "I bought an investment" }));
    await screen.findByRole("heading", { name: "Investment" });
    fireEvent.click(screen.getByRole("button", { name: "New government bond" }));

    fireEvent.change(screen.getByLabelText("Bond code"), { target: { value: "ZM2019" } });
    fireEvent.change(screen.getByLabelText("Coupon each time, before tax (ZMW)"), { target: { value: "650" } });
    fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2019-06-01" } });
    fireEvent.change(screen.getByLabelText("Maturity date"), { target: { value: "2022-06-01" } });
    fireEvent.change(screen.getByLabelText("Principal"), { target: { value: "10000" } });

    // The bond used to demand a coupon account even when historical, which
    // blocked recording bonds bought before any account was tracked.
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /record as historical without a funding account/i,
      }),
    );
    expect(screen.queryByLabelText("Paid from, and paid back into")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save entry" }));

    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith("/v1/bonds", {
        method: "POST",
        body: expect.objectContaining({
          name: "ZM2019",
          issueDate: "2019-06-01",
          cashAccountId: undefined,
          historicalBackfill: true,
        }),
      }),
    );
  });

  it("records a past expense without a funding account", async () => {
    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I spent money" }));
    expect(screen.getByLabelText("Paid from")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2020-03-04" } });
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /record as historical without a funding account/i,
      }),
    );
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "250" } });
    expect(screen.queryByLabelText("Paid from")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Save entry" }));

    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith("/v1/transactions", {
        method: "POST",
        body: expect.objectContaining({
          entryKind: "expense_living",
          amount: 25000,
          accountId: undefined,
          historicalBackfill: true,
        }),
      }),
    );
  });

  it("keeps the funding account required for a dated-today expense", async () => {
    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I spent money" }));

    // The checkbox only appears for past dates: a today-dated expense has to move
    // money out of a real account.
    expect(
      screen.queryByRole("checkbox", {
        name: /record as historical without a funding account/i,
      }),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText("Paid from")).toBeRequired();
  });

  it("records money lent as a transfer into a receivable asset", async () => {
    mocks.apiCall.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === "/v1/accounts" && options?.method === "POST") {
        return Promise.resolve({
          id: "receivable-1",
          name: "Loan to John — school fees",
          accountType: "receivable",
          accountClass: "asset",
          currency: "ZMW",
        });
      }
      if (path === "/v1/accounts") {
        return Promise.resolve([
          {
            id: "account-1",
            name: "Mobile Money",
            accountType: "mobile_money",
            accountClass: "asset",
            currency: "ZMW",
          },
        ]);
      }
      return Promise.resolve([]);
    });

    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I lent someone money" }));
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "250" } });
    fireEvent.change(screen.getByLabelText("Person or loan name"), {
      target: { value: "John — school fees" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save entry" }));

    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith("/v1/accounts", {
        method: "POST",
        body: {
          name: "Loan to John — school fees",
          accountType: "receivable",
          accountClass: "asset",
          currency: "ZMW",
          openingBalanceMinor: 0,
        },
      }),
    );
    expect(mocks.apiCall).toHaveBeenCalledWith("/v1/transactions", {
      method: "POST",
      body: expect.objectContaining({
        entryKind: "loan_receivable_advance",
        amount: 25000,
        accountId: "account-1",
        destinationAccountId: "receivable-1",
      }),
    });
  });

  it("records past money lent without reducing a current cash account", async () => {
    mocks.apiCall.mockImplementation((path: string, options?: { method?: string }) => {
      if (path === "/v1/accounts" && options?.method === "POST") {
        return Promise.resolve({
          id: "receivable-1",
          name: "Loan to John",
          accountType: "receivable",
          accountClass: "asset",
          currency: "ZMW",
        });
      }
      if (path === "/v1/accounts") {
        return Promise.resolve([{
          id: "account-1",
          name: "Mobile Money",
          accountType: "mobile_money",
          accountClass: "asset",
          currency: "ZMW",
        }]);
      }
      return Promise.resolve([]);
    });

    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I lent someone money" }));
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "250" } });
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2025-08-01" } });
    fireEvent.change(screen.getByLabelText("Person or loan name"), { target: { value: "John" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /Record as historical without a funding account/ }));
    expect(screen.getByText(/amount owed to you will still be tracked/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Save entry" }));

    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith("/v1/transactions", {
      method: "POST",
      body: expect.objectContaining({
        entryKind: "loan_receivable_advance",
        amount: 25_000,
        accountId: undefined,
        destinationAccountId: "receivable-1",
        historicalBackfill: true,
      }),
    }));
  });

  it("records repayment as a transfer from the receivable back into cash", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/accounts") {
        return Promise.resolve([
          {
            id: "account-1",
            name: "Mobile Money",
            accountType: "mobile_money",
            accountClass: "asset",
            currency: "ZMW",
          },
          {
            id: "receivable-1",
            name: "Loan to John",
            accountType: "receivable",
            accountClass: "asset",
            currency: "ZMW",
          },
        ]);
      }
      return Promise.resolve([]);
    });

    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Someone repaid me" }));
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "100" } });
    fireEvent.click(screen.getByRole("button", { name: "Save entry" }));

    await waitFor(() =>
      expect(mocks.apiCall).toHaveBeenCalledWith("/v1/transactions", {
        method: "POST",
        body: expect.objectContaining({
          entryKind: "loan_receivable_repayment",
          amount: 10000,
          accountId: "receivable-1",
          destinationAccountId: "account-1",
        }),
      }),
    );
  });
});

describe("AddEntryDialog remembering how you usually record", () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    store.set("expenses.deviceUser", "me");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
      },
    });
    mocks.apiCall.mockReset();
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/accounts") {
        return Promise.resolve([
          { id: "cash", name: "Cash", accountType: "cash", accountClass: "asset", currency: "ZMW" },
          { id: "airtel", name: "Airtel Money", accountType: "mobile_money", accountClass: "asset", currency: "ZMW" },
        ]);
      }
      return Promise.resolve([]);
    });
  });

  it("preselects the account last used for that kind instead of the first one", async () => {
    store.set("expenses.lastAccountByEntryKind:me", JSON.stringify({ expense_living: "airtel" }));

    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I spent money" }));

    // "Cash" is first in the list, so without memory it would win by position.
    expect(screen.getByRole("combobox", { name: "Paid from" })).toHaveValue("airtel");
  });

  it("keeps the first account when the remembered one no longer exists", async () => {
    store.set("expenses.lastAccountByEntryKind:me", JSON.stringify({ expense_living: "deleted-account" }));

    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I spent money" }));

    expect(screen.getByRole("combobox", { name: "Paid from" })).toHaveValue("cash");
  });

  it("remembers the account and fee only once the entry is recorded", async () => {
    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I spent money" }));

    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "100" } });
    fireEvent.change(screen.getByLabelText(/Transaction fee/), { target: { value: "2.50" } });

    // Nothing is remembered from an abandoned attempt.
    expect(store.get("expenses.recentFeesByAccount:me")).toBeUndefined();

    fireEvent.click(screen.getByRole("button", { name: "Save entry" }));

    await waitFor(() => expect(store.get("expenses.recentFeesByAccount:me")).toBeDefined());
    expect(JSON.parse(store.get("expenses.recentFeesByAccount:me") as string)).toEqual({ cash: [250] });
    expect(JSON.parse(store.get("expenses.lastAccountByEntryKind:me") as string)).toEqual({
      expense_living: "cash",
    });
  });

  it("offers a recent fee as a suggestion rather than filling it in", async () => {
    store.set("expenses.recentFeesByAccount:me", JSON.stringify({ cash: [250] }));

    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I spent money" }));

    // Fees are only sometimes the same, so a stale prefill would quietly write
    // a wrong number; the value stays empty until it is chosen.
    expect(screen.getByLabelText(/Transaction fee/)).toHaveValue(0);

    const suggestion = screen.getByRole("button", { name: /2\.50/ });
    fireEvent.click(suggestion);

    expect(screen.getByLabelText(/Transaction fee/)).toHaveValue(2.5);
  });

  it("shows what the amount and fee together do to the balance", async () => {
    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I spent money" }));

    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "100" } });
    fireEvent.change(screen.getByLabelText(/Transaction fee/), { target: { value: "2.50" } });

    // The figure that has to match an SMS balance is the two together.
    expect(screen.getByText(/102\.50/)).toBeInTheDocument();
    expect(screen.getByText(/leaves/)).toHaveTextContent("Cash");
  });

  it("describes income as a net arrival rather than a deduction", async () => {
    render(<AddEntryDialog open onClose={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "I received money" }));

    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "100" } });
    fireEvent.change(screen.getByLabelText(/Transaction fee/), { target: { value: "2.50" } });

    expect(screen.getByText(/97\.50/)).toBeInTheDocument();
    expect(screen.getByText(/net into/)).toBeInTheDocument();
  });
});
