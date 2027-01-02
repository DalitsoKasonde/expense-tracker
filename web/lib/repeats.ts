import type { Task } from "./planning";

export type Repeats = "weekly" | "fortnightly" | "monthly" | "quarterly" | "half_yearly" | "yearly";

export const REPEAT_LABELS: Record<Repeats, string> = {
  weekly: "Every week",
  fortnightly: "Every 2 weeks",
  monthly: "Every month",
  quarterly: "Every 3 months",
  half_yearly: "Every 6 months",
  yearly: "Every year",
};

/** How many days before it is due, as the value of an option. Empty is no email. */
export const REMINDER_LABELS: Record<string, string> = {
  "": "No",
  "0": "On the day",
  "1": "The day before",
  "3": "3 days before",
  "7": "A week before",
};

const NO_REMINDER = -1;
export const reminderValue = (days: number | null | undefined) => (days === null || days === undefined ? "" : String(days));
export const reminderDays = (value: string) => (value === "" ? NO_REMINDER : Number(value));

function part(date: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(new Date(`${date}T00:00:00Z`));
}

function ordinal(day: number) {
  const ending = day % 100 >= 11 && day % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][day % 10] ?? "th");
  return `${day}${ending}`;
}

/** "Every week, on Friday." `from` is the date the schedule is counted from. */
export function repeatText(repeats: Repeats, from: string) {
  const day = Number(from.slice(8));
  const on = repeats === "weekly" || repeats === "fortnightly"
    ? part(from, { weekday: "long" })
    : repeats === "yearly"
      ? part(from, { day: "numeric", month: "long" })
      : `the ${ordinal(day)}${day > 28 ? ", or the last day of a shorter month" : ""}`;
  return `${REPEAT_LABELS[repeats]}, on ${on}.`;
}

export function reminderText(value: string) {
  if (value === "") return "";
  const when = value === "0" ? "At 07:00, if it is not done" : "At 07:00, and again on the day if it is not done";
  return `${when}. By email, and on your phone if you turned that on in Settings.`;
}

/** A repeating task that was just finished, and when the next one is due. */
export type Followed = { id: string; title: string; nextDue: string };

const EVENT_NAME = "expense-tracker:task-followed";

/**
 * Says that finishing a task added the next one. The row that was ticked may be
 * gone by then, so the message is shown by something that is on every page.
 */
export function announceFollowed(body: unknown, answer: unknown) {
  if (typeof window === "undefined" || (body as { status?: string } | undefined)?.status !== "done") return;
  const task = answer as Partial<Task> | undefined;
  if (task?.id && task.status === "done" && task.nextDue) {
    window.dispatchEvent(new CustomEvent<Followed>(EVENT_NAME, { detail: { id: task.id, title: task.title ?? "", nextDue: task.nextDue } }));
  }
}

export function onFollowed(listener: (followed: Followed) => void) {
  const heard = (event: Event) => listener((event as CustomEvent<Followed>).detail);
  window.addEventListener(EVENT_NAME, heard);
  return () => window.removeEventListener(EVENT_NAME, heard);
}
