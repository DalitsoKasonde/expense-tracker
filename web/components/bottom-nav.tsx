"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { QuickAddButton } from "@/components/quick-add/quick-add";
import { AddActionIcon, dayNavigation, isMainItemActive, mainNavigation } from "./app-navigation";

export function BottomNav() {
  const pathname = usePathname() ?? "";

  return (
    <>
      <QuickAddButton className="appAddFloating print:hidden" label="Add">
        <AddActionIcon aria-hidden="true" />
      </QuickAddButton>
      <nav className="appBottomNav print:hidden" aria-label="Primary navigation">
        {mainNavigation.map((item) => {
          const Icon = item.icon;
          // Goals is reached from the top of Today, so Today is where it is.
          const active = item.href === "/today" ? dayNavigation.some((page) => isMainItemActive(pathname, page)) : isMainItemActive(pathname, item);
          return (
            <Link key={item.href} href={item.href} className={`appBottomLink${active ? " is-active" : ""}`} aria-current={isMainItemActive(pathname, item) ? "page" : active ? "true" : undefined}>
              <Icon aria-hidden="true" />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>
    </>
  );
}
