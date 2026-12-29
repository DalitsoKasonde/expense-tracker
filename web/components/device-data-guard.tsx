"use client";

import { useEffect, useRef } from "react";
import { useSession } from "next-auth/react";
import { readSessionState } from "@/lib/browser-auth";
import { claimDevice, releaseDevice, saveHomeForOffline } from "@/lib/device-data";
import { deviceUser, hasUnownedItems, isDeviceUserEvent, signOutPending } from "@/lib/device-user";
import { onPublicPage, reloadPage, replaceWithLogin } from "@/lib/page-navigation";
import { forgetUserCurrency } from "@/lib/use-user-currency";

/** Keeps what is saved on this device in step with who is signed in on it. */
export function DeviceDataGuard() {
  const { data: session, status } = useSession();
  // Run out, though next-auth still calls it authenticated.
  const expired = Boolean(session?.expired);
  const userId = expired ? undefined : session?.user?.id;

  const showedSomeone = useRef(false);

  useEffect(() => {
    if (userId) showedSomeone.current = true;
    // SignOutGate is closing the device; claiming it now would reopen it.
    if (signOutPending()) return;

    if (userId) {
      if (deviceUser() !== userId) forgetUserCurrency();
      void claimDevice(userId).then(() => saveHomeForOffline(userId));
      return;
    }
    if (status !== "unauthenticated" && !expired) return;

    let ignore = false;
    const releaseIfEnded = async () => {
      const asked = deviceUser();
      if (!asked && !hasUnownedItems()) return;
      // "unauthenticated" is also what being offline looks like, so ask.
      const state = await readSessionState();
      // Someone may have signed in from another tab while the answer was coming.
      if (!ignore && state === "signed-out" && deviceUser() === asked && !signOutPending()) {
        await releaseDevice();
        // Left open, the page would go on showing their figures and queue new
        // entries under nobody.
        if (asked && !onPublicPage()) replaceWithLogin();
      }
    };
    const check = () => void releaseIfEnded();
    check();
    window.addEventListener("online", check);
    return () => {
      ignore = true;
      window.removeEventListener("online", check);
    };
  }, [expired, status, userId]);

  useEffect(() => {
    if (!userId) return;
    // This page still shows userId's figures. It must not once they have signed
    // out in another tab. While that is pending, SignOutGate covers it instead.
    const onStorage = (event: StorageEvent) => {
      if (isDeviceUserEvent(event) && deviceUser() !== userId && !signOutPending()) reloadPage();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [userId]);

  useEffect(() => {
    // The back button can revive a page exactly as it was left. It was asleep
    // for anything that happened since, a pending sign-out included.
    let leftWith: string | null = null;
    const onPageHide = () => {
      leftWith = deviceUser();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      const now = deviceUser();
      // With storage blocked both read as nobody, so a page that was showing
      // someone is always asked for again.
      if (event.persisted && (now !== leftWith || (!now && showedSomeone.current))) reloadPage();
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  return null;
}
