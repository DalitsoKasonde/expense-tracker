import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { financeNavigation, financeSection, isMainItemActive, mainNavigation, moreNavigation, parentPage, sidebarNavigation } from "./app-navigation";

const active = (pathname: string) => mainNavigation.filter((item) => isMainItemActive(pathname, item)).map((item) => item.label);

describe("the menu", () => {
  it("has the five places that fit across a phone", () => {
    expect(mainNavigation.map((item) => item.label)).toEqual(["Today", "Projects", "Tasks", "Notes", "Money"]);
  });

  it("lists the pages of the day beside Today where there is room", () => {
    expect(sidebarNavigation.map((item) => item.label)).toEqual(["Today", "Week", "Calendar", "Goals", "Habits", "Ask AI", "News", "Projects", "Tasks", "Notes", "Money"]);
  });

  it("only leads to pages that exist", () => {
    for (const { href } of [...sidebarNavigation, ...financeNavigation, ...moreNavigation]) {
      const folder = join(process.cwd(), "app/(app)", href);
      expect(existsSync(join(folder, "page.tsx")) || existsSync(join(folder, "[[...id]]/page.tsx")), href).toBe(true);
    }
  });

  it.each([
    ["/today", "Today"], ["/projects/p1", "Projects"], ["/tasks", "Tasks"], ["/notes/new", "Notes"],
    ["/finance", "Money"], ["/transactions", "Money"], ["/investments/a1", "Money"], ["/loans", "Money"],
    ["/reports", "Money"], ["/more", "Money"], ["/goals", "Money"], ["/import", "Money"], ["/settings/accounts", "Money"], ["/add/catch-up", "Money"],
  ])("marks one place for %s", (pathname, label) => {
    expect(active(pathname)).toEqual([label]);
  });

  it("shows where in Money a page is", () => {
    expect(financeSection("/investments/bonds")).toBe("/investments");
    expect(financeSection("/settings/categories")).toBe("/more");
    expect(financeSection("/tasks")).toBeNull();
  });

  it("offers a way back only from inside a list", () => {
    expect(parentPage("/projects/p1")).toEqual({ href: "/projects", label: "Projects" });
    expect(parentPage("/vision/g1")).toEqual({ href: "/vision", label: "Goals" });
    expect(parentPage("/projects")).toBeNull();
    expect(parentPage("/investments/a1")).toBeNull();
  });
});
