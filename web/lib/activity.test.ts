import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { activityPath, matchesActivity } from "./activity";
import { isPositiveEntry } from "./format-money";

describe("activity search", () => {
  it("asks the server only for what was chosen", () => {
    expect(activityPath({ query: " ", direction: "all" }, 100)).toBe("/v1/activity?limit=100");
    expect(activityPath({ query: "50% off & more", direction: "outflow", startDate: "2026-01-01", accountId: "a" }, 200))
      .toBe("/v1/activity?limit=200&q=50%25+off+%26+more&direction=outflow&from=2026-01-01&accountId=a");
  });

  it("matches entries on this device the way the server does", () => {
    const entry = { transactionDate: "2026-03-01", entryKind: "expense_living", note: "Shoprite", categoryName: "Groceries", isPending: true };
    const matches = (query: string, direction: "all" | "inflow" | "outflow" | "pending" = "all") => matchesActivity(entry, { query, direction });
    expect(matches("living expense")).toBe(true);
    expect(matches("GROCERIES shop")).toBe(true);
    expect(matches("shoprite salary")).toBe(false);
    expect(matches("", "outflow")).toBe(true);
    expect(matches("", "inflow")).toBe(false);
    expect(matches("", "pending")).toBe(true);
  });

  it("counts the same kinds as money in as the server does", () => {
    const source = readFileSync(join(process.cwd(), "../api/internal/store/activity.go"), "utf8");
    const list = /InflowEntryKinds = \[\]string\{([^}]*)\}/.exec(source)?.[1] ?? "";
    const server = [...list.matchAll(/"(\w+)"/g)].map(([, kind]) => kind);
    expect(server).toHaveLength(5);
    expect(server.filter((kind) => !isPositiveEntry(kind))).toEqual([]);
    const web = /return \[([^\]]*)\]/.exec(isPositiveEntry.toString())?.[1] ?? "";
    expect([...web.matchAll(/"(\w+)"/g)].map(([, kind]) => kind).sort()).toEqual([...server].sort());
  });
});
