import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "@/lib/api-error";
import { setDeviceUser } from "@/lib/device-user";
import { allDrafts, readDraft, writeDraft } from "@/lib/plan-drafts";
import type { Note } from "@/lib/planning";
import { installTestStorage } from "@/lib/test-storage";
import { NoteEditor } from "./note-editor";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "me" } }, status: "authenticated" }) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));

type Call = { method?: string; body?: Record<string, unknown>; headers?: Record<string, string> };

/** A server with one table, that can lose its answers or be out of reach. */
function server(notes: Record<string, Note> = {}) {
  const state = { notes, reach: "yes" as "yes" | "no" | "answer lost", keys: {} as Record<string, string>, writes: [] as Call[] };
  mocks.apiCall.mockImplementation(async (path: string, call: Call = {}) => {
    if (path.startsWith("/v1/projects")) return { projects: [] };
    if (state.reach === "no") throw new Error("unreachable");
    const answer = handle(path, call);
    if (state.reach === "answer lost" && call.method) throw new Error("unreachable");
    return structuredClone(answer);
  });
  function handle(path: string, { method, body = {}, headers }: Call) {
    const id = path.split("/")[3];
    if (method) state.writes.push({ method, body, headers });
    if (method === "POST") {
      const key = headers!["X-Idempotency-Key"];
      state.keys[key] ??= `n${Object.keys(notes).length + 1}`;
      return (notes[state.keys[key]] ??= note(state.keys[key], String(body.title), String(body.body)));
    }
    const found = notes[id];
    if (!found) throw new ApiRequestError("this no longer exists", 404);
    if (method === "PATCH") {
      const edits = "title" in body || "body" in body;
      if (edits && body.version !== found.version) throw new ApiRequestError("this note was changed somewhere else", 409);
      const { version, ...fields } = body;
      Object.assign(found, fields, edits ? { version: Number(version) + 1 } : {});
    }
    return found;
  }
  return state;
}
const note = (id: string, title: string, body: string, version = 1): Note => ({ id, title, body, version, pinned: false, projectId: null, projectName: null, updatedAt: "2026-12-29T12:32:00Z" });
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const pass = () => act(async () => { await vi.advanceTimersByTimeAsync(800); });

