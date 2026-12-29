"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { dayNavigation, financeNavigation, financeSection } from "./app-navigation";

/** Moves between the pages of the day, or of Money, on a phone, where there is no sidebar. */
export function SectionTabs() {
  const pathname = usePathname() ?? "";
  const day = dayNavigation.some(({ href }) => href === pathname);
  const section = day ? pathname : financeSection(pathname);
  if (!section) return null;

  return (
    <nav className="sectionTabs print:hidden" aria-label={day ? "Your day" : "Money"}>
      {(day ? dayNavigation : financeNavigation).map((item) => (
        <Link key={item.href} href={item.href} className={`rangeChip${item.href === section ? " active" : ""}`} aria-current={item.href === section ? "page" : undefined}>
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
