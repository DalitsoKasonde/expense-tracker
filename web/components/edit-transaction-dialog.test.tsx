import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EditTransactionDialog } from "./edit-transaction-dialog";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn() }));

vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { accessToken: "token" }, status: "authenticated" }) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));

describe("EditTransactionDialog", () => {
  // Braced: a mock returned from beforeEach is called again as its cleanup.
  beforeEach(() => {
    mocks.apiCall.mockReset();
  });

  it("updates the date, amount, account, category, and note", async () => {
    const onSaved = vi.fn();
    const onClose = vi.fn();
    mocks.apiCall.mockResolvedValue({
      id: "tx-1",
      transactionDate: "2026-08-03",
      entryKind: "expense_living",
      amount: 12500,
      currency: "ZMW",
      accountId: "bank",
      categoryId: "transport",
      note: "Taxi",
    });

    render(
      <EditTransactionDialog
        transaction={{
          id: "tx-1",
          transactionDate: "2026-08-02",
          entryKind: "expense_living",
          amount: 10000,
          currency: "ZMW",
          accountId: "cash",
          categoryId: "food",
          source: "manual",
        }}
        accounts={[
          { id: "cash", name: "Cash", accountType: "cash", accountClass: "asset", currency: "ZMW" },
          { id: "bank", name: "Bank", accountType: "bank", accountClass: "asset", currency: "ZMW" },
        ]}
        categories={[
          { id: "food", name: "Food", categoryGroup: "expense" },
          { id: "transport", name: "Transport", categoryGroup: "expense" },
        ]}
        onSaved={onSaved}
        onClose={onClose}
      />,
    );

    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-08-03" } });
    fireEvent.change(screen.getByLabelText(/Amount/), { target: { value: "125" } });
    fireEvent.change(screen.getByLabelText("Account"), { target: { value: "bank" } });
    fireEvent.change(screen.getByLabelText("Category"), { target: { value: "transport" } });
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Taxi" } });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith("/v1/transactions/tx-1", {
      method: "PATCH",
      body: expect.objectContaining({
        transactionDate: "2026-08-03",
        entryKind: "expense_living",
        amount: 12500,
        accountId: "bank",
        categoryId: "transport",
        note: "Taxi",
      }),
    }));
    expect(onSaved).toHaveBeenCalledWith(expect.objectContaining({ categoryName: "Transport" }));
    expect(onClose).toHaveBeenCalled();
  });

  const withFee = {
    id: "tx-2", transactionDate: "2026-08-02", entryKind: "expense_living", amount: 10000, currency: "ZMW",
    accountId: "cash", note: "Shoprite", source: "manual", originEventType: "transaction_with_fee",
  };

  it("deletes only after confirming, saying the fee goes too, and refreshes the lists", async () => {
    const onClose = vi.fn();
    const refreshed = vi.fn();
    window.addEventListener("expense-tracker:entries-changed", refreshed);
    mocks.apiCall.mockResolvedValue(undefined);
    render(<EditTransactionDialog transaction={withFee} accounts={[]} categories={[]} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(mocks.apiCall).not.toHaveBeenCalledWith(expect.anything(), { method: "DELETE" });
    expect(screen.getByText(/Shoprite.*transaction fee will be removed too/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete entry" }));
    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith("/v1/transactions/tx-2", { method: "DELETE" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(refreshed).toHaveBeenCalledTimes(1);
    window.removeEventListener("expense-tracker:entries-changed", refreshed);
  });

  it("keeps the entry open and says why when it cannot be deleted", async () => {
    const onClose = vi.fn();
    mocks.apiCall.mockRejectedValue(new Error("some of this money has already been repaid; delete the repayments first"));
    render(<EditTransactionDialog transaction={withFee} accounts={[]} categories={[]} onClose={onClose} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete entry" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("delete the repayments first");
    expect(onClose).not.toHaveBeenCalled();
  });
});