describe("the note editor", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    installTestStorage();
    setDeviceUser("me");
    mocks.apiCall.mockReset();
  });
  afterEach(() => vi.useRealTimers());

  const open = async (id: string | null = "n1") => {
    const onCreated = vi.fn();
    const view = render(<NoteEditor id={id} newKey="k1" onCreated={onCreated} onDeleted={() => {}} />);
    await screen.findByLabelText("Note");
    return { ...view, onCreated };
  };

  it("saves what is typed, each time over the version the last save made", async () => {
    const api = server({ n1: note("n1", "Clinic", "One") });
    await open();
    type("Note", "One two");
    await pass();
    type("Note", "One two three");
    await pass();
    expect(api.notes.n1).toMatchObject({ body: "One two three", version: 3 });
    expect(screen.getByRole("status")).toHaveTextContent(/^Saved/);
    expect(readDraft("note:n1")).toBeNull();
  });

  it("makes one note of a new one, though the first answer is lost and more is typed", async () => {
    const api = server();
    const { onCreated } = await open(null);
    api.reach = "answer lost";
    type("Note", "Gown");
    await pass();
    expect(onCreated).not.toHaveBeenCalled();
    expect(readDraft("note:new:k1")?.fields).toEqual({ body: "Gown" });
    api.reach = "yes";
    type("Note", "Gown and hood");
    await pass();
    expect(Object.values(api.notes)).toHaveLength(1);
    expect(api.notes.n1.body).toBe("Gown and hood");
    expect(onCreated).toHaveBeenCalledWith("n1");
    expect(readDraft("note:new:k1")).toBeNull();
  });

  it("does not take a save whose answer was lost for another device", async () => {
    const api = server({ n1: note("n1", "Clinic", "One") });
    await open();
    api.reach = "answer lost";
    type("Note", "One two");
    await pass();
    api.reach = "yes";
    type("Note", "One two three");
    await pass();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(api.notes.n1.body).toBe("One two three");
  });

  it("keeps the words on the device while the server is out of reach, and picks them up again", async () => {
    const api = server({ n1: note("n1", "Clinic", "One") });
    const { unmount } = await open();
    api.reach = "no";
    type("Note", "Written on the bus");
    await pass();
    expect(screen.getByRole("alert")).toHaveTextContent(/Kept on this device/);
    unmount();
    api.reach = "yes";
    await open();
    await pass();
    expect(api.notes.n1.body).toBe("Written on the bus");
    expect(readDraft("note:n1")).toBeNull();
  });

  it("asks before replacing words kept from before another device's edit", async () => {
    const api = server({ n1: note("n1", "Clinic", "From the laptop", 5) });
    writeDraft("note:n1", { fields: { body: "From the bus" }, version: 4, at: 1 });
    await open();
    await pass();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("From the laptop");
    expect(api.notes.n1.body).toBe("From the laptop");
  });

  describe("when another device saved first", () => {
    async function conflict() {
      const api = server({ n1: note("n1", "Clinic", "One") });
      await open();
      Object.assign(api.notes.n1, { body: "Theirs", version: 2 });
      type("Note", "Mine");
      await pass();
      expect(screen.getByRole("alertdialog")).toBeInTheDocument();
      // Still typing changes nothing on the server until something is chosen.
      type("Note", "Mine too");
      await pass();
      expect(api.notes.n1.body).toBe("Theirs");
      return api;
    }
    const choose = async (name: string) => { fireEvent.click(screen.getByRole("button", { name })); await pass(); };

    it("keeps both", async () => {
      const api = await conflict();
      await choose("Keep both");
      expect(Object.values(api.notes).map((item) => item.body).sort()).toEqual(["Mine too", "Theirs"]);
      expect(screen.getByLabelText("Note")).toHaveValue("Theirs");
      expect(readDraft("note:n1")).toBeNull();
    });
    it("uses this one", async () => {
      const api = await conflict();
      await choose("Use this device's");
      await waitFor(() => expect(api.notes.n1.body).toBe("Mine too"));
      expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    });
    it("uses the other one", async () => {
      const api = await conflict();
      await choose("Use the other one");
      expect(screen.getByLabelText("Note")).toHaveValue("Theirs");
      type("Note", "Theirs, continued");
      await pass();
      expect(api.notes.n1.body).toBe("Theirs, continued");
    });
  });

  it("pins without disturbing what is being typed", async () => {
    const api = server({ n1: note("n1", "Clinic", "One") });
    await open();
    type("Note", "Half a sen");
    fireEvent.click(screen.getByRole("button", { name: "Pin this note" }));
    await pass();
    expect(api.notes.n1).toMatchObject({ pinned: true, body: "Half a sen" });
    expect(screen.getByLabelText("Note")).toHaveValue("Half a sen");
  });

  it("does not pull someone back to a new note they left while it was saving", async () => {
    const api = server();
    const { onCreated, unmount } = await open(null);
    type("Note", "On my way out");
    unmount();
    await pass();
    expect(api.notes.n1.body).toBe("On my way out");
    expect(onCreated).not.toHaveBeenCalled();
    expect(readDraft("note:new:k1")).toBeNull();
  });

  it("does not give the page the note's address once a link elsewhere is followed", async () => {
    server();
    const { onCreated } = await open(null);
    const link = document.body.appendChild(document.createElement("a"));
    link.href = "#tasks";
    type("Note", "On my way out");
    fireEvent.click(link);
    await pass();
    link.remove();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("keeps the later words under the note's name when only its first save gets through", async () => {
    const api = server();
    await open(null);
    api.reach = "answer lost";
    type("Note", "Gown");
    await pass();
    api.reach = "yes";
    const answer = mocks.apiCall.getMockImplementation()!;
    mocks.apiCall.mockImplementation((path: string, call?: Call) => (call?.method === "PATCH" ? Promise.reject(new Error("unreachable")) : answer(path, call)));
    type("Note", "Gown and hood");
    await pass();
    expect(readDraft("note:n1")).toMatchObject({ fields: { body: "Gown and hood" }, version: 1 });
    expect(readDraft("note:new:k1")).toBeNull();
  });

  it("saves under another key when a new note's own is taken", async () => {
    const api = server();
    const answer = mocks.apiCall.getMockImplementation()!;
    mocks.apiCall.mockImplementation((path: string, call?: Call) => (call?.headers?.["X-Idempotency-Key"] === "k1" ? Promise.reject(new ApiRequestError("this was already saved, before you changed it", 409)) : answer(path, call)));
    const { onCreated } = await open(null);
    type("Note", "Gown");
    await pass();
    expect(api.notes.n1.body).toBe("Gown");
    expect(onCreated).toHaveBeenCalledWith("n1");
    expect(allDrafts()).toEqual({});
  });

  it("keeps both, once, though the first answer is lost and more is typed", async () => {
    const api = server({ n1: note("n1", "Clinic", "One") });
    await open();
    Object.assign(api.notes.n1, { body: "Theirs", version: 2 });
    type("Note", "Mine");
    await pass();
    api.reach = "answer lost";
    fireEvent.click(screen.getByRole("button", { name: "Keep both" }));
    await pass();
    api.reach = "yes";
    type("Note", "Mine too");
    fireEvent.click(screen.getByRole("button", { name: "Keep both" }));
    await pass();
    expect(Object.values(api.notes).map((item) => item.body).sort()).toEqual(["Mine too", "Theirs"]);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("can keep both after the project it was filed under is gone", async () => {
    const api = server({ n1: note("n1", "Clinic", "One") });
    await open();
    Object.assign(api.notes.n1, { body: "Theirs", version: 2 });
    type("Note", "Mine");
    await pass();
    const answer = mocks.apiCall.getMockImplementation()!;
    mocks.apiCall.mockImplementation((path: string, call?: Call) => (call?.method === "POST" ? Promise.reject(new ApiRequestError("that project no longer exists", 400)) : answer(path, call)));
    fireEvent.click(screen.getByRole("button", { name: "Keep both" }));
    await pass();
    mocks.apiCall.mockImplementation(answer);
    type("Note", "Mine, elsewhere");
    fireEvent.click(screen.getByRole("button", { name: "Keep both" }));
    await pass();
    // Asked afresh, not with the words and project that were refused.
    expect(api.writes.filter(({ method }) => method === "POST").map(({ body }) => body!.body)).toEqual(["Mine, elsewhere"]);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });

  it("writes nothing down for the next person on the device", async () => {
    const api = server({ n1: note("n1", "Clinic", "One") });
    await open();
    api.reach = "no";
    setDeviceUser("other");
    type("Note", "Mine");
    await pass();
    expect(allDrafts()).toEqual({});
  });

  it("does not save a new note that was typed and rubbed out", async () => {
    const api = server();
    await open(null);
    type("Note", "x");
    type("Note", "");
    await pass();
    expect(api.writes).toEqual([]);
    expect(readDraft("note:new:k1")).toBeNull();
  });
});
