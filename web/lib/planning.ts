/** Projects, tasks and notes as the API sends them, and how they read on screen. */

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
};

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
};

export type GoalStep = { id: string; title: string; done: boolean };
export type GoalDetail = Goal & { steps: GoalStep[] };

export type TodayPlan = {
  date: string;
  focus: Task[];
  overdue: Task[];
  dueToday: Task[];
  earlier: Task[];
  hasMoreTasks: boolean;
  projects: Project[];
  notes: NoteSummary[];
  /** Both are missing from an answer saved before the API sent them. */
  goals?: Goal[];
  photoId?: string | null;
};

export function stepsText({ doneStepCount, stepCount }: Pick<Goal, "doneStepCount" | "stepCount">) {
  if (!stepCount) return "No steps yet";
  return `${doneStepCount} of ${stepCount} ${stepCount === 1 ? "step" : "steps"} done`;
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

function daysBetween(from: string, to: string) {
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
export function taskArea(task: Pick<Task, "projectArea">): Area {
  return task.projectArea ?? "personal";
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
