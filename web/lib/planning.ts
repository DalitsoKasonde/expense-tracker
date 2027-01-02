/** Projects, tasks, notes, goals, habits and weeks as the API sends them, and how they read on screen. */

import type { Bill, CalendarBill } from "./bills";
import type { RunningShort } from "./forecast";
import type { Repeats } from "./repeats";

export type Area = "personal" | "work";
export type TaskStatus = "todo" | "doing" | "done";
export type ProjectStatus = "active" | "on_hold" | "done" | "archived";

export type Project = {
  id: string;
  name: string;
  area: Area;
  description: string;
  status: ProjectStatus;
  dueDate: string | null;
  nextTask: string | null;
  openTaskCount: number;
  doneTaskCount: number;
  budgetMinor?: number | null;
  budgetCurrency?: string | null;
  /** By currency. Like the two above, missing from a copy kept since before projects had money. */
  spent?: Array<{ currency: string; spentMinor: number }>;
};

export type Task = {
  id: string;
  projectId: string | null;
  projectName: string | null;
  projectArea: Area | null;
  parentId: string | null;
  parentTitle: string | null;
  title: string;
  details: string;
  status: TaskStatus;
  dueDate: string | null;
  focusDate: string | null;
  completedAt: string | null;
  subtaskCount: number;
  doneSubtaskCount: number;
  updatedAt: string;
  // Missing from an answer saved before the API sent them.
  repeats?: Repeats | null;
  /** The date its schedule is counted from. */
  repeatsFrom?: string | null;
  /** How many days before it is due to send an email. */
  remindDays?: number | null;
  /** When the one that follows is due, once this is finished. */
  nextDue?: string | null;
  /** Its project's, or its own when it is in none. */
  area?: Area;
};

export type TaskDetail = Task & { subtasks: Task[] };

export type NoteSummary = {
  id: string;
  projectId: string | null;
  projectName: string | null;
  title: string;
  preview: string;
  shortened: boolean;
  pinned: boolean;
  updatedAt: string;
  area?: Area;
};

export type Note = {
  id: string;
  projectId: string | null;
  projectName: string | null;
  title: string;
  body: string;
  pinned: boolean;
  version: number;
  updatedAt: string;
  /** Its project's, or its own when it is in none. Missing from an older copy. */
  area?: Area;
};

/** A savings goal in Money that a goal is paid for with. */
export type GoalSaving = { id: string; name: string; accountId: string; currency: string; savedMinor: number; targetMinor: number | null };

export type Goal = {
  id: string;
  name: string;
  reason: string;
  photoId: string | null;
  reachedAt: string | null;
  nextStepId: string | null;
  nextStep: string | null;
  stepCount: number;
  doneStepCount: number;
  updatedAt: string;
  /** Missing from an answer saved before the API sent it. */
  savings?: GoalSaving[];
};

export type GoalStep = { id: string; title: string; done: boolean };
export type GoalDetail = Goal & { steps: GoalStep[] };

export type Habit = {
  id: string;
  name: string;
  /** Days in a row, up to today or to yesterday while today is still open. */
  streak: number;
  /** The last seven days, oldest first, ending today. */
  days: boolean[];
};

export type HabitList = { date: string; habits: Habit[] };

export type PlannedDay = { date: string; tasksDone: number; tasksPlanned: number; habitsKept: number; habitsDue: number };

export type Week = {
  date: string;
  /** Fourteen days, oldest first, ending today: this week and the one before. */
  days: PlannedDay[];
  /** Today and the six days after it. */
  ahead: Array<{ date: string; tasks: Task[] }>;
  earlier: Task[];
  hasMoreTasks: boolean;
  spent: number;
  currency: string;
};

export type CalendarTask = Task & { day: string };
export type CalendarProject = { id: string; name: string; day: string };
export type CalendarMoney = {
  id: string;
  assetId: string;
  name: string;
  kind: "coupon" | "principal_redemption";
  day: string;
  amountMinor: number;
  currency: string;
  /** Expected until the person confirms that it came. */
  received: boolean;
};

/** One month, with the days of other months that share its first and last weeks. */
export type Calendar = { date: string; month: string; tasks: CalendarTask[]; hasMoreTasks: boolean; projects: CalendarProject[]; money: CalendarMoney[]; /** Missing from an answer saved before the API sent it. */ bills?: CalendarBill[] };

