import { redirect } from "next/navigation";
import { apiFetch } from "@/lib/api";
import { getAuthSession } from "@/lib/auth";

/**
 * Opens whichever screen this person wants first.
 *
 * Every way into the app comes here (signing in, the installed icon, the public
 * page), so the choice is read in one place.
 */
export default async function StartPage() {
  const session = await getAuthSession();
  if (!session?.user) redirect("/login");
  if (session.user.role === "system_admin") redirect("/admin");

  const preferences = await apiFetch<{ startScreen?: string }>("/v1/user/preferences", session.accessToken).catch(() => null);
  redirect(preferences?.startScreen === "finance" ? "/finance" : "/today");
}
