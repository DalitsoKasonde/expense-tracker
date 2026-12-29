"use client";

import { useEffect } from "react";
import { useSession } from "next-auth/react";
import { readSessionState } from "@/lib/browser-auth";
import { claimDevice, releaseDevice } from "@/lib/device-data";
import { deviceUser, hasUnownedItems, isDeviceUserEvent, signOutPending } from "@/lib/device-user";
import { reloadPage } from "@/lib/page-navigation";
import { forgetUserCurrency } from "@/lib/use-user-currency";

/** Keeps what is saved on this device in step with who is signed in on it. */
export function DeviceDataGuard() {
  const { data: session, status } = useSession();
  const userId = session?.user?.id;

  useEffect(() => {
    // SignOutGate is closing the device; claiming it now would reopen it.
    if (signOutPending()) return;

    if (userId) {
      if (deviceUser() !== userId) forgetUserCurrency();
      void claimDevice(userId);
      return;
    }
    if (status !== "unauthenticated") return;

    let ignore = false;
    const releaseIfEnded = async () => {
      if (!deviceUser() && !hasUnownedItems()) return;
      // "unauthenticated" is also what being offline looks like, so ask.
      const state = await readSessionState();
      if (!ignore && state === "signed-out" && !signOutPending()) await releaseDevice();
    };
    const check = () => void releaseIfEnded();
    check();
    window.addEventListener("online", check);
    return () => {
      ignore = true;
      window.removeEventListener("online", check);
    };
  }, [status, userId]);

  useEffect(() => {
    if (!userId) return;
    // This page still shows userId's figures. It must not once they have signed
    // out in another tab, or when the back button revives it afterwards.
    const reloadIfNotTheirs = () => {
      if (deviceUser() !== userId && !signOutPending()) reloadPage();
    };
    const onStorage = (event: StorageEvent) => {
      if (isDeviceUserEvent(event)) reloadIfNotTheirs();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) reloadIfNotTheirs();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [userId]);

  return null;
}