/** `week` is the date of its Monday. */
export type WeekReview = { week: string; review: string; updatedAt: string | null };

export type TodayPlan = {
  date: string;
  focus: Task[];
  overdue: Task[];
  dueToday: Task[];
  earlier: Task[];
  hasMoreTasks: boolean;
  projects: Project[];
  /** Whether there is anything for work, and so two spaces to choose between. */
  hasWork?: boolean;
  notes: NoteSummary[];
  /** These are missing from an answer saved before the API sent them. */
  goals?: Goal[];
  photoId?: string | null;
  short?: RunningShort | null;
  habits?: Habit[];
  days?: PlannedDay[];
  /** Late, or due within days. */
  bills?: Bill[];
};

export function stepsText({ doneStepCount, stepCount }: Pick<Goal, "doneStepCount" | "stepCount">) {
  if (!stepCount) return "No steps yet";
  return `${doneStepCount} of ${stepCount} ${stepCount === 1 ? "step" : "steps"} done`;
}

export type GoalMoney = { currency: string; savedMinor: number; /** Null when none of it has a target. */ targetMinor: number | null };

/** What is saved for a goal and what it needs, never adding one currency to another. */
export function goalMoney({ savings = [] }: Pick<Goal, "savings">): GoalMoney[] {
  return [...new Set(savings.map((one) => one.currency))].map((currency) => {
    const same = savings.filter((one) => one.currency === currency);
    const aimed = same.filter((one) => one.targetMinor);
    // Beside savings with a target, those without one would make it look closer than it is.
    const counted = aimed.length ? aimed : same;
    return {
      currency,
      savedMinor: counted.reduce((sum, one) => sum + one.savedMinor, 0),
      targetMinor: aimed.length ? aimed.reduce((sum, one) => sum + (one.targetMinor ?? 0), 0) : null,
    };
  });
}

/** Whole percent, 100 only once all of it is there. */
export function percentOf(done: number, total: number) {
  if (done >= total) return 100;
  return Math.max(0, Math.min(99, Math.round((done / total) * 100)));
}

export const STATUS_LABELS: Record<TaskStatus, string> = { todo: "To do", doing: "Doing", done: "Done" };
export const STATUSES = Object.keys(STATUS_LABELS) as TaskStatus[];
export const AREA_LABELS: Record<Area, string> = { personal: "Personal", work: "Work" };

/**
 * The date in Zambia, which is the day the API plans by wherever the device is.
 * Using the device's own would put a task on a day the server does not call today.
 */
