"use client";

import { useEffect, useRef, useState } from "react";
import { useApiCall } from "@/lib/client-api";
import { useUnifiedDashboard } from "./use-unified-dashboard";

/**
 * The dashboard that contains one investment.
 *
 * The dashboard lists a single currency, so a dollar bond is missing from a
 * kwacha one. Before calling an investment missing, this looks up which currency
 * it is held in and loads that dashboard instead.
 */
export function useAssetDashboard(assetId: string) {
  const apiCall = useApiCall();
  const apiCallRef = useRef(apiCall);
  apiCallRef.current = apiCall;
  // A null currency records that the lookup finished without finding it.
  const [lookup, setLookup] = useState<{ assetId: string; currency: string | null } | null>(null);
  const currency = lookup?.assetId === assetId ? lookup.currency : undefined;
  const { data, loading, error, reload } = useUnifiedDashboard(currency ?? undefined);

  const asset = data?.assets.find((item) => item.assetId === assetId) ?? null;
  const missing = Boolean(data) && !asset;
  const needsLookup = missing && !loading && currency === undefined;

  useEffect(() => {
    if (!needsLookup) return;
    let ignore = false;
    void apiCallRef.current<Array<{ id: string; currency: string }>>("/v1/assets")
      .catch(() => null)
      .then((assets) => {
        if (!ignore) setLookup({ assetId, currency: assets?.find((item) => item.id === assetId)?.currency ?? null });
      });
    return () => {
      ignore = true;
    };
  }, [assetId, needsLookup]);

  // Still looking until the dashboard for the currency we found has arrived.
  const switching = missing && !error && Boolean(currency) && data?.currency !== currency;
  return { data, asset, loading: loading || needsLookup || switching, reload };
}
