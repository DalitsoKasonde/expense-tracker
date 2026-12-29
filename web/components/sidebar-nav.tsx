"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSession } from "next-auth/react";
import { Fragment } from "react";
import { QuickAddButton } from "@/components/quick-add/quick-add";
import { signOutEverywhere } from "@/lib/browser-auth";
import { Brand } from "@/components/brand";
import { AddActionIcon, financeNavigation, financeSection, isMainItemActive, sidebarNavigation } from "./app-navigation";

export function SidebarNav() {
  const pathname = usePathname();
  const currentPath = pathname ?? "";
  const section = financeSection(currentPath);
  const { data: session } = useSession();
  const userName = session?.user?.name || "User";
  const avatarInitial = (userName.trim()[0] || session?.user?.email?.trim()[0] || "U").toUpperCase();

  return (
    <aside className="appSidebar print:hidden" aria-label="Menu">
      <div className="appSidebarBrand">
        <Brand compact priority />
      </div>

      {/* Adding an entry is the one thing here that is not a place to go, so it
          sits above the list as a filled action rather than a fourth link. */}
      <div className="appSidebarAction">
        <QuickAddButton className="btn btn-primary appAddEntryButton">
          <span className="appAddEntryIcon" aria-hidden="true">
            <AddActionIcon />
          </span>
          Add
        </QuickAddButton>
      </div>

      <nav className="appSidebarNav" aria-label="Pages">
        {sidebarNavigation.map((item) => {
          const Icon = item.icon;
          const active = isMainItemActive(currentPath, item);
          // With Money open, the page inside it is the one marked.
          const open = item.href === "/finance" && active;
          return (
            <Fragment key={item.href}>
              <Link href={item.href} className={`appSidebarLink${active && !open ? " is-active" : ""}`} aria-current={active && !open ? "page" : undefined}>
                <Icon aria-hidden="true" />
                {item.label}
              </Link>
              {open ? financeNavigation.map((page) => (
                <Link key={page.href} href={page.href} className={`appSidebarLink appSidebarSublink${page.href === section ? " is-active" : ""}`} aria-current={page.href === section ? "page" : undefined}>
                  {page.label}
                </Link>
              )) : null}
            </Fragment>
          );
        })}
      </nav>

      {session?.user && (
        <div className="appUserBlock">
          <div className="appUserIdentity">
            <span className="appUserAvatar" aria-hidden="true">{avatarInitial}</span>
            <span className="appUserCopy">
              <strong>{userName}</strong>
              <span>{session.user.email}</span>
            </span>
          </div>
          <button
            type="button"
            className="btn btn-secondary appSignOutButton"
            onClick={() => {
              void signOutEverywhere();
            }}
          >
            Sign out
          </button>
        </div>
      )}
    </aside>
  );
}
