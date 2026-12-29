"use client";

import type { Route } from "next";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { parentPage } from "./app-navigation";
import { BackIcon, BellIcon, FeedbackIcon, SettingsIcon } from "./nav-icons";
import { useSession } from "next-auth/react";
import { useApiCall } from "@/lib/client-api";
import { signOutEverywhere } from "@/lib/browser-auth";
import { FeedbackButton } from "@/components/feedback-button";

type TopNavProps = {
  initials: string;
  email?: string | null;
};

type NotificationItem = {
  id: string;
  title: string;
  body: string;
  level: "info" | "warning";
  href: Route;
  createdAt: string;
};

type NotificationsResponse = {
  notificationsEnabled: boolean;
  items: NotificationItem[];
};

export function TopNav({ initials, email }: TopNavProps) {
  const apiCall = useApiCall();
  const { status: sessionStatus } = useSession();
  const parent = parentPage(usePathname() ?? "");
  const [notificationsOpen, setNotificationsOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [notificationsEnabled, setNotificationsEnabled] = useState<boolean | null>(null);
  const [notificationItems, setNotificationItems] = useState<NotificationItem[]>([]);
  const [notificationsError, setNotificationsError] = useState("");
  const [notificationsLoading, setNotificationsLoading] = useState(true);
  const notificationsRef = useRef<HTMLDivElement | null>(null);
  const profileRef = useRef<HTMLDivElement | null>(null);
  const notificationsPanelRef = useRef<HTMLDivElement | null>(null);
  const profilePanelRef = useRef<HTMLDivElement | null>(null);
  const notificationsTriggerRef = useRef<HTMLButtonElement | null>(null);
  const profileTriggerRef = useRef<HTMLButtonElement | null>(null);

  const loadNotifications = useCallback(() => {
    setNotificationsLoading(true);
    setNotificationsError("");
    void apiCall<NotificationsResponse>("/v1/notifications")
      .then((result) => {
        setNotificationsEnabled(result?.notificationsEnabled ?? false);
        setNotificationItems(result?.items ?? []);
        setNotificationsError("");
      })
      .catch((error) => {
        setNotificationsEnabled(null);
        setNotificationItems([]);
        setNotificationsError("We couldn't load notifications.");
        console.error("Notification request failed", error);
      })
      .finally(() => setNotificationsLoading(false));
  }, [apiCall]);

  useEffect(() => {
    // Before the session is known the request can only be refused.
    if (sessionStatus !== "loading") loadNotifications();
  }, [loadNotifications, sessionStatus]);

  useEffect(() => {
    function handlePointerDown(event: MouseEvent) {
      const target = event.target as Node;
      if (notificationsRef.current && !notificationsRef.current.contains(target)) {
        setNotificationsOpen(false);
      }
      if (profileRef.current && !profileRef.current.contains(target)) {
        setProfileOpen(false);
      }
    }

    function handleEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      // Close only what is open, and hand focus back to the control that
      // opened it — otherwise the keyboard lands back at the top of the page.
      setNotificationsOpen((open) => {
        if (open) notificationsTriggerRef.current?.focus();
        return false;
      });
      setProfileOpen((open) => {
        if (open) profileTriggerRef.current?.focus();
        return false;
      });
    }

    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  // Moving focus into the panel is what makes it reachable at all: without it a
  // keyboard user tabs from the trigger straight past the open panel into the
  // page beneath. The native <dialog> components elsewhere get this for free;
  // these are popovers, so it is done by hand.
  useEffect(() => {
    if (!notificationsOpen) return;
    const panel = notificationsPanelRef.current;
    panel?.querySelector<HTMLElement>("a, button, [tabindex]:not([tabindex='-1'])")?.focus();
  }, [notificationsOpen, notificationsLoading, notificationItems.length]);

  useEffect(() => {
    if (!profileOpen) return;
    const panel = profilePanelRef.current;
    panel?.querySelector<HTMLElement>("a, button, [tabindex]:not([tabindex='-1'])")?.focus();
  }, [profileOpen]);

  return (
    <header className="appTopBar print:hidden">
      <div className="appTopBarInner">
        {parent ? (
          <Link href={parent.href} className="appBackLink">
            <BackIcon aria-hidden="true" />
            {parent.label}
          </Link>
        ) : null}
        <div className="relative" ref={notificationsRef}>
          <button
            type="button"
            ref={notificationsTriggerRef}
            className="appTopBarButton"
            aria-label="Notifications"
            aria-haspopup="menu"
            aria-controls="notifications-panel"
            aria-expanded={notificationsOpen}
            onClick={() => {
              setNotificationsOpen((current) => !current);
              setProfileOpen(false);
            }}
          >
            <BellIcon className="size-5" />
          </button>
          {notificationsOpen ? (
            <div id="notifications-panel" ref={notificationsPanelRef} className="absolute right-0 top-12 z-30 grid w-72 gap-3 rounded-lg border border-outline bg-surface p-4 shadow-lg">
              <div className="grid gap-1">
                <strong className="text-sm text-on-surface">Notifications</strong>
                {notificationsError ? (
                  <div className="grid gap-2">
                    <span className="text-sm text-on-surface-soft">{notificationsError}</span>
                    <button
                      type="button"
                      className="btn btn-ghost justify-center"
                      disabled={notificationsLoading}
                      onClick={loadNotifications}
                    >
                      {notificationsLoading ? "Trying again..." : "Try again"}
                    </button>
                  </div>
                ) : null}
                {!notificationsError && notificationsLoading ? <span className="text-sm text-on-surface-soft">Loading notifications...</span> : null}
                {!notificationsError && notificationsEnabled === false ? <span className="text-sm text-on-surface-soft">Notifications are off. Turn them on in Preferences if you want alerts here.</span> : null}
              </div>
              {notificationsEnabled ? (
                notificationItems.length ? (
                  <div className="grid gap-2">
                    {notificationItems.map((item) => (
                      <Link
                        key={item.id}
                        href={item.href}
                        className={`grid gap-1 rounded-md border px-3 py-2 transition-colors hover:bg-surface-soft ${item.level === "warning" ? "border-negative/30 bg-negative-soft/40" : "border-outline bg-surface"}`}
                        onClick={() => setNotificationsOpen(false)}
                      >
                        <strong className="text-sm text-on-surface">{item.title}</strong>
                        <span className="text-sm text-on-surface-soft">{item.body}</span>
                      </Link>
                    ))}
                  </div>
                ) : (
                  <span className="text-sm text-on-surface-soft">No active notifications right now.</span>
                )
              ) : null}
              <Link
                href="/settings/preferences"
                className="btn btn-ghost justify-center"
                onClick={() => setNotificationsOpen(false)}
              >
                Open preferences
              </Link>
            </div>
          ) : null}
        </div>

        <div className="relative" ref={profileRef}>
          <button
            type="button"
            ref={profileTriggerRef}
            className="appTopBarAvatar"
            aria-label={email ?? "Profile"}
            aria-haspopup="menu"
            aria-controls="profile-panel"
            aria-expanded={profileOpen}
            title={email ?? "Profile"}
            onClick={() => {
              setProfileOpen((current) => !current);
              setNotificationsOpen(false);
            }}
          >
            {initials}
          </button>
          {profileOpen ? (
            <div id="profile-panel" ref={profilePanelRef} className="absolute right-0 top-12 z-30 grid min-w-52 gap-3 rounded-lg border border-outline bg-surface p-4 shadow-lg">
              <div className="grid gap-1">
                <strong className="text-sm text-on-surface">{email ?? "Signed in"}</strong>
                <span className="text-sm text-on-surface-soft">Account menu</span>
              </div>
              <FeedbackButton
                className="flex min-h-10 items-center gap-2 rounded-md px-3 text-left text-sm font-semibold text-on-surface-soft transition-colors hover:bg-surface-soft hover:text-on-surface"
                onTriggerClick={() => setProfileOpen(false)}
              >
                <FeedbackIcon className="size-4" />
                <span>Send feedback</span>
              </FeedbackButton>
              <Link
                href="/settings/preferences"
                className="flex min-h-10 items-center gap-2 rounded-md px-3 text-sm font-semibold text-on-surface-soft transition-colors hover:bg-surface-soft hover:text-on-surface"
                onClick={() => setProfileOpen(false)}
              >
                <SettingsIcon className="size-4" />
                <span>Settings</span>
              </Link>
              <button
                type="button"
                className="btn btn-ghost justify-center"
                onClick={() => {
                  void signOutEverywhere();
                }}
              >
                Log out
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
