import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { financeNavigation, financeSection, isMainItemActive, mainNavigation, moreNavigation, parentPage } from "./app-navigation";

const active = (pathname: string) => mainNavigation.filter((item) => isMainItemActive(pathname, item)).map((item) => item.label);

describe("the menu", () => {
  it("has the five places that fit across a phone", () => {
    expect(mainNavigation.map((item) => item.label)).toEqual(["Today", "Projects", "Tasks", "Notes", "Finance"]);
  });

  it("only leads to pages that exist", () => {
    for (const { href } of [...mainNavigation, ...financeNavigation, ...moreNavigation]) {
      const folder = join(process.cwd(), "app/(app)", href);
      expect(existsSync(join(folder, "page.tsx")) || existsSync(join(folder, "[[...id]]/page.tsx")), href).toBe(true);
    }
  });

  it.each([
    ["/today", "Today"], ["/projects/p1", "Projects"], ["/tasks", "Tasks"], ["/notes/new", "Notes"],
    ["/finance", "Finance"], ["/transactions", "Finance"], ["/investments/a1", "Finance"], ["/loans", "Finance"],
    ["/reports", "Finance"], ["/more", "Finance"], ["/goals", "Finance"], ["/import", "Finance"], ["/settings/accounts", "Finance"], ["/add/catch-up", "Finance"],
  ])("marks one place for %s", (pathname, label) => {
    expect(active(pathname)).toEqual([label]);
  });

  it("shows where in Finance a page is", () => {
    expect(financeSection("/investments/bonds")).toBe("/investments");
    expect(financeSection("/settings/categories")).toBe("/more");
    expect(financeSection("/tasks")).toBeNull();
  });

  it("offers a way back only from inside a list", () => {
    expect(parentPage("/projects/p1")).toEqual({ href: "/projects", label: "Projects" });
    expect(parentPage("/projects")).toBeNull();
    expect(parentPage("/investments/a1")).toBeNull();
  });
});
