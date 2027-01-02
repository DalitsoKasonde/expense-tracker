"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { dayNavigation, financeNavigation, financeSection } from "./app-navigation";

/** Today, Week, Calendar and Goals. The others are used less, and wait behind More. */
const DAY_TABS = 4;

/** Moves between the pages of the day, or of Money, on a phone, where there is no sidebar. */
export function SectionTabs() {
  const pathname = usePathname() ?? "";
  const day = dayNavigation.some(({ href }) => href === pathname);
  const section = day ? pathname : financeSection(pathname);
  const tabs = useRef<HTMLElement>(null);
  const [all, setAll] = useState(false);
  // The page that is open always has its tab.
  const shown = !day ? financeNavigation : dayNavigation.filter(({ href }, index) => all || index < DAY_TABS || href === pathname);

  // The row is wider than a small phone, so the open page's own tab can be the
  // one out of sight. Only the row moves: scrollIntoView could move the page too.
  useEffect(() => {
    const row = tabs.current;
    const open = row?.querySelector('[aria-current="page"]');
    if (!row || !open) return;
    const [outer, inner] = [row.getBoundingClientRect(), open.getBoundingClientRect()];
    if (inner.left >= outer.left && inner.left + inner.width <= outer.left + outer.width) return;
    row.scrollLeft += inner.left + inner.width / 2 - (outer.left + outer.width / 2);
  }, [section]);

  if (!section) return null;

  return (
    <nav ref={tabs} className="sectionTabs print:hidden" aria-label={day ? "Your day" : "Money"}>
      {shown.map((item) => (
        <Link key={item.href} href={item.href} className={`rangeChip${item.href === section ? " active" : ""}`} aria-current={item.href === section ? "page" : undefined}>
          {item.label}
        </Link>
      ))}
      {day && !all ? <button type="button" className="rangeChip" aria-label="More pages" onClick={() => setAll(true)}>More</button> : null}
    </nav>
  );
}
