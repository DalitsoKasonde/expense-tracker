"use client";

import { useEffect, useRef, useState } from "react";
import { useSession } from "next-auth/react";
import { useApiCall } from "@/lib/client-api";
import { reloadPage } from "@/lib/page-navigation";
import { useUnifiedDashboard } from "./use-unified-dashboard";

/**
 * The dashboard that contains one investment.
 *
 * The dashboard lists a single currency, so a dollar bond is missing from a
 * kwacha one. Before calling an investment missing, this looks up which currency
 * it is held in and loads that dashboard instead.
 */
export function useAssetDashboard(assetId: string) {
  const { data: session, status } = useSession();
  const apiCall = useApiCall();
  const apiCallRef = useRef(apiCall);
  apiCallRef.current = apiCall;
  // A null currency records that the lookup finished without finding it, which is
  // not the same as the lookup failing.
  const [lookup, setLookup] = useState<{ assetId: string; currency: string | null; failure?: string } | null>(null);
  const currency = lookup?.assetId === assetId ? lookup.currency : undefined;
  const { data, loading, error, reload } = useUnifiedDashboard(currency ?? undefined);

  const asset = data?.assets.find((item) => item.assetId === assetId) ?? null;
  const missing = Boolean(data) && !asset;
  const needsLookup = missing && !loading && currency === undefined;

  useEffect(() => {
    if (!needsLookup) return;
    let ignore = false;
    void apiCallRef.current<Array<{ id: string; currency: string }>>("/v1/assets")
      .then(
        (assets) => ({ assetId, currency: assets?.find((item) => item.id === assetId)?.currency ?? null }),
        (reason: unknown) => ({
          assetId,
          currency: null,
          failure: reason instanceof Error ? reason.message : "Failed to load this investment",
        }),
      )
      .then((result) => {
        if (!ignore) setLookup(result);
      });
    return () => {
      ignore = true;
    };
  }, [assetId, needsLookup]);

  // Still looking until the dashboard for the currency we found has arrived.
  const switching = missing && !error && Boolean(currency) && data?.currency !== currency;
  const lookupFailure = lookup?.assetId === assetId ? lookup.failure : undefined;
  // Only when there is nothing to show: a failed refresh keeps the last figures.
  // Without a token no request is ever sent, so neither figures nor an error would
  // arrive. A sign-in can also be "authenticated" with an empty token, when it
  // could not be renewed.
  const signedOut = status !== "loading" && !session?.accessToken;
  const signInError = signedOut && !data ? "Your sign-in could not be confirmed. Check your connection and try again." : null;
  const loadError = asset ? null : lookupFailure ?? error ?? signInError;
  const retry = () => {
    // Asking again needs a token; loading the page renews it or leads to sign-in.
    if (signedOut) reloadPage();
    else if (lookupFailure) setLookup(null);
    else reload();
  };
  // The dashboard is not "loading" until the session and preferred currency are
  // known. Nothing has been looked for yet, so nothing can be called missing.
  const notStarted = !data && !error && !signedOut;
  return { data, asset, loading: loading || notStarted || needsLookup || switching, error: loadError, reload, retry };
}
