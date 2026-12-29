import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  session: { data: null as null | { user: { id: string }; expired?: boolean }, status: "loading" },
  finish: vi.fn(), state: vi.fn(), claim: vi.fn(), release: vi.fn(), login: vi.fn(), reload: vi.fn(), publicPage: vi.fn(),
}));
vi.mock("next-auth/react", () => ({ useSession: () => mocks.session }));
vi.mock("@/lib/browser-auth", () => ({ finishSignOut: mocks.finish, readSessionState: mocks.state }));
vi.mock("@/lib/device-data", () => ({ claimDevice: mocks.claim, releaseDevice: mocks.release, saveHomeForOffline: vi.fn() }));
vi.mock("@/lib/page-navigation", () => ({ replaceWithLogin: mocks.login, reloadPage: mocks.reload, onPublicPage: mocks.publicPage }));

import { beginSignOut, completeSignOut } from "@/lib/device-user";
import { installTestStorage } from "@/lib/test-storage";
import { DeviceDataGuard } from "./device-data-guard";
import { DeviceTrust } from "./settings/device-trust";
import { SignOutGate } from "./sign-out-gate";

let store: Map<string, string>;

beforeEach(() => {
  store = installTestStorage([["expenses.deviceUser", "ana"]]);
  completeSignOut();
  for (const mock of [mocks.finish, mocks.state, mocks.claim, mocks.release, mocks.login, mocks.reload, mocks.publicPage]) mock.mockReset();
  mocks.claim.mockResolvedValue(undefined);
  mocks.release.mockResolvedValue(undefined);
  mocks.session = { data: null, status: "unauthenticated" };
});

describe("DeviceDataGuard", () => {
  it("does not mistake being offline for being signed out", async () => {
    mocks.state.mockResolvedValue("unknown");
    render(<DeviceDataGuard />);
    await waitFor(() => expect(mocks.state).toHaveBeenCalled());
    await act(async () => {});
    expect(mocks.release).not.toHaveBeenCalled();

    // Back online, the server can say the session really has ended.
    mocks.state.mockResolvedValue("signed-out");
    window.dispatchEvent(new Event("online"));
    await waitFor(() => expect(mocks.release).toHaveBeenCalledTimes(1));
  });

  it("does not reopen the device for a session that is being signed out", () => {
    beginSignOut();
    mocks.session = { data: { user: { id: "ana" } }, status: "authenticated" };
    render(<DeviceDataGuard />);
    expect(mocks.claim).not.toHaveBeenCalled();
  });

  it("reloads a page still showing someone who has left, from another tab or the back button", () => {
    mocks.session = { data: { user: { id: "ana" } }, status: "authenticated" };
    render(<DeviceDataGuard />);
    window.dispatchEvent(new StorageEvent("storage", { key: "expenses.deviceUser", newValue: "ana" }));
    expect(mocks.reload).not.toHaveBeenCalled();

    store.delete("expenses.deviceUser");
    window.dispatchEvent(new StorageEvent("storage", { key: "expenses.deviceUser", newValue: null }));
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });

  it("reloads a page the back button revives after its person has left, even mid sign-out", () => {
    const revive = () => window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    render(<DeviceDataGuard />);
    window.dispatchEvent(new Event("pagehide"));
    revive();
    expect(mocks.reload).not.toHaveBeenCalled();

    store.set("expenses.signOutPending", "ana");
    store.delete("expenses.deviceUser");
    revive();
    expect(mocks.reload).toHaveBeenCalledTimes(1);
  });

  it("closes the device when the session has run out but next-auth still calls it signed in", async () => {
    mocks.session = { data: { user: { id: "ana" }, expired: true }, status: "authenticated" };
    mocks.state.mockResolvedValue("signed-out");
    render(<DeviceDataGuard />);
    await waitFor(() => expect(mocks.release).toHaveBeenCalled());
    expect(mocks.claim).not.toHaveBeenCalled();
    await waitFor(() => expect(mocks.login).toHaveBeenCalled());
  });

  it("leaves someone on a public page where they are when an old session has ended", async () => {
    mocks.publicPage.mockReturnValue(true);
    mocks.state.mockResolvedValue("signed-out");
    render(<DeviceDataGuard />);
    await waitFor(() => expect(mocks.release).toHaveBeenCalled());
    await act(async () => {});
    expect(mocks.login).not.toHaveBeenCalled();
  });

  it("does not act on an answer about someone who has since been replaced", async () => {
    let answer: (state: string) => void = () => {};
    mocks.state.mockReturnValue(new Promise<string>((resolve) => { answer = resolve; }));
    render(<DeviceDataGuard />);
    store.set("expenses.deviceUser", "ben");
    await act(async () => answer("signed-out"));
    expect(mocks.release).not.toHaveBeenCalled();
  });
});

describe("SignOutGate", () => {
  it("shuts the app at once, says when it could not finish, and goes to sign-in when it has", async () => {
    mocks.finish.mockResolvedValue(false);
    render(<SignOutGate><p>K9,876.54</p></SignOutGate>);
    expect(screen.getByText("K9,876.54")).toBeInTheDocument();

    act(() => beginSignOut());
    expect(screen.queryByText("K9,876.54")).not.toBeInTheDocument();
    const again = await screen.findByRole("button", { name: "Try again" });
    expect(mocks.login).not.toHaveBeenCalled();

    mocks.finish.mockImplementation(async () => { completeSignOut(); return true; });
    fireEvent.click(again);
    await waitFor(() => expect(mocks.login).toHaveBeenCalled());
    expect(screen.queryByText("K9,876.54")).not.toBeInTheDocument();
  });

  it("stays shut when the app is reopened before the sign-out finished", async () => {
    store.set("expenses.signOutPending", "ana");
    mocks.finish.mockResolvedValue(false);
    render(<SignOutGate><p>K9,876.54</p></SignOutGate>);
    expect(screen.queryByText("K9,876.54")).not.toBeInTheDocument();
    await waitFor(() => expect(mocks.finish).toHaveBeenCalled());
    await screen.findByRole("button", { name: "Try again" });
  });
});

describe("SignOutGate timing", () => {
  it("waits for the session request made as the app opens, whose reply would undo the sign-out", async () => {
    store.set("expenses.signOutPending", "ana");
    mocks.finish.mockResolvedValue(false);
    mocks.session = { data: null, status: "loading" };
    const { rerender } = render(<SignOutGate><p>K9,876.54</p></SignOutGate>);
    await act(async () => {});
    expect(mocks.finish).not.toHaveBeenCalled();

    mocks.session = { data: { user: { id: "ana" } }, status: "authenticated" };
    rerender(<SignOutGate><p>K9,876.54</p></SignOutGate>);
    await waitFor(() => expect(mocks.finish).toHaveBeenCalled());
    await screen.findByRole("button", { name: "Try again" });
  });
});

describe("DeviceTrust", () => {
  it("is off until chosen, and remembers the choice for this person only", () => {
    mocks.session = { data: { user: { id: "ana" } }, status: "authenticated" };
    store.set("expenses.trustedDeviceUsers", JSON.stringify(["ben"]));
    render(<DeviceTrust />);
    const box = screen.getByRole("checkbox", { name: /Trust this device/ });
    expect(box).not.toBeChecked();

    fireEvent.click(box);
    expect(box).toBeChecked();
    expect(JSON.parse(store.get("expenses.trustedDeviceUsers")!)).toEqual(["ben", "ana"]);
    fireEvent.click(box);
    expect(JSON.parse(store.get("expenses.trustedDeviceUsers")!)).toEqual(["ben"]);
  });
});
