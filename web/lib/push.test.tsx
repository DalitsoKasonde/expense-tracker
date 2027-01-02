import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import NotificationsPage from "@/app/(app)/settings/notifications/page";
import { PushKeeper } from "@/components/push-keeper";
import { deviceName, fingerprintOf, stopPushForOthers, turnOffPush, turnOnPush, type PushState } from "./push";
import { setDeviceUser } from "./device-user";
import { installTestStorage } from "./test-storage";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "me" }, accessToken: "token" }, status: "authenticated" }) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));

const ENDPOINT = "https://fcm.googleapis.com/fcm/send/this";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const settings = { bills: true, tasks: true, runningShort: true, bonds: true, amounts: false };

let state: PushState;
let permission: NotificationPermission;
let subscription: { endpoint: string; options: { applicationServerKey: ArrayBuffer }; getKey: () => ArrayBuffer; unsubscribe: () => Promise<boolean> } | null;
let nextEndpoint: string;
const closeShown = vi.fn();
const calls = () => mocks.apiCall.mock.calls.filter(([, call]) => call?.method).map(([path, call]) => [call.method, path, call.body]);

/** A browser with a push service, which answers the question with `answer`. */
function browser({ agent = ANDROID, answer = "granted" as NotificationPermission, able = true } = {}) {
  const pushManager = {
    getSubscription: async () => subscription,
    subscribe: async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => (subscription = {
      endpoint: nextEndpoint, options: { applicationServerKey: applicationServerKey.slice().buffer as ArrayBuffer }, getKey: () => new Uint8Array([1, 2, 3]).buffer as ArrayBuffer,
      unsubscribe: async () => { subscription = null; return true; },
    }),
  };
  const registration = { pushManager, getNotifications: async () => [{ close: closeShown }] };
  vi.stubGlobal("navigator", { userAgent: agent, maxTouchPoints: 5, ...(able ? { serviceWorker: { ready: Promise.resolve(registration), getRegistration: async () => registration } } : {}) });
  if (able) {
    vi.stubGlobal("PushManager", class {});
    vi.stubGlobal("Notification", { get permission() { return permission; }, requestPermission: async () => (permission = answer) });
  }
}

