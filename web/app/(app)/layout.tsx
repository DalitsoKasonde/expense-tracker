import type { ReactNode } from "react";
import { getAuthSession } from "@/lib/auth";
import { apiFetch } from "@/lib/api";
import { redirect } from "next/navigation";
import { BottomNav } from "@/components/bottom-nav";
import { DraftSender } from "@/components/planning/draft-sender";
import { FollowedNotice } from "@/components/planning/followed-notice";
import { PushKeeper } from "@/components/push-keeper";
import { SectionTabs } from "@/components/section-tabs";
import { SidebarNav } from "@/components/sidebar-nav";
import { PreferenceThemeSync } from "@/components/preference-theme-sync";
import { TopNav } from "@/components/top-nav";
import { isApiNotFound } from "@/lib/api-error";
import packageMetadata from "../../package.json";
import Link from "next/link";

function initialsFor(name?: string | null, email?: string | null) {
  const source = name?.trim() || email?.trim() || "U";
  const parts = source
    .replace(/@.*$/, "")
    .split(/[\s._-]+/)
    .filter(Boolean);

  if (parts.length === 0) {
    return "U";
  }

  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  const session = await getAuthSession();

  if (!session?.user) {
    redirect("/login");
  }

  if (session.user.role === "system_admin") {
    redirect("/admin");
  }

  try {
    await apiFetch("/v1/auth/me", session.accessToken);
  } catch {
    redirect("/login");
  }

  // Onboarding completion is explicit so a partially saved account cannot
  // accidentally bypass the rest of setup.
  let onboarding: { completed: boolean } | null = null;
  let onboardingCheckFailed = false;
  try {
    onboarding = await apiFetch<{ completed: boolean }>("/v1/onboarding/status", session.accessToken);
  } catch (err) {
    if (isApiNotFound(err)) {
      try {
        const accounts = await apiFetch<Array<unknown> | null>("/v1/accounts", session.accessToken);
        onboarding = { completed: Array.isArray(accounts) && accounts.length > 0 };
      } catch (fallbackError) {
        console.error("Failed to check legacy onboarding status", fallbackError);
        onboardingCheckFailed = true;
      }
    } else {
      console.error("Failed to check onboarding status", err);
      onboardingCheckFailed = true;
    }
  }
  if (!onboardingCheckFailed && !onboarding?.completed) {
    redirect("/onboarding");
  }

  const initials = initialsFor(session.user?.name, session.user?.email);

  return (
    <>
      <PreferenceThemeSync />
      <div className="appShell min-h-dvh">
        <SidebarNav />
        <div className="appContent min-w-0">
          <TopNav initials={initials} email={session.user?.email} />
          <SectionTabs />
          <DraftSender />
          <FollowedNotice />
          <PushKeeper />
          {children}
          <footer className="appFooter" aria-label="Application version">
            Expenses v{packageMetadata.version} · <Link href="/privacy">Privacy</Link>
          </footer>
        </div>
      </div>
      <BottomNav />
    </>
  );
}