export function planningDate(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lusaka", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Hours since midnight in Zambia, as a fraction. */
export function planningHour(now: Date): number {
  const [hour, minute] = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lusaka", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now).split(":").map(Number);
  return hour + minute / 60;
}

export function daysBetween(from: string, to: string) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function formatDate(date: string, options: Intl.DateTimeFormatOptions) {
  // Joined by hand: browsers disagree about the comma after the weekday.
  return new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" })
    .formatToParts(new Date(`${date}T00:00:00Z`))
    .filter((part) => part.type !== "literal")
    .map((part) => part.value)
    .join(" ");
}

export function addDays(date: string, days: number) {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** The Monday of the week a date is in, which is what the week is known by. */
export function mondayOf(date: string) {
  return addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
}

/** The month `months` after one written like "2026-12". */
export function addMonths(month: string, months: number) {
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + months);
  return date.toISOString().slice(0, 7);
}

/** "December 2026" */
export function monthName(month: string) {
  return formatDate(`${month}-01`, { month: "long", year: "numeric" });
}

/** Every day of the weeks a month touches, from a Monday to a Sunday. */
export function monthDays(month: string) {
  const days: string[] = [];
  const after = `${addMonths(month, 1)}-01`;
  for (let day = mondayOf(`${month}-01`); day < after || days.length % 7; day = addDays(day, 1)) days.push(day);
  return days;
}

/** "Today", or "Wed". */
export function dayName(date: string, today: string, weekday: "short" | "long" = "short") {
  return date === today ? "Today" : formatDate(date, { weekday });
}

export function dayAndMonth(date: string) {
  return formatDate(date, { day: "numeric", month: "long" });
}

export function longDate(date: string) {
  return formatDate(date, { weekday: "long", day: "numeric", month: "long" });
}

/** "Fri 1 Jan", with the year instead of the weekday once it is far enough away to need it. */
export function shortDate(date: string, today: string) {
  return Math.abs(daysBetween(today, date)) > 180
    ? formatDate(date, { day: "numeric", month: "short", year: "numeric" })
    : formatDate(date, { weekday: "short", day: "numeric", month: "short" });
}

export function isLate(task: Pick<Task, "dueDate" | "status">, today: string) {
  return task.status !== "done" && task.dueDate !== null && task.dueDate < today;
}

/** "Was due Wed 23 Dec", "due tomorrow", or nothing: a finished task is no longer due. */
export function dueText(task: Pick<Task, "dueDate" | "status">, today: string): string {
  if (!task.dueDate || task.status === "done") return "";
  const days = daysBetween(today, task.dueDate);
  if (days < 0) return `Was due ${shortDate(task.dueDate, today)}`;
  if (days === 0) return "due today";
  return days === 1 ? "due tomorrow" : `due ${shortDate(task.dueDate, today)}`;
}

export function capitalised(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function whenChosen(focusDate: string | null, today: string) {
  if (!focusDate) return "";
  return daysBetween(focusDate, today) === 1 ? "You chose this yesterday." : `You chose this on ${shortDate(focusDate, today)}.`;
}

/** "Today, 14:32", "Yesterday", "Sat 26 Dec". */
export function whenSaved(timestamp: string, now: Date = new Date()) {
  const today = planningDate(now);
  const saved = new Date(timestamp);
  const date = planningDate(saved);
  if (date === today) return `Today, ${clockTime(saved)}`;
  return daysBetween(date, today) === 1 ? "Yesterday" : shortDate(date, today);
}

export function clockTime(time: Date) {
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lusaka", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(time);
}

/** A task outside any project is personal: work that matters has a project. */
export function taskArea(task: Pick<Task, "projectArea" | "area">): Area {
  return task.area ?? task.projectArea ?? "personal";
}

export type TaskGroup = { name: string; tasks: Task[] };

/** Open tasks by when they are due, soonest first. */
export function groupByDate(tasks: Task[], today: string): TaskGroup[] {
  const groups: Record<string, Task[]> = { Overdue: [], "Due today": [], "Coming up": [], "No date": [] };
  for (const task of tasks) {
    if (!task.dueDate) groups["No date"].push(task);
    else if (task.dueDate < today) groups.Overdue.push(task);
    else if (task.dueDate === today) groups["Due today"].push(task);
    else groups["Coming up"].push(task);
  }
  return Object.entries(groups)
    .filter(([, items]) => items.length)
    // A stable sort, so tasks due the same day keep the order they came in.
    .map(([name, items]) => ({ name, tasks: [...items].sort((a, b) => (a.dueDate ?? "").localeCompare(b.dueDate ?? "")) }));
}

export function greeting(hour: number) {
  if (hour < 4 || hour >= 17) return "Good evening";
  return hour < 12 ? "Good morning" : "Good afternoon";
}

export type Score = { tasksDone: number; tasksPlanned: number; habitsKept: number; habitsDue: number; /** Of everything planned, or null when nothing was. */ percent: number | null };

export function scoreOf(days: PlannedDay[]): Score {
  const total = (field: Exclude<keyof PlannedDay, "date">) => days.reduce((sum, day) => sum + day[field], 0);
  const score = { tasksDone: total("tasksDone"), tasksPlanned: total("tasksPlanned"), habitsKept: total("habitsKept"), habitsDue: total("habitsDue") };
  const done = score.tasksDone + score.habitsKept;
  const planned = score.tasksPlanned + score.habitsDue;
  // Rounded, but never to all of it while something is left.
  return { ...score, percent: planned ? (done === planned ? 100 : Math.min(99, Math.round((done / planned) * 100))) : null };
}

/** How the seven days up to today went, and whether they are going better than the week before. */
export function weekScore(days: PlannedDay[]): Score & { change: string } {
  const now = scoreOf(days.slice(-7));
  // Today is not over, so every morning would look like a fall. The six days
  // that are over are compared with the same six a week before.
  const { percent: lately } = scoreOf(days.slice(-7, -1));
  const { percent: before } = scoreOf(days.slice(-14, -8));
  if (lately === null || before === null) return { ...now, change: "" };
  const points = lately - before;
  const size = `${Math.abs(points)} ${Math.abs(points) === 1 ? "point" : "points"}`;
  return { ...now, change: points ? `${size} ${points > 0 ? "up" : "down"} on last week` : "the same as last week" };
}

/** "1 of 3 tasks, 1 of 5 habits", leaving out what there was none of. */
export function dayScore(day: PlannedDay) {
  const part = (done: number, planned: number, one: string) => (planned ? `${done} of ${planned} ${planned === 1 ? one : `${one}s`}` : "");
  return [part(day.tasksDone, day.tasksPlanned, "task"), part(day.habitsKept, day.habitsDue, "habit")].filter(Boolean).join(", ") || "nothing planned";
}

/** "One of five kept today." */
export function habitSummary(habits: Habit[]) {
  const kept = habits.filter((habit) => habit.days.at(-1)).length;
  if (kept === habits.length) return kept === 1 ? "Kept today." : `All ${inWords(kept).toLowerCase()} kept today.`;
  return `${inWords(kept)} of ${inWords(habits.length).toLowerCase()} kept today.`;
}

const WORDS = ["None", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"];
const inWords = (count: number) => WORDS[count] ?? String(count);

/** One line on how the day stands. */
export function daySummary(plan: Pick<TodayPlan, "focus" | "overdue" | "dueToday">) {
  const done = plan.focus.filter((task) => task.status === "done").length;
  const left = plan.focus.length - done;
  if (plan.focus.length) {
    if (!left) return "Everything you chose for today is done.";
    if (!done) return left === 1 ? "One thing chosen for today." : `${inWords(left)} things chosen for today.`;
    return `${inWords(done)} done, ${inWords(left).toLowerCase()} to go.`;
  }
  const waiting = plan.overdue.length + plan.dueToday.length;
  if (waiting) return `Nothing chosen yet. ${inWords(waiting)} ${waiting === 1 ? "task is" : "tasks are"} due.`;
  return "Nothing is planned yet.";
}

/**
 * Where a task would go from the Move menu: the task it is put before, "" for
 * the end of the column, or null when it cannot go that way.
 */
export function neighbours(column: Task[], id: string): { up: string | null; down: string | null } {
  const index = column.findIndex((task) => task.id === id);
  if (index < 0) return { up: null, down: null };
  return {
    up: index > 0 ? column[index - 1].id : null,
    down: index < column.length - 1 ? column[index + 2]?.id ?? "" : null,
  };
}

/** Text typed in one box, as a title and the rest. */
export function splitNote(text: string): { title: string; body: string } {
  const trimmed = text.trim();
  const [first, ...rest] = trimmed.split("\n");
  // Longer than a title may be, so all of it is the note.
  return first.trim().length > 300 ? { title: "", body: trimmed } : { title: first.trim(), body: rest.join("\n").trim() };
}

export function noteName(note: { title: string; preview?: string; body?: string }) {
  return note.title.trim() || (note.preview ?? note.body ?? "").trim().split("\n")[0].slice(0, 80) || "Untitled note";
}

const CONTEXT = 60;

/** The part of `text` that differs from `other`, with a little of what is around it. */
export function changedPart(text: string, other: string): { before: string; changed: string; after: string } {
  // By word, or one changed letter would highlight half of a word.
  const mine = text.split(/(\s+)/);
  const theirs = other.split(/(\s+)/);
  let start = 0;
  while (start < mine.length && start < theirs.length && mine[start] === theirs[start]) start++;
  let end = 0;
  while (end < mine.length - start && end < theirs.length - start && mine[mine.length - 1 - end] === theirs[theirs.length - 1 - end]) end++;
  const before = mine.slice(0, start).join("");
  const after = mine.slice(mine.length - end).join("");
  return {
    before: before.length > CONTEXT ? `…${before.slice(-CONTEXT)}` : before,
    changed: mine.slice(start, mine.length - end).join(""),
    after: after.length > CONTEXT ? `${after.slice(0, CONTEXT)}…` : after,
  };
}
