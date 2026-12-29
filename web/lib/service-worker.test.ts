import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { deleteSavedPages, saveHomeForOffline } from "./device-data";
import { setDeviceUser } from "./device-user";
import { installTestStorage } from "./test-storage";

type Handler = (event: unknown) => void;

/** Runs the shipped worker against in-memory caches. */
function startWorker(existing: string[] = []) {
  const stores = new Map<string, Map<string, Response>>(existing.map((name) => [name, new Map()]));
  const open = async (name: string) => {
    const entries = stores.get(name) ?? stores.set(name, new Map()).get(name)!;
    return {
      addAll: async () => {},
      put: async (request: { url: string }, response: Response) => void entries.set(request.url, response),
      match: async (request: { url: string }) => entries.get(request.url)?.clone(),
    };
  };
  const caches = { open, keys: async () => [...stores.keys()], delete: async (name: string) => stores.delete(name) };
  const handlers: Record<string, Handler> = {};
  const self = {
    location: { origin: "https://app.test" }, clients: { claim: async () => {} }, skipWaiting: async () => {},
    addEventListener: (name: string, handler: Handler) => void (handlers[name] = handler),
  };
  const fetch = vi.fn();
  new Function("self", "caches", "fetch", readFileSync("public/sw.js", "utf8"))(self, caches, fetch);

  async function request(path: string, init: { mode?: string; headers?: Record<string, string> } = {}) {
    const waits: Promise<unknown>[] = [];
    let answer: Promise<Response> | undefined;
    handlers.fetch({
      request: { url: `https://app.test${path}`, method: "GET", mode: init.mode ?? "cors", headers: new Headers(init.headers) },
      respondWith: (value: Promise<Response>) => { answer = value; },
      waitUntil: (value: Promise<unknown>) => void waits.push(value),
    });
    const response = await answer!;
    await Promise.all(waits);
    return response.text();
  }
  async function activate() {
    let done: Promise<unknown> | undefined;
    handlers.activate({ waitUntil: (value: Promise<unknown>) => { done = value; } });
    await done;
  }
  return { stores, caches, fetch, request, activate };
}

describe("the service worker", () => {
  it.each([
    ["a page", "/today", { mode: "navigate" }],
    ["a page moved to within the app", "/today?_rsc=abc", { headers: { RSC: "1" } }],
  ])("offers %s offline until sign-out clears it, and never ahead of the network", async (_, path, init) => {
    const worker = startWorker();
    vi.stubGlobal("caches", worker.caches);
    worker.fetch.mockResolvedValueOnce(new Response("Ana's page"));
    await worker.request(path, init);
    worker.fetch.mockResolvedValueOnce(new Response("Ben's page"));
    expect(await worker.request(path, init)).toBe("Ben's page");

    worker.fetch.mockRejectedValue(new TypeError("offline"));
    expect(await worker.request(path, init)).toBe("Ben's page");
    await deleteSavedPages();
    expect(await worker.request(path, init)).toBe("Offline");
  });

  it("opens Today when the first screen cannot be asked for", async () => {
    const worker = startWorker();
    worker.fetch.mockRejectedValue(new TypeError("offline"));
    // jsdom's Response has no address of its own to redirect against.
    const redirect = vi.spyOn(Response, "redirect").mockReturnValue(new Response("to Today"));
    expect(await worker.request("/start", { mode: "navigate" })).toBe("to Today");
    expect(redirect).toHaveBeenCalledWith("/today", 302);
    expect(await worker.request("/finance", { mode: "navigate" })).toBe("Offline");
    redirect.mockRestore();
  });

  it("drops the pages an older version saved, and keeps its own on later starts", async () => {
    const worker = startWorker(["expenses-v0.4", "expenses-v0.5", "expenses-pages"]);
    await worker.activate();
    expect([...worker.stores.keys()]).toEqual(["expenses-v0.5", "expenses-pages"]);
  });

  it("does not take Home from what the previous version saved for someone else", async () => {
    installTestStorage();
    setDeviceUser("ben");
    const worker = startWorker(["expenses-v0.4"]);
    worker.stores.get("expenses-v0.4")!.set("https://app.test/today", new Response("Ana's page"));
    const saved = new Map<string, Response>();
    vi.stubGlobal("caches", { ...worker.caches, open: async () => ({
      match: async (path: string) => saved.get(path), put: async (path: string, page: Response) => void saved.set(path, page),
    }) });
    vi.stubGlobal("navigator", { serviceWorker: { ready: Promise.resolve() } });
    // The previous worker: its own cache first, and it does not know the header.
    vi.stubGlobal("fetch", async () => worker.stores.get("expenses-v0.4")?.get("https://app.test/today") ?? new Response("Ben's page"));

    await saveHomeForOffline("ben");
    expect(await saved.get("/today")?.text()).toBe("Ben's page");
    vi.unstubAllGlobals();
  });
});
