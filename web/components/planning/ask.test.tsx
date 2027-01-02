import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AskPage from "@/app/(app)/ask/page";
import { setDeviceUser } from "@/lib/device-user";
import { planningDate } from "@/lib/planning";
import { installTestStorage } from "@/lib/test-storage";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn(), query: "" }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "me" } }, status: "authenticated" }) }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams(mocks.query) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));

const box = () => screen.findByLabelText<HTMLTextAreaElement>("Your question");
const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});

beforeEach(() => {
  installTestStorage();
  setDeviceUser("me");
  mocks.query = "";
  writeText.mockClear();
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  mocks.apiCall.mockReset().mockImplementation(async (path: string) => {
    if (path.startsWith("/v1/today")) return { date: planningDate(), focus: [{ id: "a", title: "Invoice", status: "todo" }], overdue: [], dueToday: [], earlier: [] };
    if (path === "/v1/projects") return { projects: [{ id: "p1", name: "Clinic", status: "active" }] };
    if (path === "/v1/projects/p1") return { id: "p1", name: "Clinic", description: "New site", dueDate: null };
    if (path.startsWith("/v1/tasks")) return { tasks: [{ id: "b", title: "Logo", status: "done" }] };
    throw new Error("unreachable");
  });
});

describe("Ask AI", () => {
  it("opens the chosen app with the words in the box, changed or not, and remembers the app", async () => {
    const view = render(<AskPage />);
    expect((await box()).value).toContain("Invoice");
    fireEvent.change(await box(), { target: { value: "Only this" } });
    fireEvent.click(screen.getByRole("button", { name: "Claude" }));
    expect(screen.getByRole("link", { name: "Open in Claude" })).toHaveAttribute("href", "https://claude.ai/new?q=Only%20this");
    expect(screen.getByText(/Everything in the box goes to Claude/)).toBeInTheDocument();
    // Words about one thing are not carried into a question about another.
    fireEvent.click(screen.getByRole("button", { name: "Explain something" }));
    expect((await box()).value).toContain("Explain this to me");
    view.unmount();
    render(<AskPage />);
    expect(await screen.findByRole("link", { name: "Open in Claude" })).toBeInTheDocument();
  });

  it("copies the words for an app that cannot be given them", async () => {
    render(<AskPage />);
    await box();
    fireEvent.click(screen.getByRole("button", { name: "Gemini" }));
    fireEvent.click(screen.getByRole("link", { name: "Copy and open Gemini" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining("Invoice")));
    expect(await screen.findByText("Copied. Paste it into Gemini.")).toBeInTheDocument();
  });

  it("starts from the project it was opened from", async () => {
    mocks.query = "topic=project&project=p1";
    render(<AskPage />);
    await waitFor(async () => expect((await box()).value).toContain("Clinic"));
    expect((await box()).value).toContain("- Logo: done");
  });

  it("says so when what belongs in the question cannot be loaded", async () => {
    render(<AskPage />);
    await box();
    fireEvent.click(screen.getByRole("button", { name: "Review my budget" }));
    expect(await screen.findByText(/could not be loaded/)).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Open in/ })).not.toBeInTheDocument();
  });
});
