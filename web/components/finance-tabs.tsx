"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { financeNavigation, financeSection } from "./app-navigation";

/** Moves between the money pages on a phone, where there is no sidebar. */
export function FinanceTabs() {
  const pathname = usePathname() ?? "";
  const section = financeSection(pathname);
  if (!section) return null;

  return (
    <nav className="financeTabs print:hidden" aria-label="Finance">
      {financeNavigation.map((item) => (
        <Link key={item.href} href={item.href} className={`rangeChip${item.href === section ? " active" : ""}`} aria-current={item.href === section ? "page" : undefined}>
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
