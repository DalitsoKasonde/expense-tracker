import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useAssetDashboard } from "./use-asset-dashboard";

const apiCall = vi.hoisted(() => vi.fn());
const session = { data: { accessToken: "t" } };
vi.mock("next-auth/react", () => ({ useSession: () => session }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => apiCall }));
vi.mock("./use-user-currency", () => ({ useUserCurrency: () => ({ currency: "ZMW", loading: false }) }));

beforeEach(() => {
  apiCall.mockReset().mockImplementation((path: string) => {
    if (path === "/v1/assets") return Promise.resolve([{ id: "usd-bond", currency: "USD" }]);
    const currency = path.split("currency=")[1];
    return Promise.resolve({ currency, assets: [{ assetId: currency === "USD" ? "usd-bond" : "zmw-bond" }] });
  });
});

it("finds an investment held in another currency, never calling it missing on the way", async () => {
  const seen: Array<{ loading: boolean; found: boolean; loaded: boolean }> = [];
  const { result } = renderHook(() => {
    const value = useAssetDashboard("usd-bond");
    seen.push({ loading: value.loading, found: Boolean(value.asset), loaded: Boolean(value.data) });
    return value;
  });
  await waitFor(() => expect(result.current.asset).toBeTruthy());
  expect(result.current.data?.currency).toBe("USD");
  expect(seen.filter((state) => state.loaded && !state.loading && !state.found)).toEqual([]);
});

it("does not look further when the investment is in the reporting currency", async () => {
  const { result } = renderHook(() => useAssetDashboard("zmw-bond"));
  await waitFor(() => expect(result.current.asset).toBeTruthy());
  expect(apiCall).not.toHaveBeenCalledWith("/v1/assets");
});

it("settles on not found for an investment that does not exist", async () => {
  const { result } = renderHook(() => useAssetDashboard("nothing"));
  await waitFor(() => expect(apiCall).toHaveBeenCalledWith("/v1/assets"));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.asset).toBeNull();
});
