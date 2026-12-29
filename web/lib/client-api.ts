import { useSession } from "next-auth/react";
import { useCallback } from "react";
import {
  getCachedData,
  queuePendingTransaction,
  setCachedData,
  type JsonValue,
  type PendingTransactionPayload,
} from "./offline-db";
import { ApiRequestError } from "./api-error";
import { newIdempotencyKey } from "./idempotency";
import { deviceUser } from "./device-user";
import { noteLiveFigures, noteSavedFigures } from "./saved-figures";

function isLoopbackHostname(hostname: string) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

export function getApiBaseUrl() {
  const configuredBaseUrl = process.env.NEXT_PUBLIC_API_BASE_URL?.trim() || "http://localhost:8080";

  if (typeof window === "undefined") {
    return configuredBaseUrl;
  }

  if (configuredBaseUrl.startsWith("/")) {
    return configuredBaseUrl.replace(/\/$/, "");
  }

  const configuredUrl = new URL(configuredBaseUrl);
  const browserHostname = window.location.hostname;

  if (isLoopbackHostname(configuredUrl.hostname) && !isLoopbackHostname(browserHostname)) {
    configuredUrl.hostname = browserHostname;
    return configuredUrl.toString().replace(/\/$/, "");
  }

  return configuredBaseUrl;
}

function unreachableApiMessage(baseUrl: string) {
  return `Could not reach the API at ${baseUrl}. Make sure the Go API is running and your web env is using NEXT_PUBLIC_API_BASE_URL.`;
}

function isPendingTransactionPayload(value: unknown): value is PendingTransactionPayload {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type ApiCallOptions = {
  method?: string;
  body?: JsonValue | Record<string, JsonValue | undefined>;
  headers?: Record<string, string>;
  /** False for one-off reads, such as a search, that should leave no copy on the device. */
  keepCopy?: boolean;
};

type PendingTransactionResult = PendingTransactionPayload & {
  id: string;
  isPending: true;
};

async function performApiCall<T>(
  token: string,
  path: string,
  options?: ApiCallOptions,
  userId?: string,
): Promise<T> {
  const baseUrl = getApiBaseUrl();
  const url = `${baseUrl}${path}`;
  const isGet = !options?.method || options.method === "GET";

  if (!isGet) {
    // Mutation: POST/PUT/DELETE
    const createsEntry = path === "/v1/transactions" && options.method === "POST";
    // Chosen before the first attempt, not when queueing: the request that fails
    // may still have reached the server, and only a key it already saw lets the
    // later upload be recognised as the same entry.
    const headers: Record<string, string> = createsEntry
      ? { "X-Idempotency-Key": newIdempotencyKey(), ...options.headers }
      : { ...options.headers };
    let response: Response;
    try {
      response = await fetch(url, {
        method: options.method,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...headers,
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        credentials: "include",
      });
    } catch (error) {
      if (error instanceof TypeError) {
        // If posting a transaction, queue it offline
        if (createsEntry && isPendingTransactionPayload(options.body)) {
          let localId: string;
          try {
            // Opened offline there is no session to ask, but the device still
            // knows who has not signed out. Unowned, it would be offered to
            // whoever signs in next.
            const owner = userId ?? deviceUser() ?? undefined;
            localId = await queuePendingTransaction(options.body, { idempotencyKey: headers["X-Idempotency-Key"], userId: owner });
          } catch {
            throw new Error("You are offline and this device could not keep the entry. Leave this form open and try again when you are connected.");
          }
          const pendingResult: PendingTransactionResult = {
            id: localId,
            ...options.body,
            isPending: true,
          };
          return pendingResult as T;
        }
        throw new Error(unreachableApiMessage(baseUrl));
      }
      throw error;
    }

    if (!response.ok) {
      const text = (await response.text()).trim();
      throw new ApiRequestError(text || `API error: ${response.status}`, response.status);
    }

    if (response.status === 204) {
      return undefined as T;
    }

    const text = await response.text();
    if (!text) {
      return undefined as T;
    }

    return JSON.parse(text) as T;
  } else {
    // Query: GET
    let response: Response;
    try {
      response = await fetch(url, {
        method: "GET",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        credentials: "include",
      });

      if (response.ok) {
        const text = await response.text();
        if (text) {
          const json = JSON.parse(text);
          // Only once it is known whose response it is.
          if (userId && options?.keepCopy !== false) void setCachedData(userId, path, json);
          noteLiveFigures(path);
          return json as T;
        }
      }
    } catch (error) {
      if (error instanceof TypeError) {
        // Unreachable: fall back to the copy saved for the person this device
        // belongs to. Signed out, it belongs to nobody.
        const owner = deviceUser();
        const cached = owner && (!userId || userId === owner) ? await getCachedData<T>(owner, path) : null;
        if (cached) {
          noteSavedFigures(path, cached.timestamp);
          return cached.data;
        }
        throw new Error(unreachableApiMessage(baseUrl));
      }
      throw error;
    }

    // Handle non-200 responses
    if (response && !response.ok) {
      const text = (await response.text()).trim();
      throw new ApiRequestError(text || `API error: ${response.status}`, response.status);
    }

    return undefined as T;
  }
}

/**
 * Hook version for components - returns a function that can be called in useEffect/handlers
 * Automatically uses current session token
 */
export function useApiCall() {
  const { data: session } = useSession();

  return useCallback(
    async function boundApiCall<T>(
      path: string,
      options?: ApiCallOptions
    ): Promise<T> {
      return performApiCall<T>(session?.accessToken ?? "", path, options, session?.user?.id);
    },
    [session?.accessToken, session?.user?.id]
  );
}

/**
 * Standalone function for one-off calls where you have the token
 * Use sparingly - prefer useApiCall hook
 */
export async function apiCallWithToken<T>(
  token: string,
  path: string,
  options?: ApiCallOptions
): Promise<T> {
  return performApiCall<T>(token, path, options);
}
