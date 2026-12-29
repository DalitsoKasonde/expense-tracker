import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import GoalsPage from "@/app/(app)/vision/page";
import { ApiRequestError } from "@/lib/api-error";
import { setDeviceUser } from "@/lib/device-user";
import type { Goal } from "@/lib/planning";
import { installTestStorage } from "@/lib/test-storage";
import { GoalEditor } from "./goal-editor";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn(), push: vi.fn(), replace: vi.fn(), kept: {} as Record<string, unknown>, forgotten: vi.fn(), shrink: vi.fn() }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "me" } }, status: "authenticated" }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push, replace: mocks.replace }) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));
vi.mock("@/lib/offline-db", () => ({ getCachedData: async (_: string, path: string) => mocks.kept[path] ?? null, deleteCachedData: mocks.forgotten }));
vi.mock("@/lib/shrink-photo", async (original) => ({ ...await original<object>(), shrinkPhoto: mocks.shrink }));

const goal = (id: string, extra: Partial<Goal> = {}): Goal => ({ id, name: id, reason: "", photoId: null, reachedAt: null, nextStepId: null, nextStep: null, stepCount: 0, doneStepCount: 0, updatedAt: "2026-12-29T12:32:00Z", ...extra });
type Call = { method?: string; body?: Record<string, unknown> };
const writes = () => mocks.apiCall.mock.calls.filter(([, call]) => call?.method).map(([path, call]) => [call.method, path, call.body]);
const picture = new File(["raw"], "beach.jpg", { type: "image/jpeg" });
const choose = (at = 0) => fireEvent.change(screen.getAllByTestId("photo-file")[at], { target: { files: [picture] } });

let goals: Goal[];
let refuse: (path: string, call: Call) => Error | null;
beforeEach(() => {
  installTestStorage();
  setDeviceUser("me");
  goals = [];
  refuse = () => null;
  mocks.kept = {};
  mocks.push.mockReset();
  mocks.forgotten.mockReset();
  mocks.shrink.mockReset().mockResolvedValue("c21hbGw=");
  mocks.apiCall.mockReset().mockImplementation(async (path: string, call: Call = {}) => {
    const no = refuse(path, call);
    if (no) throw no;
    if (path.startsWith("/v1/photos/")) return { id: "p", data: "ZnJlc2g=" };
    if (path === "/v1/goals") return call.method ? { ...goal("made"), steps: [] } : { goals };
    return { ...goals[0], steps: [], ...(call.method === "PATCH" ? call.body : {}) };
  });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); };
});

describe("the vision board", () => {
  it("opens one goal at a time, and keeps those reached apart", async () => {
    goals = [goal("Ocean"), goal("Garden"), goal("Degree", { reachedAt: "2026-01-02T10:00:00Z" })];
    render(<GoalsPage />);
    const tile = async (name: string) => (await screen.findByRole("button", { name: `Show ${name}` })).closest("li");
    expect(await tile("Ocean")).toHaveClass("is-open");
    fireEvent.click(screen.getByRole("button", { name: "Show Garden" }));
    expect(await tile("Garden")).toHaveClass("is-open");
    expect(await tile("Ocean")).not.toHaveClass("is-open");
    expect(screen.queryByRole("button", { name: "Show Degree" })).not.toBeInTheDocument();
    expect(screen.getByText("Reached", { selector: "span" })).toBeInTheDocument();
  });

  it("ticks the next step from the board", async () => {
    goals = [goal("Ocean", { nextStepId: "s1", nextStep: "Choose the week", stepCount: 2 })];
    render(<GoalsPage />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /Choose the week/ }));
    await waitFor(() => expect(writes()).toEqual([["PATCH", "/v1/goal-steps/s1", { done: true }]]));
  });

  it("shows the copy of a photo kept on the device without asking for it again", async () => {
    goals = [goal("Ocean", { photoId: "here" }), goal("Garden", { photoId: "away" })];
    mocks.kept["/v1/photos/here"] = { data: { data: "a2VwdA==" } };
    const { container } = render(<GoalsPage />);
    await waitFor(() => expect([...container.querySelectorAll<HTMLElement>(".goalPhoto")].map((photo) => photo.style.backgroundImage)).toEqual([
      'url("data:image/jpeg;base64,a2VwdA==")', 'url("data:image/jpeg;base64,ZnJlc2g=")',
    ]));
    expect(mocks.apiCall.mock.calls.map(([path]) => path)).not.toContain("/v1/photos/here");
  });

  it("keeps a goal once when its photo could not be sent, and tries only the photo again", async () => {
    render(<GoalsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Add a goal" }));
    fireEvent.change(screen.getByLabelText("Goal"), { target: { value: "Ocean" } });
    choose();
    expect(await screen.findByText("beach.jpg")).toBeInTheDocument();
    refuse = (path, call) => (call.method && path.endsWith("/photo") ? new Error("unreachable") : null);
    fireEvent.click(screen.getByRole("button", { name: "Save goal" }));
    expect(await screen.findByText(/Your goal is saved, but not its photo/)).toBeInTheDocument();
    expect(screen.getByLabelText("Goal")).toBeDisabled();
    expect(mocks.push).not.toHaveBeenCalled();
    refuse = () => null;
    fireEvent.click(screen.getByRole("button", { name: "Try the photo again" }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/vision/made"));
    expect(writes().map(([, path]) => path)).toEqual(["/v1/goals", "/v1/goals/made/photo", "/v1/goals/made/photo"]);
  });
});

describe("a goal", () => {
  it("changes and removes its photo, and forgets the old copy", async () => {
    goals = [goal("g1", { photoId: "old" })];
    render(<GoalEditor id="g1" />);
    await screen.findByRole("button", { name: "Change photo" });
    choose();
    await waitFor(() => expect(writes()).toEqual([["POST", "/v1/goals/g1/photo", { data: "c21hbGw=" }]]));
    await waitFor(() => expect(mocks.forgotten).toHaveBeenCalledWith("me", "/v1/photos/old"));
    fireEvent.click(await screen.findByRole("button", { name: "Remove photo" }));
    await waitFor(() => expect(writes()[1]).toEqual(["DELETE", "/v1/goals/g1/photo", undefined]));
  });

  it("asks before replacing words written on another device", async () => {
    goals = [goal("g1", { name: "Ocean" })];
    render(<GoalEditor id="g1" />);
    const name = await screen.findByLabelText("Goal");
    refuse = (_, call) => (call.body?.name ? new ApiRequestError("this goal was changed somewhere else", 409) : null);
    goals = [goal("g1", { name: "The coast" })];
    fireEvent.change(name, { target: { value: "The sea" } });
    await act(async () => { fireEvent.blur(name); });
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("The coast");
    expect(writes()[0]).toEqual(["PATCH", "/v1/goals/g1", { name: "The sea", typedOver: { name: "Ocean" } }]);
    fireEvent.click(screen.getByRole("button", { name: "Use the other one" }));
    expect(screen.getByLabelText("Goal")).toHaveValue("The coast");
  });
});
