import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LoansWorkspace } from "./loans-workspace";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn() }));

vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));
vi.mock("@/lib/use-user-currency", () => ({ useUserCurrency: () => ({ currency: "ZMW" }) }));

const account = { id: "cash-1", name: "FNB", accountType: "bank", accountClass: "asset", currency: "ZMW" };
const group = { id: "group-1", name: "SL Group", currency: "ZMW", contributedMinor: 30_000, currentBalance: 30_000 };

describe("loans workspace", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/loans") return Promise.resolve([]);
      if (path === "/v1/accounts") return Promise.resolve([account]);
      if (path === "/v1/savings-groups") return Promise.resolve([group]);
      return Promise.resolve({});
    });
  });

  it("adds a savings-group loan with a monthly interest percentage and sends the proceeds to the selected account", async () => {
    render(<LoansWorkspace />);
    fireEvent.click(await screen.findByRole("button", { name: "Add loan" }));
    const dialog = screen.getByRole("dialog", { name: "Add loan" });
    fireEvent.change(within(dialog).getByLabelText("Amount received"), { target: { value: "245" } });
    fireEvent.click(within(dialog).getByLabelText("This loan charges interest"));
    fireEvent.change(within(dialog).getByLabelText("Interest rate (% per month)"), { target: { value: "10" } });
    fireEvent.change(within(dialog).getByLabelText("Loan term (months)"), { target: { value: "6" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add loan" }));

    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith("/v1/loans", expect.objectContaining({
      method: "POST",
      body: expect.objectContaining({
        creditorName: "SL Group",
        groupId: "group-1",
        cashAccountId: "cash-1",
        initialAmountMinor: 24_500,
        interestMethod: "percentage",
        interestRateBps: 1_000,
        interestTermMonths: 6,
      }),
    })));
  });

  it("explains that a linked repayment returns to the group", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/loans") return Promise.resolve([{
        id: "loan-1", creditorName: "SL Group", loanType: "forced", isForced: true,
        groupId: "group-1", status: "active", principalBorrowed: 20_000,
        remainingPrincipal: 20_000, outstandingInterest: 2_000, outstandingFees: 0,
        totalRemainingBalance: 22_000, interestAndFeesPaid: 0, availablePayoffPriority: "forced",
      }]);
      if (path === "/v1/accounts") return Promise.resolve([account]);
      if (path === "/v1/savings-groups") return Promise.resolve([group]);
      return Promise.resolve({});
    });

    render(<LoansWorkspace />);
    fireEvent.click(await screen.findByRole("button", { name: "Record repayment" }));
    expect(screen.getByRole("dialog", { name: "Repay SL Group" })).toHaveTextContent("increase SL Group's balance");
  });

  it("edits a loan's amount and interest rate", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/loans") return Promise.resolve([{
        id: "loan-1", creditorName: "SL Group", loanType: "forced", isForced: true,
        interestMethod: "fixed", interestRateBps: null, interestTermMonths: null, fixedInterestMinor: 0,
        groupId: "group-1", status: "active", principalBorrowed: 20_000,
        remainingPrincipal: 20_000, outstandingInterest: 0, outstandingFees: 0,
        totalRemainingBalance: 20_000, interestAndFeesPaid: 0, availablePayoffPriority: "forced",
      }]);
      if (path === "/v1/accounts") return Promise.resolve([account]);
      if (path === "/v1/savings-groups") return Promise.resolve([group]);
      return Promise.resolve({});
    });

    render(<LoansWorkspace />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
    const dialog = screen.getByRole("dialog", { name: "Edit SL Group" });
    fireEvent.change(within(dialog).getByLabelText("Amount received"), { target: { value: "250" } });
    fireEvent.click(within(dialog).getByLabelText("This loan charges interest"));
    fireEvent.change(within(dialog).getByLabelText("Interest rate (% per month)"), { target: { value: "10" } });
    fireEvent.change(within(dialog).getByLabelText("Loan term (months)"), { target: { value: "3" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith("/v1/loans/loan-1", expect.objectContaining({
      method: "PATCH",
      body: expect.objectContaining({
        creditorName: "SL Group",
        principalAmountMinor: 25_000,
        interestMethod: "percentage",
        interestRateBps: 1_000,
        interestTermMonths: 3,
      }),
    })));
  });

  it("shows and repays each loan in its own currency, and never adds them together", async () => {
    const loan = (id: string, currency: string, owed: number) => ({
      id, currency, creditorName: `${currency} lender`, loanType: "personal", isForced: false, status: "active",
      interestMethod: "fixed", fixedInterestMinor: 0, principalBorrowed: owed, remainingPrincipal: owed,
      outstandingInterest: 0, outstandingFees: 0, totalRemainingBalance: owed, interestAndFeesPaid: 0, availablePayoffPriority: "standard",
    });
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/loans") return Promise.resolve([loan("loan-k", "ZMW", 500_000), loan("loan-d", "USD", 2_000)]);
      if (path === "/v1/accounts") return Promise.resolve([account, { ...account, id: "usd-1", name: "Dollars", currency: "USD" }]);
      return Promise.resolve([]);
    });
    render(<LoansWorkspace />);
    const row = (await screen.findByText("USD lender")).closest("tr")!;
    expect(row).toHaveTextContent(/USD\s*20\.00|\$\s*20\.00/);
    expect(screen.queryByText(/5,020\.00/)).not.toBeInTheDocument();

    fireEvent.click(within(row).getByRole("button", { name: "Record repayment" }));
    const dialog = screen.getByRole("dialog", { name: "Repay USD lender" });
    const payFrom = within(dialog).getByLabelText("Pay from") as HTMLSelectElement;
    expect([...payFrom.options].map((option) => option.value)).toEqual(["", "usd-1"]);
    expect(payFrom).toHaveValue("usd-1");
    fireEvent.click(within(dialog).getByRole("button", { name: "Record repayment" }));
    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith("/v1/loans/loan-d/repayments", {
      method: "POST", body: expect.objectContaining({ currency: "USD", cashAccountId: "usd-1", amountMinor: 2_000 }),
    }));
  });

  it("says what to do when no account can pay the loan, and shows a refusal inside the dialog", async () => {
    let accounts = [account];
    const loan = {
      id: "loan-d", currency: "USD", creditorName: "Dollar lender", loanType: "personal", isForced: false, status: "active",
      interestMethod: "fixed", fixedInterestMinor: 0, principalBorrowed: 2_000, remainingPrincipal: 2_000,
      outstandingInterest: 0, outstandingFees: 0, totalRemainingBalance: 2_000, interestAndFeesPaid: 0, availablePayoffPriority: "standard",
    };
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/loans") return Promise.resolve([loan]);
      if (path === "/v1/accounts") return Promise.resolve(accounts);
      if (path.endsWith("/repayments")) return Promise.reject(new Error("this loan is in USD"));
      return Promise.resolve([]);
    });
    const { unmount } = render(<LoansWorkspace />);
    fireEvent.click(await screen.findByRole("button", { name: "Record repayment" }));
    expect(screen.getByRole("dialog", { name: "Repay Dollar lender" })).toHaveTextContent("no USD cash or bank account yet");
    unmount();

    accounts = [{ ...account, currency: "USD" }];
    render(<LoansWorkspace />);
    fireEvent.click(await screen.findByRole("button", { name: "Record repayment" }));
    const dialog = screen.getByRole("dialog", { name: "Repay Dollar lender" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Record repayment" }));
    await waitFor(() => expect(dialog).toHaveTextContent("this loan is in USD"));

    // The refusal belongs to that repayment, not to whatever is opened next.
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("dialog", { name: "Edit Dollar lender" })).not.toHaveTextContent("this loan is in USD");
  });
});
