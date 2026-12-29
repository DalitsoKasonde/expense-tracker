"use client";

import type { ReactNode } from "react";
import { SessionProvider } from "next-auth/react";
import { DeviceDataGuard } from "@/components/device-data-guard";
import { SignOutGate } from "@/components/sign-out-gate";

export function Providers({ children }: { children: ReactNode }) {
  return (
    <SessionProvider>
      {/* Before the pages, so the device is filed under the right person by the
          time anything on them saves or reads. */}
      <DeviceDataGuard />
      <SignOutGate>{children}</SignOutGate>
    </SessionProvider>
  );
}

