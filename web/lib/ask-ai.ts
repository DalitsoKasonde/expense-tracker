import type { Budget } from "./budgets";
import type { Forecast } from "./forecast";
import { formatMoney } from "./format-money";
import { longDate, monthName, shortDate, STATUS_LABELS, type Project, type Task, type TodayPlan, type Week } from "./planning";

/**
 * Ready-made questions for an AI app the person already uses.
 *
 * Nothing here is sent by this app. It writes the words into a box, where they
 * can be read and changed, and then opens the app they chose with those words.
 */
export type AskApp = { id: "chatgpt" | "claude" | "gemini" | "perplexity"; name: string; home: string; /** Null when the app cannot be opened with words in it. */ withText: string | null };

export const ASK_APPS: AskApp[] = [
  { id: "chatgpt", name: "ChatGPT", home: "https://chatgpt.com/", withText: "https://chatgpt.com/?q=" },
  { id: "claude", name: "Claude", home: "https://claude.ai/new", withText: "https://claude.ai/new?q=" },
  { id: "gemini", name: "Gemini", home: "https://gemini.google.com/app", withText: null },
  { id: "perplexity", name: "Perplexity", home: "https://www.perplexity.ai/", withText: "https://www.perplexity.ai/search?q=" },
];

// Servers refuse a longer address. Most of them allow about 8,000.
const LONGEST_ADDRESS = 6000;

/** Where to send the person, and whether the words still have to be pasted there. */
export function askLink(app: AskApp, text: string): { href: string; paste: boolean } {
  // Half of an emoji, left by a cut, cannot be put in an address at all.
  const whole = text.trim().replace(/[\ud800-\udfff]/gu, "");
  const href = app.withText === null ? "" : app.withText + encodeURIComponent(whole);
  return href && href.length <= LONGEST_ADDRESS ? { href, paste: false } : { href: app.home, paste: true };
}

export type AskTopic = "day" | "week" | "budget" | "forecast" | "project" | "write" | "explain";

export const ASK_TOPICS: Array<{ value: AskTopic; label: string; /** What of theirs goes into the question, or "" for none. */ uses: string }> = [
  { value: "day", label: "Plan my day", uses: "your tasks for today" },
  { value: "week", label: "Plan my week", uses: "your tasks for the next seven days" },
  { value: "project", label: "Break down a project", uses: "the project's name, description and tasks" },
  { value: "budget", label: "Review my budget", uses: "what you budgeted and spent this month" },
  { value: "forecast", label: "Get through to payday", uses: "your balance, bills and expected money" },
  { value: "write", label: "Write something", uses: "" },
  { value: "explain", label: "Explain something", uses: "" },
];

// Enough to plan with. A longer list would not fit in the address either.
const MOST_LINES = 40;

function list(lines: string[]) {
  const shown = lines.slice(0, MOST_LINES).map((line) => `- ${line}`);
  if (lines.length > MOST_LINES) shown.push(`- and ${lines.length - MOST_LINES} more`);
  return shown.join("\n");
}

const part = (heading: string, lines: string[]) => (lines.length ? `${heading}\n${list(lines)}` : "");
const join = (...parts: string[]) => parts.filter(Boolean).join("\n\n");

function taskLine(task: Task, today: string) {
  const facts = [task.projectName ?? "", task.dueDate ? `due ${shortDate(task.dueDate, today)}` : ""].filter(Boolean);
  return facts.length ? `${task.title} (${facts.join(", ")})` : task.title;
}

export function askDay(plan: Pick<TodayPlan, "date" | "focus" | "overdue" | "dueToday" | "earlier">) {
  const open = (tasks: Task[]) => tasks.filter((task) => task.status !== "done").map((task) => taskLine(task, plan.date));
  const chosen = open(plan.focus), late = open(plan.overdue), due = open(plan.dueToday), earlier = open(plan.earlier);
  const none = !chosen.length && !late.length && !due.length && !earlier.length;
  return join(
    `Help me plan my day. It is ${longDate(plan.date)}.`,
    part("I have chosen to do:", chosen), part("Due today:", due), part("Late:", late), part("Left from earlier days:", earlier),
    none ? "I have nothing written down yet. Ask me what is on my mind." : "Suggest an order with rough times, and say what could wait if there is too much. Ask me first if you need to know when I am free.",
  );
}

