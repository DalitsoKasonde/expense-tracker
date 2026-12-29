import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ConfirmRedemptionDialog } from "./confirm-redemption-dialog";

const apiCall = vi.hoisted(() => vi.fn());
vi.mock("@/lib/client-api", () => ({ useApiCall: () => apiCall }));

const accounts = [
  { id: "wallet", name: "Airtel", currency: "ZMW" },
  { id: "bank", name: "Zanaco", currency: "ZMW" },
];

function open(scheduledAccountId: string, canCloseAsHistory = false) {
  const onConfirmed = vi.fn();
  render(
    <ConfirmRedemptionDialog assetId="b1" bondName="GRZ 2020" currency="ZMW" amountMinor={12_000} maturityDate="2020-01-01"
      scheduledAccountId={scheduledAccountId} canCloseAsHistory={canCloseAsHistory} accounts={accounts} onConfirmed={onConfirmed} onClose={vi.fn()} />,
  );
  return onConfirmed;
}

beforeEach(() => {
  apiCall.mockReset().mockResolvedValue({});
});

it("sends the date it arrived and the account it went into", async () => {
  const onConfirmed = open("bank");
  expect(screen.getByLabelText("Received into")).toHaveValue("bank");
  // A bond with an account must not offer a way to make its principal vanish.
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  expect(screen.getByLabelText("Date received")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("Date received"), { target: { value: "2020-01-06" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm receipt" }));
  await waitFor(() => expect(onConfirmed).toHaveBeenCalled());
  expect(apiCall).toHaveBeenCalledWith("/v1/bonds/b1/redemption/confirm", {
    method: "POST",
    body: { cashAccountId: "bank", amountMinor: 12_000, paymentDate: "2020-01-06", historicalBackfill: undefined },
  });
});

it("lets a bond that never had an account be closed without touching a balance", async () => {
  const onConfirmed = open("", true);
  fireEvent.click(screen.getByRole("checkbox"));
  expect(screen.queryByLabelText("Received into")).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText("Date received"), { target: { value: "2020-01-06" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm receipt" }));
  await waitFor(() => expect(onConfirmed).toHaveBeenCalled());
  expect(apiCall.mock.calls[0][1].body).toMatchObject({ cashAccountId: undefined, historicalBackfill: true });
});

it("keeps the dialog open and says why when the server refuses", async () => {
  apiCall.mockRejectedValue(new Error("This bond's principal has already been confirmed."));
  const onConfirmed = open("bank");
  fireEvent.change(screen.getByLabelText("Date received"), { target: { value: "2020-01-06" } });
  fireEvent.click(screen.getByRole("button", { name: "Confirm receipt" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("already been confirmed");
  expect(onConfirmed).not.toHaveBeenCalled();
});

it("does not guess an account when the bond's own is not available", () => {
  open("archived");
  expect(screen.getByLabelText("Received into")).toHaveValue("");
  expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
});
