import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "@/lib/api-error";
import SavingsGroupsSettingsPage from "./page";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn() }));

vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));
vi.mock("@/lib/use-user-currency", () => ({ useUserCurrency: () => ({ currency: "ZMW" }) }));

describe("savings group settings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/savings-groups") return Promise.resolve([]);
      if (path === "/v1/accounts") return Promise.resolve([]);
      return Promise.resolve({});
    });
  });

  function group(overrides: Record<string, unknown> = {}) {
    return {
      id: "group-1",
      accountId: "account-1",
      name: "SL Savings",
      isShareoutGroup: true,
      cycleStart: "2026-01-01",
      cycleLengthMonths: 12,
      status: "active",
      contributedMinor: 0,
      loanRepaymentsMinor: 0,
      pendingLoanMinor: 0,
      currentBalance: 0,
      currency: "ZMW",
      ...overrides,
    };
  }

  it("shares out a group in its own currency, and shows why if it cannot", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/savings-groups") return Promise.resolve([group({ currency: "USD", contributedMinor: 25_000, currentBalance: 25_000 })]);
      if (path === "/v1/accounts") {
        return Promise.resolve([
          { id: "kwacha", name: "Airtel", accountType: "mobile_money", accountClass: "asset", currency: "ZMW" },
          { id: "dollars", name: "Dollars", accountType: "bank", accountClass: "asset", currency: "USD" },
        ]);
      }
      return Promise.reject(new Error("this cycle has already been shared out"));
    });
    render(<SavingsGroupsSettingsPage />);
    const open = await screen.findByRole("button", { name: /share-out/i });
    await waitFor(() => expect(open).toBeEnabled());
    fireEvent.click(open);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("option", { name: /Airtel/ })).toBeNull();
    expect(within(dialog).getByText(/Saved this cycle: (\$|USD|US\$)/)).toBeInTheDocument();
    fireEvent.change(within(dialog).getByLabelText("Net payout"), { target: { value: "260" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Record share-out" }));

    expect(await within(dialog).findByText("this cycle has already been shared out")).toBeInTheDocument();
    expect(mocks.apiCall).toHaveBeenCalledWith("/v1/savings-groups/group-1/shareout", {
      method: "POST",
      headers: { "X-Idempotency-Key": expect.stringMatching(/^entry:/) },
      body: expect.objectContaining({ cashAccountId: "dollars", payoutMinor: 26_000, currency: "USD" }),
    });
  });

  it("sends a share-out again under the same key until it is known to be recorded", async () => {
    const answers: Array<Error | null> = [new Error("Could not reach the API"), new Error("Could not reach the API"), new ApiRequestError("already recorded", 409), null, null];
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/savings-groups") return Promise.resolve([group()]);
      if (path === "/v1/accounts") return Promise.resolve([{ id: "kwacha", name: "Airtel", accountType: "mobile_money", accountClass: "asset", currency: "ZMW" }]);
      const answer = answers.shift();
      return answer ? Promise.reject(answer) : Promise.resolve({});
    });
    const keys = () => mocks.apiCall.mock.calls.filter(([path]) => path.endsWith("/shareout")).map(([, options]) => options.headers["X-Idempotency-Key"]);
    render(<SavingsGroupsSettingsPage />);
    const open = await screen.findByRole("button", { name: "Record share-out" });
    await waitFor(() => expect(open).toBeEnabled());
    const send = async (count: number) => {
      const dialog = screen.getByRole("dialog");
      fireEvent.change(within(dialog).getByLabelText("Net payout"), { target: { value: "260" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Record share-out" }));
      await waitFor(() => expect(keys()).toHaveLength(count));
      await waitFor(() => expect(screen.queryByRole("button", { name: "Saving..." })).toBeNull());
    };

    fireEvent.click(open);
    await send(1);
    await screen.findAllByText("Could not reach the API");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    fireEvent.click(open);
    await send(2);
    await screen.findAllByText("Could not reach the API");
    await send(3);
    await screen.findAllByText("already recorded");
    await send(4);
    await screen.findByText("Share-out recorded and cycle rolled forward.");
    fireEvent.click(open);
    await send(5);

    const [first, second, third, fourth, fifth] = keys();
    expect([second, third]).toEqual([first, first]);
    expect(new Set([first, fourth, fifth]).size).toBe(3);
  });

  it("says a share-out was recorded even when the page cannot refresh", async () => {
    let recorded = false;
    mocks.apiCall.mockImplementation((path: string) => {
      if (path.endsWith("/shareout")) {
        recorded = true;
        return Promise.resolve({});
      }
      if (recorded) return Promise.reject(new Error("failed to list savings groups"));
      return Promise.resolve(path === "/v1/savings-groups" ? [group()] : [{ id: "kwacha", name: "Airtel", accountType: "mobile_money", accountClass: "asset", currency: "ZMW" }]);
    });
    render(<SavingsGroupsSettingsPage />);
    const open = await screen.findByRole("button", { name: "Record share-out" });
    await waitFor(() => expect(open).toBeEnabled());
    fireEvent.click(open);
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("Net payout"), { target: { value: "260" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Record share-out" }));

    expect(await screen.findByText("Share-out recorded. The figures here could not be refreshed yet.")).toBeInTheDocument();
  });

  it("says which currency is missing when no account can take the share-out", async () => {
    mocks.apiCall.mockImplementation((path: string) => Promise.resolve(path === "/v1/savings-groups"
      ? [group({ currency: "USD" })]
      : [{ id: "kwacha", name: "Airtel", accountType: "mobile_money", accountClass: "asset", currency: "ZMW" }]));
    render(<SavingsGroupsSettingsPage />);
    const open = await screen.findByRole("button", { name: "Record share-out" });
    await waitFor(() => expect(open).toBeEnabled());
    fireEvent.click(open);

    expect(screen.getByText("This group is in USD. Add an account in USD first.")).toBeInTheDocument();
  });

  it("deletes a group that has no savings recorded", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/savings-groups") return Promise.resolve([group()]);
      if (path === "/v1/accounts") return Promise.resolve([]);
      return Promise.resolve({});
    });

    render(<SavingsGroupsSettingsPage />);
    await screen.findByRole("button", { name: "Delete" });

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    fireEvent.click(screen.getByRole("button", { name: "Delete group" }));

    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith("/v1/savings-groups/group-1", { method: "DELETE" }));
    expect(await screen.findByText("Savings group deleted.")).toBeInTheDocument();
  });

  it("blocks deletion once the group holds savings", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/savings-groups") return Promise.resolve([group({ contributedMinor: 25_000, currentBalance: 25_000 })]);
      if (path === "/v1/accounts") return Promise.resolve([]);
      return Promise.resolve({});
    });

    render(<SavingsGroupsSettingsPage />);
    await screen.findByRole("button", { name: "Delete" });

    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
  });

  it("edits the current cycle start date", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/savings-groups") return Promise.resolve([group()]);
      if (path === "/v1/accounts") return Promise.resolve([]);
      return Promise.resolve({});
    });

    render(<SavingsGroupsSettingsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Edit start date" }));

    const dialog = screen.getByRole("dialog", { name: "Edit SL Savings" });
    const startDate = within(dialog).getByLabelText("Cycle start");
    expect(startDate).toHaveValue("2026-01-01");
    fireEvent.change(startDate, { target: { value: "2026-02-01" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save start date" }));

    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith("/v1/savings-groups/group-1", {
      method: "PATCH",
      body: { cycleStart: "2026-02-01" },
    }));
    expect(await screen.findByText("Savings group start date updated.")).toBeInTheDocument();
  });

  it("keeps non-share-out groups visible and editable", async () => {
    mocks.apiCall.mockImplementation((path: string) => {
      if (path === "/v1/savings-groups") return Promise.resolve([group({ isShareoutGroup: false })]);
      if (path === "/v1/accounts") return Promise.resolve([]);
      return Promise.resolve({});
    });

    render(<SavingsGroupsSettingsPage />);

    expect(await screen.findByText("SL Savings")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit start date" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Record share-out" })).toBeDisabled();
  });

  it("creates every savings group as a share-out group without an unused target", async () => {
    render(<SavingsGroupsSettingsPage />);
    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith("/v1/savings-groups"));

    fireEvent.click(screen.getByRole("button", { name: "Create group" }));
    expect(screen.queryByLabelText("Target")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Share-out group")).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Group name"), { target: { value: "SL Savings" } });
    fireEvent.change(screen.getByLabelText("Amount already contributed (optional)"), { target: { value: "250" } });
    fireEvent.click(within(screen.getByRole("dialog", { name: "Create group" })).getByRole("button", { name: "Create group" }));

    await waitFor(() => expect(mocks.apiCall).toHaveBeenCalledWith("/v1/savings-groups", {
      method: "POST",
      body: {
        name: "SL Savings",
        cycleStart: expect.any(String),
        cycleLengthMonths: 12,
        openingContributionMinor: 25_000,
        isShareoutGroup: true,
        currency: "ZMW",
      },
    }));
  });
});
