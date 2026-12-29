import { describe, expect, it } from "vitest";
import { changedPart, daySummary, dueText, greeting, groupByDate, neighbours, noteName, planningDate, planningHour, shortDate, splitNote, whenSaved, type Task, mondayOf, weekScore, type PlannedDay } from "./planning";

const TODAY = "2026-12-29";
const task = (id: string, extra: Partial<Task> = {}): Task => ({
  id, projectId: null, projectName: null, projectArea: null, parentId: null, parentTitle: null, title: id, details: "", status: "todo",
  dueDate: null, focusDate: null, completedAt: null, subtaskCount: 0, doneSubtaskCount: 0, updatedAt: "", ...extra,
});

describe("the planning day", () => {
  it("is the day in Zambia wherever the device is", () => {
    const justAfterMidnight = new Date("2026-12-28T22:30:00Z");
    expect(planningDate(justAfterMidnight)).toBe(TODAY);
    expect(planningHour(justAfterMidnight)).toBe(0.5);
  });

  it.each([[3, "Good evening"], [4, "Good morning"], [11.9, "Good morning"], [12, "Good afternoon"], [17, "Good evening"]])("greets at %s with %s", (hour, words) => {
    expect(greeting(hour)).toBe(words);
  });
});

describe("dates in words", () => {
  it.each([
    ["2026-12-23", "Was due Wed 23 Dec"], [TODAY, "due today"], ["2026-12-30", "due tomorrow"], ["2027-01-01", "due Fri 1 Jan"], ["2028-01-01", "due 1 Jan 2028"], ["2025-01-02", "Was due 2 Jan 2025"],
  ])("reads %s as %s", (dueDate, words) => {
    expect(dueText({ dueDate, status: "todo" }, TODAY)).toBe(words);
  });

  it("does not call a finished task late", () => {
    expect(dueText({ dueDate: "2026-12-01", status: "done" }, TODAY)).toBe("");
  });

  it("names the last two days and dates the rest", () => {
    const now = new Date("2026-12-29T13:00:00Z");
    expect(whenSaved("2026-12-29T12:32:00Z", now)).toBe("Today, 14:32");
    expect(whenSaved("2026-12-28T12:32:00Z", now)).toBe("Yesterday");
    expect(whenSaved("2026-12-26T12:32:00Z", now)).toBe("Sat 26 Dec");
    expect(shortDate("2026-12-26", TODAY)).toBe("Sat 26 Dec");
  });
});

it("groups tasks by when they are due, soonest first, without losing any", () => {
  const groups = groupByDate([task("later", { dueDate: "2027-02-01" }), task("free"), task("late", { dueDate: "2026-12-01" }), task("soon", { dueDate: "2026-12-30" }), task("now", { dueDate: TODAY })], TODAY);
  expect(groups.map((group) => [group.name, group.tasks.map((item) => item.id).join(" ")])).toEqual([
    ["Overdue", "late"], ["Due today", "now"], ["Coming up", "soon later"], ["No date", "free"],
  ]);
});

it("sums up the day in a line", () => {
  const done = task("a", { status: "done" });
  const none = { overdue: [], dueToday: [] };
  expect(daySummary({ focus: [done, task("b"), task("c")], ...none })).toBe("One done, two to go.");
  expect(daySummary({ focus: [done], ...none })).toBe("Everything you chose for today is done.");
  expect(daySummary({ focus: [task("b")], ...none })).toBe("One thing chosen for today.");
  expect(daySummary({ focus: [], overdue: [task("b")], dueToday: [] })).toBe("Nothing chosen yet. One task is due.");
  expect(daySummary({ focus: [], ...none })).toBe("Nothing is planned yet.");
});

it("knows which task to go before when moving one place", () => {
  const column = [task("a"), task("b"), task("c")];
  expect(neighbours(column, "a")).toEqual({ up: null, down: "c" });
  expect(neighbours(column, "b")).toEqual({ up: "a", down: "" });
  expect(neighbours(column, "c")).toEqual({ up: "b", down: null });
});

it("takes the first line of a note as its title, unless it is too long to be one", () => {
  expect(splitNote("  Groups rail\nThe shop on Cairo Road\n")).toEqual({ title: "Groups rail", body: "The shop on Cairo Road" });
  expect(splitNote("Only this")).toEqual({ title: "Only this", body: "" });
  const long = "x".repeat(301);
  expect(splitNote(long)).toEqual({ title: "", body: long });
  expect(noteName({ title: " ", preview: "Hold the button\nthen wait" })).toBe("Hold the button");
});

it("picks out only the words that differ between two versions", () => {
  const mine = "Can patients change or cancel a booking?";
  const theirs = "Can patients cancel a booking? Ask about late ones.";
  expect(changedPart(mine, "Can patients cancel a booking?")).toEqual({ before: "Can patients ", changed: "change or ", after: "cancel a booking?" });
  const parts = changedPart(theirs, mine);
  expect(parts.before + parts.changed + parts.after).toBe(theirs);
  const far = `${"word ".repeat(50)}end`;
  expect(changedPart(far, `${"word ".repeat(50)}stop`)).toMatchObject({ before: expect.stringMatching(/^…/), changed: "end" });
});

it("knows a week by its Monday", () => {
  expect(["2026-12-28", "2026-12-29", "2027-01-03", "2027-01-04"].map(mondayOf)).toEqual(["2026-12-28", "2026-12-28", "2026-12-28", "2027-01-04"]);
});

it("compares a week only with one that had a plan, and never rounds up to all of it", () => {
  const days = (before: [number, number], now: [number, number], unfinished: [number, number] = [0, 0]): PlannedDay[] => Array.from({ length: 14 }, (_, index) => {
    const [tasksDone, tasksPlanned] = index === 0 ? before : index === 12 ? now : index === 13 ? unfinished : [0, 0];
    return { date: "", tasksDone, tasksPlanned, habitsKept: 0, habitsDue: 0 };
  });
  expect(weekScore(days([0, 0], [1, 2]))).toMatchObject({ percent: 50, change: "" });
  expect(weekScore(days([1, 2], [0, 0]))).toMatchObject({ percent: null, change: "" });
  expect(weekScore(days([51, 100], [1, 2]))).toMatchObject({ percent: 50, change: "1 point down on last week" });
  expect(weekScore(days([1, 2], [2, 4]))).toMatchObject({ change: "the same as last week" });
  // A day that has only begun is not a fall.
  expect(weekScore(days([2, 2], [2, 2], [0, 2]))).toMatchObject({ percent: 50, change: "the same as last week" });
  expect(weekScore(days([0, 0], [299, 300]))).toMatchObject({ percent: 99 });
});
