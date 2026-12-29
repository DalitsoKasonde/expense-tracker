import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "@/lib/api-error";
import { setDeviceUser } from "@/lib/device-user";
import { readDraft, writeDraft } from "@/lib/plan-drafts";
import { installTestStorage } from "@/lib/test-storage";
import { TaskEditor } from "./task-editor";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "me" } }, status: "authenticated" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));

type Fields = Record<string, unknown>;
let task: Fields;
let reach: "yes" | "no" | "answer lost";
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const pass = () => act(async () => { await vi.advanceTimersByTimeAsync(800); });
const open = async () => { const view = render(<TaskEditor id="t1" />); await screen.findByLabelText("Title"); return view; };

describe("the words of a task", () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    installTestStorage();
    setDeviceUser("me");
    reach = "yes";
    task = { id: "t1", title: "Buy", details: "", status: "todo", parentId: null, projectId: null, dueDate: null, focusDate: null, subtaskCount: 0, subtasks: [], updatedAt: "2026-12-29T12:32:00Z" };
    mocks.apiCall.mockReset().mockImplementation(async (path: string, call: { method?: string; body?: Fields } = {}) => {
      if (path.startsWith("/v1/projects")) return { projects: [] };
      if (reach === "no") throw new Error("unreachable");
      if (call.method) {
        const { typedOver = {}, ...fields } = call.body as Fields & { typedOver?: Fields };
        if (Object.entries(typedOver).some(([name, value]) => task[name] !== value)) throw new ApiRequestError("this task was changed somewhere else", 409);
        Object.assign(task, fields);
        if (reach === "answer lost") throw new Error("unreachable");
      }
      return structuredClone(task);
    });
  });
  afterEach(() => vi.useRealTimers());

  it("keeps the space typed just before a pause", async () => {
    await open();
    type("Title", "Buy ");
    await pass();
    expect(screen.getByLabelText("Title")).toHaveValue("Buy ");
    type("Title", "Buy milk");
    await pass();
    expect(task.title).toBe("Buy milk");
    expect(readDraft("task:t1")).toBeNull();
  });

  it("asks before replacing another device's words with ones kept from offline", async () => {
    Object.assign(task, { title: "Buy bread" });
    writeDraft("task:t1", { fields: { title: "Buy milk" }, base: { title: "Buy" }, at: 1 });
    await open();
    await pass();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Buy bread");
    expect(screen.queryByRole("button", { name: "Keep both" })).not.toBeInTheDocument();
    expect(task.title).toBe("Buy bread");
    fireEvent.click(screen.getByRole("button", { name: "Use this device's" }));
    await pass();
    expect(task.title).toBe("Buy milk");
    expect(readDraft("task:t1")).toBeNull();
  });

  it("shows the other device's words when those are chosen", async () => {
    await open();
    Object.assign(task, { title: "Buy bread" });
    type("Title", "Buy milk");
    await pass();
    fireEvent.click(screen.getByRole("button", { name: "Use the other one" }));
    await pass();
    expect(screen.getByLabelText("Title")).toHaveValue("Buy bread");
    expect(task.title).toBe("Buy bread");
  });

  it("does not take a save whose answer was lost for another device", async () => {
    await open();
    reach = "answer lost";
    type("Title", "Buy milk");
    await pass();
    reach = "yes";
    type("Title", "Buy milk and eggs");
    await pass();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(task.title).toBe("Buy milk and eggs");
  });
});
