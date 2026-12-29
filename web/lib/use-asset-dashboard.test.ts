import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useAssetDashboard } from "./use-asset-dashboard";

const apiCall = vi.hoisted(() => vi.fn());
const preference = vi.hoisted(() => ({ currency: "ZMW", loading: false }));
const session = vi.hoisted(() => ({ data: { accessToken: "t" } as { accessToken: string } | null, status: "authenticated" }));
const reloadPage = vi.hoisted(() => vi.fn());
vi.mock("@/lib/page-navigation", () => ({ reloadPage }));
vi.mock("next-auth/react", () => ({ useSession: () => session }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => apiCall }));
vi.mock("./use-user-currency", () => ({ useUserCurrency: () => preference }));

beforeEach(() => {
  Object.assign(session, { data: { accessToken: "t" }, status: "authenticated" });
  reloadPage.mockReset();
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

it("reports a failed lookup as a failure, and finds the investment on retry", async () => {
  const working = apiCall.getMockImplementation()!;
  apiCall.mockImplementation((path: string) => (path === "/v1/assets" ? Promise.reject(new Error("no connection")) : working(path)));
  const { result } = renderHook(() => useAssetDashboard("usd-bond"));
  await waitFor(() => expect(result.current.error).toBe("no connection"));
  expect(result.current.loading).toBe(false);

  apiCall.mockImplementation(working);
  act(() => result.current.retry());
  await waitFor(() => expect(result.current.asset).toBeTruthy());
  expect(result.current.error).toBeNull();
});

it("reports a dashboard that never loaded as a failure, not a missing investment", async () => {
  apiCall.mockRejectedValue(new Error("server unavailable"));
  const { result } = renderHook(() => useAssetDashboard("zmw-bond"));
  await waitFor(() => expect(result.current.error).toBe("server unavailable"));
});

it("keeps loading while the preferred currency is still on its way", async () => {
  preference.loading = true;
  const { result, rerender } = renderHook(() => useAssetDashboard("zmw-bond"));
  expect(result.current).toMatchObject({ loading: true, asset: null });
  preference.loading = false;
  rerender();
  await waitFor(() => expect(result.current.asset).toBeTruthy());
});

it.each([
  ["has ended", { data: null, status: "unauthenticated" }],
  ["could not be renewed", { data: { accessToken: "" }, status: "authenticated" }],
])("says so instead of loading forever when the sign-in %s", async (_case, state) => {
  Object.assign(session, state);
  const { result } = renderHook(() => useAssetDashboard("zmw-bond"));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current.error).toMatch(/sign-in could not be confirmed/);
  expect(apiCall).not.toHaveBeenCalled();
  act(() => result.current.retry());
  expect(reloadPage).toHaveBeenCalledOnce();
});

it("keeps loading while the sign-in is still being checked", () => {
  Object.assign(session, { data: null, status: "loading" });
  const { result } = renderHook(() => useAssetDashboard("zmw-bond"));
  expect(result.current).toMatchObject({ loading: true, error: null });
});
