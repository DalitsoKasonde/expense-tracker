import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "./api-error";
import { setDeviceUser } from "./device-user";
import { allDrafts, holdDraft, letGoOfDrafts, readDraft, writeDraft, type Draft } from "./plan-drafts";
import { hasDraftsToSend, sendDrafts } from "./send-drafts";
import { installTestStorage } from "./test-storage";

type Options = { method?: string; body?: Record<string, unknown>; headers?: Record<string, string> };
const call = vi.fn<(path: string, options?: Options) => Promise<unknown>>();
const send = () => sendDrafts(call as unknown as Parameters<typeof sendDrafts>[0], "me", 100_000);
const draft = (extra: Partial<Draft> = {}): Draft => ({ fields: { body: "Mine" }, at: 1, ...extra });
const refuse = (status: number) => new ApiRequestError("no", status);

describe("sending what was typed and left", () => {
  beforeEach(() => {
    installTestStorage();
    setDeviceUser("me");
    call.mockReset();
  });

  it("saves edits of notes and tasks from the version or words they were typed over", async () => {
    writeDraft("note:n1", draft({ version: 3 }));
    writeDraft("task:t1", draft({ fields: { title: "Call" }, base: { title: "Cal" } }));
    call.mockResolvedValue({});
    expect(await send()).toBe(true);
    expect(call.mock.calls.map(([path, options]) => [path, options?.body])).toEqual([
      ["/v1/notes/n1", { body: "Mine", version: 3 }], ["/v1/tasks/t1", { title: "Call", typedOver: { title: "Cal" } }],
    ]);
    expect(allDrafts()).toEqual({});
  });

  it("saves the words of a goal, and drops them when it is gone", async () => {
    const words = draft({ fields: { reason: "Quiet" }, base: { reason: "" } });
    writeDraft("goal:g1", words);
    call.mockResolvedValueOnce({}).mockRejectedValue(refuse(404));
    await send();
    expect(call.mock.calls[0]).toEqual(["/v1/goals/g1", { method: "PATCH", body: { reason: "Quiet", typedOver: { reason: "" } } }]);
    writeDraft("goal:g1", words);
    await send();
    expect(allDrafts()).toEqual({});
  });

  it("never drops the words about a week, which nobody can have deleted", async () => {
    writeDraft("week:2026-12-28", draft({ fields: { review: "Slept well" }, base: { review: "" } }));
    call.mockRejectedValue(refuse(404));
    await send();
    expect(allDrafts()["week:2026-12-28"]).toMatchObject({ fields: { review: "Slept well" }, stuck: true });
  });

  it("keeps two unsent new notes apart, each under its own key", async () => {
    writeDraft("note:new:a", draft({ fields: { body: "One" }, projectId: "p" }));
    writeDraft("note:new:b", draft({ fields: { title: "Two" } }));
    call.mockImplementation(async (_, options) => ({ id: "x", ...options!.body }));
    await send();
    expect(call.mock.calls.map(([, options]) => [options?.headers?.["X-Idempotency-Key"], options?.body])).toEqual([
      ["a", { title: "", body: "One", projectId: "p" }], ["b", { title: "Two", body: "", projectId: "" }],
    ]);
    expect(allDrafts()).toEqual({});
  });

  it("repeats a new note's first save word for word, then adds what came after", async () => {
    writeDraft("note:new:a", draft({ fields: { body: "One two" }, first: { title: "", body: "One", projectId: "" }, projectId: "p" }));
    call.mockResolvedValue({ id: "n1", title: "", body: "One", version: 1 });
    await send();
    expect(call.mock.calls.map(([path, options]) => [options?.method, path, options?.body])).toEqual([
      ["POST", "/v1/notes", { title: "", body: "One", projectId: "" }],
      ["PATCH", "/v1/notes/n1", { projectId: "p" }],
      ["PATCH", "/v1/notes/n1", { title: "", body: "One two", version: 1 }],
    ]);
    expect(allDrafts()).toEqual({});
  });

  it("files a new note under work, and moves one whose area was changed after its first save", async () => {
    writeDraft("note:new:a", draft({ fields: { body: "One" }, area: "work" }));
    writeDraft("note:new:b", draft({ fields: { body: "Two" }, first: { title: "", body: "Two", projectId: "" }, area: "work" }));
    call.mockImplementation(async (_, options) => ({ id: "n1", title: "", body: options?.body?.body, version: 1 }));
    await send();
    const sent = call.mock.calls.map(([path, options]) => [options?.method, path, options?.body]);
    expect(sent).toContainEqual(["POST", "/v1/notes", { title: "", body: "One", projectId: "", area: "work" }]);
    expect(sent).toContainEqual(["POST", "/v1/notes", { title: "", body: "Two", projectId: "" }]);
    expect(sent).toContainEqual(["PATCH", "/v1/notes/n1", { projectId: "", area: "work" }]);
  });

  it("leaves another device's words alone, and leaves the choice to the person", async () => {
    writeDraft("note:n1", draft({ version: 3 }));
    call.mockImplementation(async (_, options) => { if (options?.method) throw refuse(409); return { body: "Theirs" }; });
    await send();
    expect(readDraft("note:n1")).toMatchObject({ fields: { body: "Mine" }, stuck: true });
    expect(hasDraftsToSend()).toBe(false);
  });

  it("lets go of words that had been saved after all", async () => {
    writeDraft("note:n1", draft({ version: 3 }));
    call.mockImplementation(async (_, options) => { if (options?.method) throw refuse(409); return { body: "Mine" }; });
    await send();
    expect(allDrafts()).toEqual({});
  });

  it("keeps a note's words as a new note when it was deleted elsewhere, and drops a deleted task's", async () => {
    writeDraft("note:n1", draft({ version: 3 }));
    writeDraft("task:t1", draft({ fields: { title: "Call" } }));
    call.mockRejectedValue(refuse(404));
    await send();
    const [[id, kept], ...others] = Object.entries(allDrafts());
    expect([kept, others]).toEqual([draft(), []]);
    // Another device may be keeping its own words from the same note.
    expect(id).toMatch(/^note:new:(?!n1$)/);
  });

  it("keeps everything while the server is out of reach, and asks it once", async () => {
    writeDraft("note:n1", draft());
    writeDraft("note:n2", draft());
    call.mockRejectedValue(new Error("unreachable"));
    expect(await send()).toBe(false);
    expect(call).toHaveBeenCalledTimes(1);
    expect(Object.keys(allDrafts())).toEqual(["note:n1", "note:n2"]);
  });

  it("leaves alone what is open, and what was typed a moment ago", async () => {
    const editor = {};
    writeDraft("note:n1", draft());
    writeDraft("note:n2", draft({ at: 99_000 }));
    holdDraft("note:n1", editor);
    await send();
    expect(call).not.toHaveBeenCalled();
    letGoOfDrafts(editor);
    call.mockResolvedValue({});
    await send();
    expect(Object.keys(allDrafts())).toEqual(["note:n2"]);
  });

  it("never saves one person's words to another's account", async () => {
    writeDraft("note:n1", draft());
    setDeviceUser("other");
    writeDraft("note:n2", draft());
    expect(await send()).toBe(false);
    expect(call).not.toHaveBeenCalled();

    // Nor when the device changes hands while one is being sent.
    setDeviceUser("me");
    writeDraft("note:n3", draft());
    call.mockImplementation(async () => { setDeviceUser("other"); throw refuse(404); });
    await send();
    expect(call).toHaveBeenCalledTimes(1);
    expect(Object.keys(allDrafts())).toEqual(["note:n2"]);
    setDeviceUser("me");
    expect(Object.keys(allDrafts())).toEqual(["note:n1", "note:n3"]);
  });

  it("gives a new note another key when its own turns out to be taken", async () => {
    writeDraft("note:new:a", draft({ first: { title: "", body: "Mine", projectId: "p" } }));
    call.mockRejectedValue(refuse(409));
    await send();
    const [[id, kept]] = Object.entries(allDrafts());
    expect(id).not.toBe("note:new:a");
    expect(kept).toEqual({ fields: { title: "", body: "Mine" }, projectId: "p", at: 1 });
  });

  it("does not cross out words typed while it was sending", async () => {
    writeDraft("note:n1", draft());
    call.mockImplementation(async () => { writeDraft("note:n1", draft({ fields: { body: "Mine, more" }, at: 2 })); return {}; });
    await send();
    expect(readDraft("note:n1")?.fields).toEqual({ body: "Mine, more" });
  });
});
