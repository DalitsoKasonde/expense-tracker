import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import NewsAndReadingPage from "@/app/(app)/news/page";
import { byTopic, named, siteOf, typedLink, type NewsPage, type ReadingItem } from "@/lib/news";

const mocks = vi.hoisted(() => ({ apiCall: vi.fn() }));
vi.mock("next-auth/react", () => ({ useSession: () => ({ data: { user: { id: "me" } }, status: "authenticated" }) }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => mocks.apiCall }));

const sources = [{ id: "lusaka-times", name: "Lusaka Times", topic: "Zambia" }, { id: "nasa", name: "NASA", topic: "Learning" }];
const item = (id: string, extra: Partial<ReadingItem> = {}): ReadingItem => ({ id, title: id, url: "", status: "to_read", note: "", finishedAt: null, createdAt: "2027-01-01T08:00:00Z", updatedAt: "1", ...extra });
let page: NewsPage;
let items: ReadingItem[];
const writes = () => mocks.apiCall.mock.calls.filter(([, call]) => call?.method).map(([path, call]) => [call.method, path, call.body]);

beforeEach(() => {
  page = { sources, chosen: ["nasa"], headlines: [{ source: "nasa", title: "Moon", url: "https://nasa.test/1", publishedAt: null }], failed: [] };
  items = [];
  mocks.apiCall.mockReset().mockImplementation(async (path: string, call?: { method?: string; body?: Record<string, unknown> }) => {
    if (path === "/v1/news/sources") return (page = { ...page, chosen: call!.body!.sources as string[] });
    if (call?.method) return {};
    return path === "/v1/news" ? page : { items };
  });
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); };
});

describe("News and reading", () => {
  it("shows nothing until sources are chosen, then only those", async () => {
    page = { ...page, chosen: [], headlines: [] };
    render(<NewsAndReadingPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Choose sources" }));
    fireEvent.click(screen.getByRole("switch", { name: "Lusaka Times" }));
    fireEvent.click(screen.getByRole("button", { name: "Save sources" }));
    await waitFor(() => expect(writes()).toEqual([["POST", "/v1/news/sources", { sources: ["lusaka-times"] }]]));
    await waitFor(() => expect(screen.queryByText("What would you like to follow?")).not.toBeInTheDocument());
  });

  it("opens a story on its own site, and keeps it for later once", async () => {
    page = { ...page, failed: ["Lusaka Times"] };
    render(<NewsAndReadingPage />);
    const story = await screen.findByRole("link", { name: /Moon/ });
    expect(story).toHaveAttribute("href", "https://nasa.test/1");
    expect(story).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText("Lusaka Times could not be reached just now.")).toBeInTheDocument();
    items = [item("Moon", { url: "https://nasa.test/1" })];
    fireEvent.click(screen.getByRole("button", { name: 'Read "Moon" later' }));
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    expect(writes()).toEqual([["POST", "/v1/reading", { title: "Moon", url: "https://nasa.test/1" }]]);
    expect(screen.getByRole("button", { name: "Reading list 1" })).toBeInTheDocument();
  });

  it("starts, finishes, changes and removes what is on the list", async () => {
    items = [item("Atomic Habits", { status: "reading" }), item("Copper", { url: "https://www.paper.test/1" }), item("Old", { status: "done", finishedAt: "2026-12-01T08:00:00Z", note: "Small steps" })];
    render(<NewsAndReadingPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Reading list 2" }));
    expect(within(screen.getByRole("region", { name: "Finished" })).getByText("Small steps")).toBeInTheDocument();
    expect(screen.getByText("paper.test")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: 'Start "Copper"' }));
    fireEvent.click(screen.getByRole("checkbox", { name: 'Finished "Atomic Habits"' }));
    await waitFor(() => expect(writes()).toEqual([["PATCH", "/v1/reading/Copper", { status: "reading" }], ["PATCH", "/v1/reading/Atomic Habits", { status: "done" }]]));

    fireEvent.click(screen.getByRole("button", { name: 'Change "Copper"' }));
    fireEvent.change(screen.getByLabelText("Link"), { target: { value: "paper.test/2" } });
    fireEvent.change(screen.getByLabelText("What I learned"), { target: { value: "Prices" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes()[2]).toEqual(["PATCH", "/v1/reading/Copper", { title: "Copper", url: "https://paper.test/2", status: "to_read", note: "Prices" }]));
    await waitFor(() => expect(screen.queryByLabelText("Link")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: 'Change "Copper"' }));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    fireEvent.click(within(screen.getByText("Remove this from your list?").closest("dialog")!).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(writes()[3]?.slice(0, 2)).toEqual(["DELETE", "/v1/reading/Copper"]));
  });
});

describe("the words around news", () => {
  it("reads links and names as people write them", () => {
    expect([typedLink(" example.com/a "), typedLink("http://a.test"), typedLink("")]).toEqual(["https://example.com/a", "http://a.test", ""]);
    expect([siteOf("https://www.bbc.co.uk/x"), siteOf("")]).toEqual(["bbc.co.uk", ""]);
    expect([named([]), named(["A"]), named(["A", "B"]), named(["A", "B", "C"])]).toEqual(["", "A", "A and B", "A, B and C"]);
    expect(byTopic([...sources, { id: "x", name: "X", topic: "Zambia" }]).map(({ topic, sources: some }) => [topic, some.length])).toEqual([["Zambia", 2], ["Learning", 1]]);
  });
});