beforeEach(() => {
  installTestStorage();
  setDeviceUser("me");
  vi.stubGlobal("crypto", webcrypto);
  permission = "default";
  subscription = null;
  nextEndpoint = ENDPOINT;
  closeShown.mockReset();
  state = { publicKey: "AQID", settings, devices: [] };
  mocks.apiCall.mockReset().mockImplementation(async (path: string, call?: { method?: string; body?: Record<string, unknown> }) => {
    if (path === "/v1/push/test") return { sent: 1, failed: 1 };
    if (call?.method === "POST") state = { ...state, devices: [{ id: "d1", name: String(call.body!.name), since: "2027-01-18", fingerprint: await fingerprintOf(String(call.body!.endpoint)) }, ...state.devices] };
    if (call?.method === "DELETE") state = { ...state, devices: state.devices.filter(({ id }) => !path.endsWith(id)) };
    if (call?.method === "PATCH") state = { ...state, settings: { ...state.settings, ...call.body } };
    return structuredClone(state);
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("the notifications page", () => {
  it("turns this phone on, chooses what to hear about, and turns it off again", async () => {
    browser();
    render(<NotificationsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on for this phone" }));
    expect(await screen.findByText("This phone")).toBeInTheDocument();
    expect(calls()).toEqual([["POST", "/v1/push/devices", { endpoint: ENDPOINT, p256dh: "AQID", auth: "AQID", name: "Android, Chrome" }]]);
    expect(screen.queryByRole("button", { name: "Turn on for this phone" })).not.toBeInTheDocument();
    expect(screen.getByRole("switch", { name: "Show amounts" })).toHaveAttribute("aria-checked", "false");

    fireEvent.click(screen.getByRole("switch", { name: "Tasks" }));
    await waitFor(() => expect(screen.getByRole("switch", { name: "Tasks" })).toHaveAttribute("aria-checked", "false"));
    expect(calls()[1]).toEqual(["PATCH", "/v1/push/settings", { tasks: false }]);

    await waitFor(() => expect(screen.getByRole("button", { name: "Turn off this phone" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Turn off this phone" }));
    expect(await screen.findByRole("button", { name: "Turn on for this phone" })).toBeInTheDocument();
    expect(subscription).toBeNull();
  });

  it("turns off another device without touching this one", async () => {
    browser();
    state.devices = [{ id: "d2", name: "Mac, Chrome", since: "2027-01-12", fingerprint: "other" }];
    render(<NotificationsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on for this phone" }));
    const off = await screen.findByRole("button", { name: "Turn off Mac, Chrome" });
    await waitFor(() => expect(off).toBeEnabled());
    fireEvent.click(off);
    await waitFor(() => expect(screen.queryByText("Mac, Chrome")).not.toBeInTheDocument());
    expect(subscription).not.toBeNull();
    expect(screen.getByText("This phone")).toBeInTheDocument();
  });

  it("says what to do when they are blocked, and asks the server for nothing", async () => {
    browser({ answer: "denied" });
    render(<NotificationsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on for this phone" }));
    expect(await screen.findByText("Notifications are blocked on this phone")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(calls()).toEqual([]);
  });

  it("shows an iPhone the way to the home screen", async () => {
    browser({ agent: IPHONE, able: false });
    render(<NotificationsPage />);
    expect(await screen.findByText("First, add Expenses to your home screen")).toBeInTheDocument();
  });

  it("says how a test went", async () => {
    browser();
    state.devices = [{ id: "d2", name: "Mac, Chrome", since: "2027-01-12", fingerprint: "other" }];
    render(<NotificationsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Send a test" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Sent to one device.");
    expect(screen.getByRole("alert")).toHaveTextContent("One device could not be reached.");
  });
});

describe("whose notifications they are", () => {
  const save = async () => true;

  it("stops them for the next person, and keeps them for the same one", async () => {
    browser();
    await turnOnPush("AQID", "me", save);
    await stopPushForOthers("me");
    expect(subscription).not.toBeNull();
    await stopPushForOthers("someone-else");
    expect(subscription).toBeNull();
    expect(closeShown).toHaveBeenCalled();
  });

  it("starts again when the server has a new key", async () => {
    browser();
    await turnOnPush("AQID", "me", save);
    nextEndpoint = `${ENDPOINT}-new`;
    await turnOnPush("AQID", "me", save);
    expect(subscription?.endpoint).toBe(ENDPOINT);
    await turnOnPush("BAUG", "me", save);
    expect(subscription?.endpoint).toBe(nextEndpoint);
  });

  it("tells the server when the browser has changed the address, and otherwise leaves it alone", async () => {
    browser();
    await turnOnPush("AQID", "me", save);
    const first = render(<PushKeeper />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mocks.apiCall).not.toHaveBeenCalled();
    first.unmount();
    subscription = null;
    nextEndpoint = `${ENDPOINT}-moved`;
    render(<PushKeeper />);
    await waitFor(() => expect(calls()).toHaveLength(1));
    expect(calls()[0][2]).toMatchObject({ endpoint: nextEndpoint });
  });

  it("does nothing for someone who turned them off", async () => {
    browser();
    await turnOnPush("AQID", "me", save);
    await turnOffPush();
    render(<PushKeeper />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(mocks.apiCall).not.toHaveBeenCalled();
    expect(subscription).toBeNull();
  });

  it("names devices so they can be told apart", () => {
    expect(deviceName(ANDROID, false)).toBe("Android, Chrome");
    expect(deviceName(IPHONE, true)).toBe("iPhone, Safari");
    expect(deviceName("Mozilla/5.0 (Windows NT 10.0) Chrome/140 Safari/537 Edg/140", false)).toBe("Windows, Edge");
    expect(deviceName("", false)).toBe("A browser");
  });
});

describe("what the service worker does with a message", () => {
  function worker(open: string[] = []) {
    const handlers: Record<string, (event: unknown) => void> = {};
    const showNotification = vi.fn(async () => {});
    const focus = vi.fn();
    const openWindow = vi.fn();
    const self = {
      location: { origin: "https://app.test" }, registration: { showNotification },
      clients: { matchAll: async () => open.map((url) => ({ url, focus: () => focus(url) })), openWindow },
      addEventListener: (name: string, handler: (event: unknown) => void) => void (handlers[name] = handler),
    };
    new Function("self", "caches", "fetch", readFileSync("public/sw.js", "utf8"))(self, {}, vi.fn());
    const send = async (name: string, event: object) => {
      let done: Promise<unknown> | undefined;
      handlers[name]({ ...event, waitUntil: (value: Promise<unknown>) => { done = value; } });
      await done;
    };
    return { showNotification, focus, openWindow, send };
  }
  const click = (url: string) => ({ notification: { close: () => {}, data: { url } } });

  it("shows something for every message, readable or not", async () => {
    const { send, showNotification } = worker();
    await send("push", { data: { json: () => ({ title: "2 things for today", body: "Rent, due today", url: "/today", tag: "today" }) } });
    await send("push", { data: { json: () => { throw new Error("not JSON"); } } });
    await send("push", { data: null });
    expect(showNotification.mock.calls.map(([title]: unknown[]) => title)).toEqual(["2 things for today", "You have a reminder", "You have a reminder"]);
  });

  it("opens its page, goes back to one already open, and never leaves the app", async () => {
    const closed = worker();
    await closed.send("notificationclick", click("/forecast"));
    await closed.send("notificationclick", click("https://evil.example/"));
    expect(closed.openWindow.mock.calls).toEqual([["https://app.test/forecast"], ["https://app.test/today"]]);
    const open = worker(["https://app.test/add", "https://app.test/today"]);
    await open.send("notificationclick", click("/today"));
    expect(open.focus).toHaveBeenCalledWith("https://app.test/today");
    expect(open.openWindow).not.toHaveBeenCalled();
  });
});
