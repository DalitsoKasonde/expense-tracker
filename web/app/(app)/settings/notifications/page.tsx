"use client";

import { useSession } from "next-auth/react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { PlanAlert, PlanSection, PlanSkeleton } from "@/components/planning/plan-page";
import { SwitchRow } from "@/components/planning/switch-row";
import { AsyncErrorState, Button } from "@/components/ui";
import { dayAndMonth } from "@/lib/planning";
import { currentFingerprint, isPhone, pushSupport, turnOffPush, turnOnPush, type PushDevice, type PushSettings, type PushState, type PushSupport } from "@/lib/push";
import { usePlan, usePlanChange } from "@/lib/use-planning";

const TOPICS: Array<{ name: keyof PushSettings; label: string; hint: string }> = [
  { name: "bills", label: "Bills", hint: "Three days before and on the day, then once a week while one is late" },
  { name: "tasks", label: "Tasks", hint: "Those you asked to be reminded about" },
  { name: "runningShort", label: "Money may run short", hint: "Once, when the forecast first shows it" },
  { name: "bonds", label: "Bond payments", hint: "On the day one should arrive" },
];

export default function NotificationsPage() {
  const { data: session } = useSession();
  const userId = session?.user?.id;
  const { data: state, error, loading, reload, replace } = usePlan<PushState>("/v1/push", { keepCopy: false });
  const { change, error: changeError, saving } = usePlanChange();
  // Known only in the browser, and only once it has been asked.
  const [here, setHere] = useState<{ support: PushSupport; fingerprint: string | null; phone: boolean } | null>(null);
  const [working, setWorking] = useState(false);
  const [notice, setNotice] = useState("");
  const [problem, setProblem] = useState("");

  const look = useCallback(async () => {
    const fingerprint = await currentFingerprint().catch(() => null);
    setHere({ support: pushSupport(), fingerprint, phone: isPhone() });
  }, []);
  useEffect(() => {
    void look();
    // Back from the phone's own settings, where it may have been allowed.
    const onReturn = () => { if (document.visibilityState === "visible") void look(); };
    document.addEventListener("visibilitychange", onReturn);
    return () => document.removeEventListener("visibilitychange", onReturn);
  }, [look]);

  const mine = state?.devices.find(({ fingerprint }) => fingerprint === here?.fingerprint);
  const thing = here?.phone ? "phone" : "computer";
  const busy = working || saving;

  async function turnOn() {
    if (!state || !userId) return;
    setWorking(true);
    setProblem("");
    setNotice("");
    try {
      const saved = await turnOnPush(state.publicKey, userId, async (device) => {
        const answer = await change<PushState>("/v1/push/devices", { method: "POST", body: device, quiet: true });
        if (answer.saved) replace(answer.result);
        return answer.saved;
      });
      if (saved) setNotice(`Notifications are on for this ${thing}. Send a test to see one.`);
    } catch (caught) {
      // Refusing the browser's question is an answer, not a fault.
      if (!("Notification" in window) || Notification.permission === "granted") setProblem(caught instanceof Error && caught.name === "Error" ? caught.message : "This browser would not turn notifications on. Check your connection and try again.");
    } finally {
      await look();
      setWorking(false);
    }
  }

  async function turnOff(device: PushDevice) {
    setNotice("");
    setProblem("");
    const answer = await change<PushState>(`/v1/push/devices/${device.id}`, { method: "DELETE", quiet: true });
    if (!answer.saved) return;
    replace(answer.result);
    if (device.id === mine?.id) {
      await turnOffPush();
      await look();
    }
  }

  async function choose(settings: Partial<PushSettings>) {
    const answer = await change<PushState>("/v1/push/settings", { method: "PATCH", body: settings, quiet: true });
    if (answer.saved) replace(answer.result);
  }

  async function test() {
    setNotice("");
    setProblem("");
    const answer = await change<{ sent: number; failed: number }>("/v1/push/test", { method: "POST", quiet: true });
    if (!answer.saved) return;
    const { sent, failed } = answer.result;
    if (failed) setProblem(`${failed === 1 ? "One device" : `${failed} devices`} could not be reached. If it is this ${thing}, turn it off and on again.`);
    if (sent) setNotice(`Sent to ${sent === 1 ? "one device" : `${sent} devices`}. It should appear within a minute.`);
    void reload();
  }

  return (
    <div className="planPage grid grid-cols-1 gap-6">
      <header>
        <h1 className="pageTitle">Phone notifications</h1>
        <p className="mt-1 text-sm text-on-surface-soft">A short reminder soon after 07:00, only when there is something to do.</p>
      </header>
      <PlanAlert message={problem || changeError} />
      {notice ? <p role="status" className="planNotice text-sm text-on-surface">{notice}</p> : null}
      {loading || !here ? <PlanSkeleton rows={2} /> : null}
      {error ? <AsyncErrorState title="We couldn't load your notifications" description="Check your connection and try again." onRetry={() => void reload()} /> : null}
      {state && here ? (
        <>
          {mine && here.support === "ready" ? null : <TurnOn support={here.support} thing={thing} busy={busy} onTurnOn={() => void turnOn()} />}
          {state.devices.length ? (
            <>
              <section aria-label="What to hear about" className="card grid gap-5">
                {TOPICS.map(({ name, label, hint }) => <SwitchRow key={name} label={label} hint={hint} checked={state.settings[name]} disabled={saving} onChange={(checked) => void choose({ [name]: checked })} />)}
              </section>
              <section aria-label="Privacy" className="card">
                <SwitchRow label="Show amounts" hint="Anyone who sees your locked screen could read them. The names of bills and tasks always show." checked={state.settings.amounts} disabled={saving} onChange={(amounts) => void choose({ amounts })} />
              </section>
              <PlanSection title="Your devices" action={<button type="button" className="planLink" disabled={busy} onClick={() => void test()}>Send a test</button>}>
                <ul className="card planCardList">
                  {state.devices.map((device) => (
                    <li key={device.id} className="flex items-center justify-between gap-4 py-3">
                      <span className="min-w-0">
                        <span className="block break-words text-sm font-semibold text-on-surface">{device.id === mine?.id ? `This ${thing}` : device.name}</span>
                        <span className="block text-xs text-on-surface-soft">{device.id === mine?.id ? `${device.name}. ` : ""}Since {dayAndMonth(device.since)}</span>
                      </span>
                      <button type="button" className="planLink min-h-10 shrink-0" disabled={busy} aria-label={`Turn off ${device.id === mine?.id ? `this ${thing}` : device.name}`} onClick={() => void turnOff(device)}>Turn off</button>
                    </li>
                  ))}
                </ul>
              </PlanSection>
            </>
          ) : null}
          <p className="text-sm text-on-surface-soft">Signing out on a device turns it off there. Your reminder emails stay as they are; you can change them in <Link href="/settings/preferences" className="planLink">Preferences</Link>.</p>
        </>
      ) : null}
    </div>
  );
}

