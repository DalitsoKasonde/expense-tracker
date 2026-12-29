"use client";

import { useSession } from "next-auth/react";
import { useEffect, useRef, useState } from "react";
import { useApiCall } from "./client-api";

export type UserPreferences = {
  defaultCurrency?: string;
};

const FALLBACK_CURRENCY = "ZMW";

let cachedCurrency: string | null = null;
let currencyRequest: Promise<string> | null = null;

function normalizeCurrency(value?: string | null) {
  return value || FALLBACK_CURRENCY;
}

export function primeUserCurrency(currency?: string | null) {
  cachedCurrency = normalizeCurrency(currency);
}

/** For when someone else signs in without a page load in between. */
export function forgetUserCurrency() {
  cachedCurrency = null;
  currencyRequest = null;
}

async function resolveUserCurrency(fetcher: <T>(path: string) => Promise<T>) {
  if (cachedCurrency) {
    return cachedCurrency;
  }

  if (!currencyRequest) {
    const request: Promise<string> = fetcher<UserPreferences>("/v1/user/preferences")
      .then((prefs) => normalizeCurrency(prefs?.defaultCurrency))
      .catch(() => FALLBACK_CURRENCY)
      .then((nextCurrency) => {
        // Forgotten while in flight: the answer is the previous person's.
        if (currencyRequest === request) {
          cachedCurrency = nextCurrency;
          currencyRequest = null;
        }
        return nextCurrency;
      });
    currencyRequest = request;
  }

  return currencyRequest;
}

export function useUserCurrency() {
  const { data: session } = useSession();
  const apiCall = useApiCall();
  const apiCallRef = useRef(apiCall);
  apiCallRef.current = apiCall;
  const [currency, setCurrency] = useState(() => cachedCurrency ?? FALLBACK_CURRENCY);
  const [loading, setLoading] = useState(!cachedCurrency);

  useEffect(() => {
    if (!session?.accessToken) {
      setCurrency(FALLBACK_CURRENCY);
      setLoading(false);
      return;
    }

    let ignore = false;
    void resolveUserCurrency(apiCallRef.current).then((nextCurrency) => {
      if (!ignore) {
        setCurrency(nextCurrency);
        setLoading(false);
      }
    });

    return () => {
      ignore = true;
    };
  }, [session?.accessToken]);

  return { currency, loading };
}
