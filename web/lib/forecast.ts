import { FREQUENCY_LABELS, type Frequency } from "./bills";
import { shortMoney } from "./budgets";
import { formatMoney } from "./format-money";
import { addDays, daysBetween, shortDate } from "./planning";

export type IncomeFrequency = Frequency | "once";
export const INCOME_FREQUENCY_LABELS: Record<IncomeFrequency, string> = { ...FREQUENCY_LABELS, once: "Only once" };

export type ForecastDay = { day: string; /** At the end of it. */ balanceMinor: number };
export type ForecastEvent = {
  day: string;
  kind: "bill" | "income" | "bond" | "entry";
  name: string;
  /** Below zero for what goes out. */
  amountMinor: number;
  /** The day it was meant for, when that has gone by. */
  wasDue: string | null;
  /** A bill that changes, at what it was last time. */
  estimated: boolean;
};
export type ForecastShort = {
  /** The first day below zero, then the worst one. */
  from: string;
  day: string;
  shortMinor: number;
  untilDay: string | null;
  untilName: string | null;
  advice: { name: string; day: string; after: string } | null;
};
export type RunningShort = ForecastShort & { currency: string };
export type ExpectedIncome = { id: string; name: string; amountMinor: number; currency: string; frequency: IncomeFrequency; /** Null when there are no more. */ nextOn: string | null };
export type IncomeSeen = { name: string; amountMinor: number; lastOn: string; nextOn: string };

export type Forecast = {
  date: string;
  currency: string;
  startMinor: number;
  everydayMinor: number;
  usualEverydayMinor: number;
  everydayIsSet: boolean;
  days: ForecastDay[];
  events: ForecastEvent[];
  lowest: ForecastDay;
  short: ForecastShort | null;
  unknownBills: string[];
  income: ExpectedIncome[];
  suggestion: IncomeSeen | null;
  otherCurrencies: string[];
};

/** For Money and formatMoney: no currency, for a page that has said which it is. */
export const plainAmount = (minor: number): Intl.NumberFormatOptions => ({ style: "decimal", minimumFractionDigits: minor % 100 ? 2 : 0 });
export const plainMoney = (minor: number, currency: string) => formatMoney(minor, currency, plainAmount(minor));

/** An average is not exact, so it does not pretend to be. */
export const roughly = (minor: number) => (minor >= 1000 ? Math.round(minor / 100) * 100 : minor);

const onDay = (day: string, date: string) => (day === date ? "today" : `on ${shortDate(day, date)}`);

/** "on Sun 24 Jan, just before Salary arrives" */
export function lowestText({ lowest, events, date }: Pick<Forecast, "lowest" | "events" | "date">) {
  const next = addDays(lowest.day, 1);
  const arrives = events.find(({ day, amountMinor }) => day === next && amountMinor > 0);
  return `${onDay(lowest.day, date)}${arrives ? `, just before ${arrives.name} arrives` : ""}`;
}

/** "on Sun 24 Jan, until Salary arrives on Mon 25 Jan" */
export function shortText({ day, untilDay, untilName }: ForecastShort, date: string) {
  return `${onDay(day, date)}${untilDay && untilName ? `, until ${untilName} arrives on ${shortDate(untilDay, date)}` : ""}`;
}

/** A second, deeper dip after the one the page is about. */
export function laterText({ lowest, short, currency, date }: Pick<Forecast, "lowest" | "short" | "currency" | "date">) {
  return short && -lowest.balanceMinor > short.shortMinor ? `Later it could be more: ${shortMoney(-lowest.balanceMinor, currency)} short ${onDay(lowest.day, date)}.` : "";
}

const KINDS: Record<ForecastEvent["kind"], string> = { bill: "Bill", income: "Expected", bond: "Bond payment", entry: "Already recorded" };

/** "Wed 20 Jan · Bill, same as last time" */
export function eventText({ day, kind, wasDue, estimated }: ForecastEvent, date: string) {
  const late = wasDue ? `, was ${kind === "bill" ? "due" : "expected"} ${shortDate(wasDue, date)}` : "";
  return `${day === date ? "Today" : shortDate(day, date)} · ${KINDS[kind]}${estimated ? ", same as last time" : ""}${late}`;
}

/** What is left after each thing. Only the last on a day says so: the days are what was worked out. */
export function withLeft({ events, days }: Pick<Forecast, "events" | "days">) {
  const left = new Map(days.map(({ day, balanceMinor }) => [day, balanceMinor]));
  return events.map((event, index) => ({ ...event, leavesMinor: events[index + 1]?.day === event.day ? null : left.get(event.day) ?? null }));
}

/** "the 25th" */
export function ordinalDay(date: string) {
  const day = Number(date.slice(8));
  const ending = day % 10 === 1 && day !== 11 ? "st" : day % 10 === 2 && day !== 12 ? "nd" : day % 10 === 3 && day !== 13 ? "rd" : "th";
  return `the ${day}${ending}`;
}

export function incomeText({ nextOn, frequency }: Pick<ExpectedIncome, "nextOn" | "frequency">, date: string) {
  if (!nextOn) return "Not expected again.";
  return `${nextOn < date ? "Was expected" : "Next expected"} ${shortDate(nextOn, date)}. ${INCOME_FREQUENCY_LABELS[frequency]}.`;
}

/** Where everything goes on the chart, as shares of its width and height. */
export function forecastChart(days: ForecastDay[]) {
  const balances = days.map(({ balanceMinor }) => balanceMinor);
  const top = Math.max(0, ...balances), bottom = Math.min(0, ...balances);
  // Never so close up that the labels would be the same.
  const rough = Math.max(top - bottom, 10_000) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = power * ([1, 2, 5].find((one) => one * power >= rough) ?? 10);
  const high = Math.max(Math.ceil(top / step), bottom < 0 ? 0 : 1) * step;
  // A little room below the lowest point, for its dot.
  const low = bottom < 0 ? bottom - (high - bottom) * 0.06 : 0;
  const x = (index: number) => (index / Math.max(1, days.length - 1)) * 100;
  const y = (minor: number) => ((high - minor) / (high - low)) * 100;
  const ticks = [];
  // Adding 0 turns "-0" into "0".
  for (let tick = Math.ceil(low / step) + 0; tick * step <= high; tick++) ticks.push({ minor: tick * step, y: y(tick * step) });
  return {
    x, y, ticks,
    line: balances.map((minor, index) => (index ? `H${x(index)}V${y(minor)}` : `M0 ${y(minor)}`)).join(""),
    // The first of a month, unless its label would run into another or off the end.
    months: days.flatMap(({ day }, index) => (day.endsWith("-01") && x(index) >= 14 && x(index) <= 94 ? [{ day, x: x(index) }] : [])),
  };
}

/** "20k", for an axis. */
export const axisAmount = (minor: number) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(minor / 100).toLowerCase();

export const forecastLength = ({ days }: Pick<Forecast, "days">) => daysBetween(days[0]!.day, days.at(-1)!.day);
