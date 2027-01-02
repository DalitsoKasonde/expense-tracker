import type { Route } from "next";
import type { ComponentType, SVGProps } from "react";
import { AddIcon, AskIcon, CalendarIcon, FinanceIcon, HabitsIcon, NewsIcon, NotesIcon, ProjectsIcon, TasksIcon, TodayIcon, VisionIcon, WeekIcon } from "./nav-icons";

export type NavigationItem = {
  href: Route;
  label: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
};

/** What the day is made of. The sidebar lists them all; a phone has them across the top of Today. */
export const dayNavigation: NavigationItem[] = [
  { href: "/today", label: "Today", icon: TodayIcon },
  { href: "/week" as Route, label: "Week", icon: WeekIcon },
  { href: "/calendar" as Route, label: "Calendar", icon: CalendarIcon },
  // Not /goals, which has always been the savings targets inside Money.
  { href: "/vision" as Route, label: "Goals", icon: VisionIcon },
  { href: "/habits" as Route, label: "Habits", icon: HabitsIcon },
  { href: "/ask" as Route, label: "Ask AI", icon: AskIcon },
  { href: "/news" as Route, label: "News", icon: NewsIcon },
];

/** The five places along the bottom of a phone. */
export const mainNavigation: NavigationItem[] = [
  { href: "/today", label: "Today", icon: TodayIcon },
  { href: "/projects" as Route, label: "Projects", icon: ProjectsIcon },
  { href: "/tasks" as Route, label: "Tasks", icon: TasksIcon },
  { href: "/notes" as Route, label: "Notes", icon: NotesIcon },
  { href: "/finance", label: "Money", icon: FinanceIcon },
];

export const sidebarNavigation: NavigationItem[] = [...dayNavigation, ...mainNavigation.slice(1)];

export const AddActionIcon = AddIcon;

/** Within Money: under it in the sidebar, and across the top on a phone. */
export const financeNavigation: Array<{ href: Route; label: string }> = [
  { href: "/finance", label: "Overview" },
  { href: "/transactions", label: "Activity" },
  { href: "/bills" as Route, label: "Bills" },
  { href: "/budgets" as Route, label: "Budgets" },
  { href: "/forecast" as Route, label: "Forecast" },
  { href: "/investments", label: "Portfolio" },
  { href: "/loans" as Route, label: "Loans" },
  { href: "/reports", label: "Reports" },
  { href: "/more" as Route, label: "More" },
];

export const moreNavigation: Array<{ href: Route; label: string; description: string }> = [
  { href: "/goals" as Route, label: "Savings goals", description: "Set personal savings targets and track progress" },
  { href: "/import", label: "Imports", description: "Bring in transactions from a spreadsheet" },
  { href: "/settings/preferences", label: "Settings", description: "Manage accounts, categories, currency, and preferences" },
];

const within = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/** The part of Money a page belongs to, or null when it is not a money page. */
export function financeSection(pathname: string): string | null {
  const section = financeNavigation.find(({ href }) => within(pathname, href));
  if (section) return section.href;
  if (within(pathname, "/add")) return "/finance";
  // "/settings" as a whole, not only the page More links to.
  return within(pathname, "/settings") || moreNavigation.some(({ href }) => within(pathname, href)) ? "/more" : null;
}

export function isMainItemActive(pathname: string, item: NavigationItem) {
  return item.href === "/finance" ? financeSection(pathname) !== null : within(pathname, item.href);
}

/** Where the back link at the top of a page goes, for pages that belong to a list. */
export function parentPage(pathname: string): { href: Route; label: string } | null {
  const parent = sidebarNavigation.find(({ href }) => href !== "/today" && href !== "/finance" && pathname.startsWith(`${href}/`));
  return parent ? { href: parent.href, label: parent.label } : null;
}
