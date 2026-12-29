import type { Route } from "next";
import type { ComponentType, SVGProps } from "react";
import { AddIcon, FinanceIcon, NotesIcon, ProjectsIcon, TasksIcon, TodayIcon } from "./nav-icons";

export type NavigationItem = {
  href: Route;
  label: string;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
};

/** The five places in the app, the same on a phone and on a computer. */
export const mainNavigation: NavigationItem[] = [
  { href: "/today", label: "Today", icon: TodayIcon },
  { href: "/projects" as Route, label: "Projects", icon: ProjectsIcon },
  { href: "/tasks" as Route, label: "Tasks", icon: TasksIcon },
  { href: "/notes" as Route, label: "Notes", icon: NotesIcon },
  { href: "/finance", label: "Finance", icon: FinanceIcon },
];

export const AddActionIcon = AddIcon;

/** Within Finance: under it in the sidebar, and across the top on a phone. */
export const financeNavigation: Array<{ href: Route; label: string }> = [
  { href: "/finance", label: "Overview" },
  { href: "/transactions", label: "Activity" },
  { href: "/investments", label: "Portfolio" },
  { href: "/loans" as Route, label: "Loans" },
  { href: "/reports", label: "Reports" },
  { href: "/more" as Route, label: "More" },
];

export const moreNavigation: Array<{ href: Route; label: string; description: string }> = [
  { href: "/goals" as Route, label: "Goals", description: "Set personal savings targets and track progress" },
  { href: "/import", label: "Imports", description: "Bring in transactions from a spreadsheet" },
  { href: "/settings/preferences", label: "Settings", description: "Manage accounts, categories, currency, and preferences" },
];

const within = (pathname: string, href: string) => pathname === href || pathname.startsWith(`${href}/`);

/** The part of Finance a page belongs to, or null when it is not a money page. */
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
  const parent = mainNavigation.find(({ href }) => href !== "/today" && href !== "/finance" && pathname.startsWith(`${href}/`));
  return parent ? { href: parent.href, label: parent.label } : null;
}
