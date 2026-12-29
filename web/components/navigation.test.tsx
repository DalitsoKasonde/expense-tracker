import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BottomNav } from "./bottom-nav";
import { FinanceTabs } from "./finance-tabs";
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
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual(["Today", "Projects", "Tasks", "Notes", "Finance"]);
    expect(screen.getByRole("link", { name: "Finance" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Add" })).toBeInTheDocument();
  });

  it("opens Finance in the sidebar on the page being read, and signs out safely", () => {
    render(<SidebarNav />);
    expect(screen.getByRole("img", { name: "Inscribed" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Activity" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Finance" })).not.toHaveAttribute("aria-current");
    fireEvent.click(screen.getByRole("button", { name: "Sign out" }));
    expect(mocks.signOut).toHaveBeenCalledTimes(1);
  });

  it("keeps the money pages out of the sidebar until Finance is open", () => {
    mocks.path = "/tasks";
    render(<><SidebarNav /><FinanceTabs /></>);
    expect(screen.queryByRole("link", { name: "Activity" })).not.toBeInTheDocument();
  });

  it("keeps every money page reachable on a phone", () => {
    render(<><FinanceTabs /><MorePage /></>);
    for (const destination of ["Overview", "Activity", "Portfolio", "Loans", "Reports", "More", /Goals/, /Imports/, /Settings/]) {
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
