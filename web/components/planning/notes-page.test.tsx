import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import NotesPage from "@/app/(app)/notes/[[...id]]/page";
import { setDeviceUser } from "@/lib/device-user";
import { allDrafts, writeDraft } from "@/lib/plan-drafts";
import { installTestStorage } from "@/lib/test-storage";
import { setSpace } from "@/lib/space";
import { DraftSender } from "./draft-sender";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn(), path: "/notes/new", query: "", router: { push: vi.fn(), replace: vi.fn() } }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "me" } }, status: "authenticated" }) }));
vi.mock("next/navigation", () => ({ usePathname: () => mocks.path, useRouter: () => mocks.router, useSearchParams: () => new URLSearchParams(mocks.query) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));

type Call = { method?: string; body?: Record<string, unknown>; headers?: Record<string, string> };
const posts = () => mocks.apiCall.mock.calls.filter(([, call]) => call?.method === "POST").map(([, call]) => call as Call);

/** The router follows addresses the page sets for itself. */
let shown: ReturnType<typeof render>;
const openNotes = () => { shown = render(<NotesPage />); };

beforeEach(() => {
  vi.spyOn(window.history, "pushState").mockImplementation((_, __, url) => {
    [mocks.path, mocks.query] = `${url}?`.split("?");
    shown.rerender(<NotesPage />);
  });
  installTestStorage();
  setDeviceUser("me");
  mocks.path = "/notes/new";
  mocks.query = "";
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as never;
  mocks.apiCall.mockReset().mockImplementation(async (path: string, call: Call = {}) => {
    if (path.startsWith("/v1/projects")) return { projects: [{ id: "p1", name: "Clinic", status: "active" }] };
    if (call.method === "POST") return { id: `for ${call.headers!["X-Idempotency-Key"]}`, version: 1, updatedAt: "2026-12-29T12:32:00Z", pinned: false, ...call.body };
    return { notes: [], hasMore: false };
  });
});

describe("the notes page", () => {
  it("files a note started from a project under that project", async () => {
    mocks.query = "project=p1";
    openNotes();
    fireEvent.change(await screen.findByLabelText("Note"), { target: { value: "Paint" } });
    await waitFor(() => expect(posts()).toHaveLength(1), { timeout: 3000 });
    expect(posts()[0].body).toMatchObject({ body: "Paint", projectId: "p1" });
  });

  it("files a note written in the work space under work, and lists only work", async () => {
    setSpace("work");
    openNotes();
    fireEvent.change(await screen.findByLabelText("Note"), { target: { value: "Minutes" } });
    await waitFor(() => expect(posts()).toHaveLength(1), { timeout: 3000 });
    expect(posts()[0].body).toMatchObject({ body: "Minutes", area: "work" });
    expect(mocks.apiCall.mock.calls.some(([path]) => path === "/v1/notes?limit=100&area=work")).toBe(true);
  });

  it("starts an empty note while the last one is still being saved, and saves both", async () => {
    const answers: Array<() => void> = [];
    const server = mocks.apiCall.getMockImplementation()!;
    mocks.apiCall.mockImplementation(async (path: string, call: Call = {}) => {
      if (call.method === "POST") await new Promise<void>((answer) => answers.push(answer));
      return server(path, call);
    });
    openNotes();
    const note = await screen.findByLabelText("Note");
    fireEvent.change(note, { target: { value: "First" } });
    fireEvent.blur(note);
    fireEvent.click(screen.getByRole("button", { name: "New note" }));
    expect(screen.getByLabelText("Note")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "Second" } });
    fireEvent.blur(screen.getByLabelText("Note"));
    await waitFor(() => expect(answers).toHaveLength(2));
    await act(async () => answers.forEach((answer) => answer()));
    expect(posts().map((call) => call.body!.body)).toEqual(["First", "Second"]);
    expect(new Set(posts().map((call) => call.headers!["X-Idempotency-Key"])).size).toBe(2);
    await waitFor(() => expect(allDrafts()).toEqual({}));
  });

  it("lists notes that have not been saved yet, and opens the one chosen", async () => {
    mocks.path = "/notes";
    writeDraft("note:new:a", { fields: { body: "On the bus" }, at: 1 });
    writeDraft("note:new:b", { fields: { title: "At the bank" }, at: 1 });
    mocks.apiCall.mockImplementation(async (path: string, call: Call = {}) => {
      if (call.method) throw new Error("unreachable");
      return path.startsWith("/v1/projects") ? { projects: [] } : { notes: [], hasMore: false };
    });
    openNotes();
    fireEvent.click(await screen.findByRole("button", { name: /At the bank/ }));
    expect(screen.getByLabelText("Title")).toHaveValue("At the bank");
    expect(screen.getByRole("button", { name: /On the bus/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /At the bank/ })).not.toBeInTheDocument();
  });
});

describe("the sender of waiting words", () => {
  it("sends them from any page once there is a connection", async () => {
    mocks.path = "/finance";
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    writeDraft("note:new:a", { fields: { body: "On the bus" }, at: 1 });
    render(<DraftSender />);
    expect(posts()).toHaveLength(0);
    online.mockReturnValue(true);
    fireEvent(window, new Event("online"));
    await waitFor(() => expect(allDrafts()).toEqual({}));
    expect(posts()).toHaveLength(1);
    online.mockRestore();
  });

  it("points to words that need a decision, except on their own page", async () => {
    mocks.path = "/finance";
    writeDraft("task:t1", { fields: { title: "Call" }, at: 1, stuck: true });
    const view = render(<DraftSender />);
    expect(await screen.findByRole("link", { name: "Open the task" })).toHaveAttribute("href", "/tasks/t1");
    mocks.path = "/tasks/t1";
    view.rerender(<DraftSender />);
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
    expect(posts()).toHaveLength(0);
  });
});
