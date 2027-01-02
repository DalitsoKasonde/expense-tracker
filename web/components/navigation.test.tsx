import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BottomNav } from "./bottom-nav";
import { SectionTabs } from "./section-tabs";
import { SidebarNav } from "./sidebar-nav";
import MorePage from "@/app/(app)/more/page";
import { SettingsNav } from "./settings-nav";

const mocks = vi.hoisted(() => ({
  path: "/transactions",
  signOut: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.path,
  useRouter: () => ({ refresh: mocks.refresh }),
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({ data: { user: { name: "Expenses User", email: "user@example.com" } } }),
}));
vi.mock("@/lib/browser-auth", () => ({ signOutEverywhere: mocks.signOut }));
vi.mock("./add-entry-dialog", () => ({ AddEntryDialog: () => null }));

describe("Expenses navigation", () => {
  beforeEach(() => {
    mocks.path = "/transactions";
    mocks.signOut.mockClear();
  });

  it("marks the current place on a phone and opens Add from anywhere", () => {
    render(<BottomNav />);
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Today", "Projects", "Tasks", "Notes", "Money"]);
    expect(screen.getByRole("link", { name: "Money" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Add" })).toBeInTheDocument();
  });

  it("opens Money in the sidebar on the page being read, and signs out safely", () => {
    render(<SidebarNav />);
    expect(screen.getByRole("img", { name: "Inscribed" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Activity" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Money" })).not.toHaveAttribute("aria-current");
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it.each([["Week", "/week"], ["Calendar", "/calendar"], ["Goals", "/vision"], ["Habits", "/habits"]])("reaches %s from the top of Today on a phone", (name, path) => {
    mocks.path = path;
    render(<><BottomNav /><SectionTabs /></>);
    expect(screen.getByRole("link", { name })).toHaveAttribute("aria-current", "page");
    for (const link of screen.getAllByRole("link", { name: "Today" })) expect(link).not.toHaveAttribute("aria-current", "page");
  });

  it("keeps the pages used less behind More", () => {
    mocks.path = "/today";
    render(<SectionTabs />);
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Today", "Week", "Calendar", "Goals"]);
    fireEvent.click(screen.getByRole("button", { name: "More pages" }));
    expect(screen.getByRole("link", { name: "Ask AI" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "News" })).toBeInTheDocument();
  });

  it("brings the open page's tab into view when the row is wider than the phone", () => {
    mocks.path = "/habits";
    const box = (left: number, width: number) => ({ left, width }) as DOMRect;
    const measured = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      return this.tagName === "NAV" ? box(0, 320) : box(this.getAttribute("aria-current") ? 303 : 0, 62);
    });
    render(<SectionTabs />);
    expect(screen.getByRole("navigation", { name: "Your day" }).scrollLeft).toBe(174);
    // Already in view, it stays put: moving would only hide the others.
    measured.mockImplementation(function (this: Element) { return this.tagName === "NAV" ? box(0, 320) : box(100, 62); });
    mocks.path = "/week";
    render(<SectionTabs />);
    expect(screen.getAllByRole("navigation", { name: "Your day" })[1].scrollLeft).toBe(0);
    measured.mockRestore();
  });

  it("keeps the money pages out of the sidebar until Money is open", () => {
    mocks.path = "/tasks";
    render(<><SidebarNav /><SectionTabs /></>);
    expect(screen.queryByRole("link", { name: "Activity" })).not.toBeInTheDocument();
  });

  it("keeps every money page reachable on a phone", () => {
    render(<><SectionTabs /><MorePage /></>);
    for (const destination of ["Overview", "Activity", "Bills", "Portfolio", "Loans", "Reports", "More", /Savings goals/, /Imports/, /Settings/]) {
      expect(screen.getByRole("link", { name: destination })).toBeInTheDocument();
    }
  });

  it("makes every settings section discoverable in the mobile tab scroller", () => {
    mocks.path = "/settings/accounts";
    render(<SettingsNav />);

    expect(screen.getByRole("navigation", { name: "Settings sections" })).toHaveClass("overflow-x-auto", "settingsTabScroller");
    expect(screen.getByText("Swipe sideways for more settings")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Categories" })).toHaveAttribute("href", "/settings/categories");
    expect(screen.getByRole("link", { name: "Import" })).toHaveAttribute("href", "/settings/imports");
  });
});