export function askWeek(week: Pick<Week, "date" | "ahead" | "earlier">) {
  const open = (tasks: Task[]) => tasks.filter((task) => task.status !== "done");
  return join(
    `Help me plan the next seven days. Today is ${longDate(week.date)}.`,
    ...week.ahead.map(({ date, tasks }) => part(`${shortDate(date, week.date)}:`, open(tasks).map((task) => taskLine(task, week.date)))),
    part("Left from earlier:", open(week.earlier).map((task) => taskLine(task, week.date))),
    "Say which days look too full and what to move, and suggest the three things that matter most.",
  );
}

export function askBudget(budget: Budget) {
  const money = (minor: number) => formatMoney(minor, budget.currency);
  return join(
    `Look over my budget for ${monthName(budget.month)}. Today is ${longDate(budget.date)}. I live in Zambia.`,
    budget.categories.length ? part("Budget and spending so far:", budget.categories.map((category) => {
      const bills = category.bills.length ? `, bills still to pay: ${category.bills.map((bill) => `${bill.name} ${bill.amountMinor === null ? "(amount varies)" : money(bill.amountMinor)}`).join(", ")}` : "";
      return `${category.name}: budget ${money(category.amountMinor)}, spent ${money(category.spentMinor)}${bills}${category.essential ? " (cannot do without)" : ""}`;
    })) : "I have not set a budget yet.",
    `Spent on everything else: ${money(budget.otherSpentMinor)}.`,
    budget.categories.length
      ? "Tell me where I am likely to go over, and suggest two or three realistic changes. Do not suggest investments."
      : "Help me set a simple one. Ask me what I earn and what I have to pay for first.",
  );
}

export function askForecast(forecast: Forecast) {
  const money = (minor: number) => formatMoney(minor, forecast.currency);
  return join(
    `Help me make my money last. Today is ${longDate(forecast.date)}. I live in Zambia.`,
    `I have ${money(forecast.startMinor)} to spend now${forecast.everydayMinor > 0 ? `, and usually spend about ${money(forecast.everydayMinor)} a day besides bills` : ""}.`,
    part("Coming up:", forecast.events.map((event) => `${shortDate(event.day, forecast.date)}: ${event.name}, ${money(Math.abs(event.amountMinor))} ${event.amountMinor < 0 ? "out" : "in"}${event.estimated ? " (estimated)" : ""}`)),
    `The lowest it should get is ${money(forecast.lowest.balanceMinor)}, on ${shortDate(forecast.lowest.day, forecast.date)}.`,
    forecast.short ? `I may run short by ${money(forecast.short.shortMinor)}. What are my options? Do not suggest borrowing first.` : "What could I safely put aside, and what should I watch for?",
  );
}

export function askProject(project: Pick<Project, "name" | "description" | "dueDate">, tasks: Task[], today: string) {
  return join(
    `Help me break this project into small steps: ${project.name}.`,
    project.description.trim(),
    project.dueDate ? `It has to be finished by ${longDate(project.dueDate)}. Today is ${longDate(today)}.` : "",
    part("Tasks so far:", tasks.map((task) => `${taskLine({ ...task, projectName: null }, today)}: ${STATUS_LABELS[task.status].toLowerCase()}`)),
    "List what is missing, in order, each small enough to do in one sitting. Ask me about anything that is not clear.",
  );
}

export const ASK_BLANKS: Record<"write" | "explain", string> = {
  write: "Help me write a short message.\n\nWho it is for: \nWhat I want to say: \nHow it should sound: friendly and clear\n\nGive me one version, then ask what to change.",
  explain: "Explain this to me in plain words, with one everyday example:\n\n",
};