function TurnOn({ support, thing, busy, onTurnOn }: { support: PushSupport; thing: string; busy: boolean; onTurnOn: () => void }) {
  if (support === "needs-home-screen") {
    return (
      <section aria-label="Turn on" className="card grid gap-3 text-sm text-on-surface">
        <h2 className="planHeading">First, add Expenses to your home screen</h2>
        <p className="text-on-surface-soft">An iPhone or iPad only allows notifications from apps on the home screen. It needs iOS 16.4 or later.</p>
        <ol className="grid list-decimal gap-2 pl-5">
          <li>Open this page in Safari and tap <strong>Share</strong>.</li>
          <li>Choose <strong>Add to Home Screen</strong>.</li>
          <li>Open Expenses from its new icon and come back here.</li>
        </ol>
      </section>
    );
  }
  if (support !== "ready") {
    const blocked = support === "blocked";
    return (
      <section aria-label="Turn on" className="planNotice">
        <h2 className="planHeading">{blocked ? `Notifications are blocked on this ${thing}` : "This browser cannot show notifications"}</h2>
        <p className="text-sm text-on-surface-soft">
          {blocked ? `Open the settings of your ${thing === "phone" ? "phone" : "browser"}, find Expenses or this site under Notifications, and allow them. Then come back here.` : "Try Chrome, Edge, Firefox or Safari, and keep it up to date. A private window will not do."}
        </p>
      </section>
    );
  }
  return (
    <section aria-label="Turn on" className="card grid justify-items-start gap-3">
      <h2 className="planHeading">Get reminders on this {thing}</h2>
      <p className="text-sm text-on-surface-soft">Your {thing} will ask if Expenses may send notifications. Choose Allow.</p>
      <Button disabled={busy} onClick={onTurnOn}>{busy ? "Turning on" : `Turn on for this ${thing}`}</Button>
    </section>
  );
}
