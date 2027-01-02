import { describe, expect, it } from "vitest";
import { ASK_APPS, askBudget, askDay, askForecast, askLink, askProject } from "./ask-ai";
import type { Budget } from "./budgets";
import type { Forecast } from "./forecast";
import type { Task } from "./planning";

const app = (id: string) => ASK_APPS.find((one) => one.id === id)!;
const task = (title: string, extra: Partial<Task> = {}) => ({ title, status: "todo", dueDate: null, projectName: null, ...extra }) as Task;
const plan = { date: "2027-01-02", focus: [], overdue: [], dueToday: [], earlier: [] };

describe("opening an AI app", () => {
  it("puts the words in the address where the app allows it", () => {
    expect(askLink(app("claude"), " Rent & food?\nK500 ")).toEqual({ href: "https://claude.ai/new?q=Rent%20%26%20food%3F%0AK500", paste: false });
  });

  it("has words that are too long, or an app that takes none, pasted instead", () => {
    expect(askLink(app("chatgpt"), "a b ".repeat(2000))).toEqual({ href: "https://chatgpt.com/", paste: true });
    expect(askLink(app("gemini"), "Hello")).toEqual({ href: "https://gemini.google.com/app", paste: true });
  });

  it("survives half an emoji", () => {
    expect(askLink(app("chatgpt"), "Hi \ud83d").href).toBe("https://chatgpt.com/?q=Hi%20");
    expect(askLink(app("chatgpt"), "Hi 😀").href).toBe("https://chatgpt.com/?q=Hi%20%F0%9F%98%80");
  });
});

describe("the questions", () => {
  it("leaves out what is done, and says where a task belongs", () => {
    const text = askDay({ ...plan, focus: [task("Call Ruth", { status: "done" }), task("Invoice", { projectName: "Clinic", dueDate: "2027-01-02" })] });
    expect(text).toContain("- Invoice (Clinic, due Sat 2 Jan)");
    expect(text).not.toContain("Ruth");
    expect(text).not.toContain("Late:");
  });

  it("asks what is on the person's mind when nothing is written down", () => {
    expect(askDay(plan)).toContain("nothing written down yet");
  });

  it("does not grow without end", () => {
    const text = askProject({ name: "House", description: "", dueDate: null }, Array.from({ length: 60 }, (_, index) => task(`Step ${index}`)), "2027-01-02");
    expect(text).toContain("Step 39");
    expect(text).not.toContain("Step 40");
    expect(text).toContain("- and 20 more");
  });

  it("gives amounts as money, and says which are guesses", () => {
    const budget = { date: "2027-01-02", month: "2027-01", currency: "ZMW", otherSpentMinor: 12_050,
      categories: [{ categoryId: "c", name: "Food", amountMinor: 300_000, spentMinor: 45_000, essential: true, bills: [{ name: "Milk", day: "2027-01-09", amountMinor: null }] }] } as unknown as Budget;
    expect(askBudget(budget)).toMatch(/Food: budget ZMW\s3,000\.00, spent ZMW\s450\.00, bills still to pay: Milk \(amount varies\) \(cannot do without\)/);
    const forecast = { date: "2027-01-02", currency: "ZMW", startMinor: 100_000, everydayMinor: 5_000, lowest: { day: "2027-01-20", balanceMinor: -20_000 }, short: { shortMinor: 20_000 },
      events: [{ day: "2027-01-05", kind: "bill", name: "Rent", amountMinor: -80_000, wasDue: null, estimated: true }] } as unknown as Forecast;
    expect(askForecast(forecast)).toMatch(/Rent, ZMW\s800\.00 out \(estimated\)/);
    expect(askForecast(forecast)).toMatch(/run short by ZMW\s200\.00/);
  });
});
