"use client";

import { useSession } from "next-auth/react";
import { useEffect, useRef, useState } from "react";
import { useApiCall } from "@/lib/client-api";
import { supportedCurrencies } from "@/lib/currencies";
import { applyColorScheme, applyTheme } from "@/components/preference-theme-sync";
import { primeUserCurrency } from "@/lib/use-user-currency";
import type { ColorScheme } from "@/lib/theme";
import { DeviceTrust } from "@/components/settings/device-trust";
import { EmailNotifications, type DigestFrequency } from "@/components/settings/email-notifications";

type UserPreferences = {
  defaultCurrency: string;
  theme: "light" | "dark";
  colorScheme: ColorScheme;
  notificationsEnabled: boolean;
  emailDigestFrequency: DigestFrequency;
  emailMutedNotificationTypes: string[];
  emailLoggingReminder: boolean;
  emailBillReminder: boolean;
  startScreen: "today" | "finance";
  dailyReadings: boolean;
};

const colorSchemes: Array<{ value: ColorScheme; label: string }> = [
  { value: "default", label: "Default (blue)" },
  { value: "sonto", label: "Sonto (purple pastel)" },
];

export default function PreferencesSettingsPage() {
  const apiCall = useApiCall();
  const { status: sessionStatus } = useSession();
  const apiCallRef = useRef(apiCall);
  apiCallRef.current = apiCall;
  const [form, setForm] = useState<UserPreferences>({
    defaultCurrency: "ZMW",
    theme: "light",
    colorScheme: "default",
    notificationsEnabled: false,
    emailDigestFrequency: "off",
    emailMutedNotificationTypes: [],
    emailLoggingReminder: false,
    emailBillReminder: false,
    startScreen: "today",
    dailyReadings: false,
  });
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("");
  const [hasLoaded, setHasLoaded] = useState(false);
  const lastSavedRef = useRef<string>("");
  const saveVersionRef = useRef(0);

  useEffect(() => {
    // Opened directly, the page is on screen before the session is. Asking then
    // is refused, and a page that never loaded the settings does not save them.
    if (sessionStatus === "loading") return;
    void apiCallRef.current<UserPreferences>("/v1/user/preferences")
      .then((prefs) => {
        setForm({
          ...prefs,
          emailMutedNotificationTypes: prefs.emailMutedNotificationTypes ?? [],
          emailLoggingReminder: prefs.emailLoggingReminder ?? false,
          emailBillReminder: prefs.emailBillReminder ?? false,
          startScreen: prefs.startScreen ?? "today",
          dailyReadings: prefs.dailyReadings ?? false,
        });
        lastSavedRef.current = JSON.stringify(prefs);
        primeUserCurrency(prefs.defaultCurrency);
        applyTheme(prefs.theme);
        applyColorScheme(prefs.colorScheme ?? "default");
        setHasLoaded(true);
      })
      .catch((error) => setStatus(error instanceof Error ? error.message : "Failed to load preferences"))
      .finally(() => setLoading(false));
  }, [sessionStatus]);

  useEffect(() => {
    if (!hasLoaded || loading) {
      return;
    }

    const serializedForm = JSON.stringify(form);
    if (serializedForm === lastSavedRef.current) {
      return;
    }

    const saveVersion = ++saveVersionRef.current;
    setStatus("Saving preferences...");

    const timeoutId = window.setTimeout(() => {
      void apiCallRef.current<UserPreferences>("/v1/user/preferences", {
        method: "PATCH",
        body: form,
      })
        .then((prefs) => {
          if (saveVersion !== saveVersionRef.current) {
            return;
          }

          setForm(prefs);
          lastSavedRef.current = JSON.stringify(prefs);
          primeUserCurrency(prefs.defaultCurrency);
          applyTheme(prefs.theme);
          applyColorScheme(prefs.colorScheme ?? "default");
          setStatus("Preferences saved.");
        })
        .catch((error) => {
          if (saveVersion !== saveVersionRef.current) {
            return;
          }

          setStatus(error instanceof Error ? error.message : "Failed to save preferences");
        });
    }, 500);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [form, hasLoaded, loading]);

  return (
    <section className="settingsSection">
      <form className="card settingsFormPanel">
        <div className="field">
          <label htmlFor="defaultCurrency">Default currency</label>
          <select
            id="defaultCurrency"
            value={form.defaultCurrency}
            onChange={(event) => setForm((current) => ({ ...current, defaultCurrency: event.target.value }))}
            disabled={loading}
          >
            {supportedCurrencies.map((currency) => (
              <option key={currency} value={currency}>{currency}</option>
            ))}
          </select>
        </div>

        <div className="field">
          <label htmlFor="startScreen">Open first</label>
          <select
            id="startScreen"
            value={form.startScreen}
            onChange={(event) => setForm((current) => ({ ...current, startScreen: event.target.value as UserPreferences["startScreen"] }))}
            disabled={loading}
          >
            <option value="today">Today: tasks, projects and notes</option>
            <option value="finance">Money: balances, spending and investments</option>
          </select>
        </div>

        <div className="field">
          <label htmlFor="theme">Theme</label>
          <select
            id="theme"
            value={form.theme}
            onChange={(event) => setForm((current) => ({ ...current, theme: event.target.value as "light" | "dark" }))}
            disabled={loading}
          >
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </div>

        <div className="field">
          <label htmlFor="colorScheme">Color scheme</label>
          <select
            id="colorScheme"
            value={form.colorScheme}
            onChange={(event) =>
              setForm((current) => ({ ...current, colorScheme: event.target.value as ColorScheme }))
            }
            disabled={loading}
          >
            {colorSchemes.map((scheme) => (
              <option key={scheme.value} value={scheme.value}>{scheme.label}</option>
            ))}
          </select>
        </div>

        <label className="resourceRow settingsToggleRow" htmlFor="dailyReadings">
          <span className="resourceBody">
            <strong>Catholic readings of the day</strong>
            <span className="muted">The readings from each day&apos;s Mass at the top of Today, with a short theme to think about.</span>
          </span>
          <input
            id="dailyReadings"
            type="checkbox"
            checked={form.dailyReadings}
            onChange={(event) =>
              setForm((current) => ({ ...current, dailyReadings: event.target.checked }))
            }
            disabled={loading}
          />
        </label>

        <label className="resourceRow settingsToggleRow" htmlFor="notificationsEnabled">
          <span className="resourceBody">
            <strong>Notices in the app</strong>
            <span className="muted">Notes about your spending and loans, under the bell. For reminders on your phone, see Notifications above.</span>
          </span>
          <input
            id="notificationsEnabled"
            type="checkbox"
            checked={form.notificationsEnabled}
            onChange={(event) =>
              setForm((current) => ({ ...current, notificationsEnabled: event.target.checked }))
            }
            disabled={loading}
          />
        </label>

        <label className="resourceRow settingsToggleRow" htmlFor="emailLoggingReminder">
          <span className="resourceBody">
            <strong>Evening reminder email</strong>
            <span className="muted">
              When your entries fall two days behind, one email at 19:00 with a link to catch up. If the gap stays, another on day four, then once a week — never every night.
            </span>
          </span>
          <input
            id="emailLoggingReminder"
            type="checkbox"
            checked={form.emailLoggingReminder}
            onChange={(event) =>
              setForm((current) => ({ ...current, emailLoggingReminder: event.target.checked }))
            }
            disabled={loading}
          />
        </label>

        <label className="resourceRow settingsToggleRow" htmlFor="emailBillReminder">
          <span className="resourceBody">
            <strong>Bill reminder email</strong>
            <span className="muted">
              One email at 07:00 three days before a bill is due and again on the day. If it is still not paid, once a week after that.
            </span>
          </span>
          <input
            id="emailBillReminder"
            type="checkbox"
            checked={form.emailBillReminder}
            onChange={(event) =>
              setForm((current) => ({ ...current, emailBillReminder: event.target.checked }))
            }
            disabled={loading}
          />
        </label>

        {status ? <p className="statusText">{status}</p> : null}
        {!status && hasLoaded ? <p className="statusText">Changes save automatically.</p> : null}
      </form>

      <EmailNotifications
        frequency={form.emailDigestFrequency}
        mutedTypes={form.emailMutedNotificationTypes}
        disabled={loading}
        onChange={(next) => setForm((current) => ({ ...current, ...next }))}
      />

      <DeviceTrust />
    </section>
  );
}
