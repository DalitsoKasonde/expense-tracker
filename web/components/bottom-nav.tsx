"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { QuickAddButton } from "@/components/quick-add/quick-add";
import { AddActionIcon, isMainItemActive, mainNavigation } from "./app-navigation";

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
          const active = isMainItemActive(pathname, item);
          return (
            <Link key={item.href} href={item.href} className={`appBottomLink${active ? " is-active" : ""}`} aria-current={active ? "page" : undefined}>
              <Icon aria-hidden="true" />
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>
    </>
  );
}
