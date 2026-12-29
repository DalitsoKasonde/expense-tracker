import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiRequestError } from "@/lib/api-error";
import { missingRows } from "@/lib/imports";
import ImportDetailPage from "./[id]/page";
import PreviewPage from "./[id]/preview/page";
import ImportPage from "./page";

const apiCall = vi.hoisted(() => vi.fn());
const push = vi.hoisted(() => vi.fn());
const session = vi.hoisted(() => ({ data: { accessToken: "t" } as { accessToken: string } | null, status: "authenticated" }));
vi.mock("next-auth/react", () => ({ useSession: () => session }));
vi.mock("@/lib/client-api", () => ({ useApiCall: () => apiCall }));
const reloadPage = vi.hoisted(() => vi.fn());
vi.mock("@/lib/page-navigation", () => ({ reloadPage }));
vi.mock("next/navigation", () => ({ useParams: () => ({ id: "imp-1" }), useRouter: () => ({ push }) }));

const row = (id: number, entryKind: string, amount: number) => ({
  id: `row-${id}`,
  rawData: { label: `Label ${id}`, approximateDate: "2024-01-15" },
  mapped: { entryKind, amount, currency: "ZMW" },
});
const base = { id: "imp-1", fileName: "2024.xlsx", createdAt: "2026-12-01T10:00:00Z" };

beforeEach(() => {
  apiCall.mockReset();
  push.mockReset();
  reloadPage.mockReset();
  Object.assign(session, { data: { accessToken: "t" }, status: "authenticated" });
});

it("says the history could not be loaded instead of showing it as empty", async () => {
  apiCall.mockRejectedValueOnce(new Error("no connection")).mockResolvedValueOnce([]);
  render(<ImportPage />);
  expect(await screen.findByText("no connection")).toBeInTheDocument();
  expect(screen.queryByText("No imports yet")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByText("No imports yet")).toBeInTheDocument();
});

it("does not call the history empty before the sign-in is known", () => {
  Object.assign(session, { data: null, status: "loading" });
  render(<ImportPage />);
  expect(screen.getByRole("status", { name: "Loading" })).toBeInTheDocument();
  expect(screen.queryByText("No imports yet")).not.toBeInTheDocument();
});

it("points out an older import that left rows behind", async () => {
  apiCall.mockResolvedValue([
    { ...base, status: "confirmed", rowCount: 360, recordedCount: 357 },
    { ...base, id: "imp-2", status: "confirmed", rowCount: 10, recordedCount: 10 },
  ]);
  render(<ImportPage />);
  expect(await screen.findByText("3 of 360 rows were not recorded")).toBeInTheDocument();
  expect(screen.getAllByText(/not recorded/)).toHaveLength(1);
});

it("previews every row with totals by kind, and savings are not called expenses", async () => {
  const rows = [
    ...Array.from({ length: 12 }, (_, index) => row(index, "expense_living", 1_000)),
    row(12, "income_earned", 50_000),
    row(13, "saving_transfer", 7_000),
  ];
  apiCall.mockResolvedValue({ ...base, status: "ready_to_confirm", rows });
  render(<PreviewPage />);
  expect(await screen.findByText("Expense (12)")).toBeInTheDocument();
  expect(screen.getByText("Savings (1)")).toBeInTheDocument();
  expect(screen.getByText("ZMW 120.00")).toBeInTheDocument();
  expect(within(screen.getByRole("table")).getAllByRole("row")).toHaveLength(15);
});

it("shows why nothing was imported, and lets the person try again", async () => {
  apiCall.mockImplementation((path: string) =>
    path.endsWith("/confirm")
      ? Promise.reject(new ApiRequestError("Nothing was imported: rename it.", 400))
      : Promise.resolve({ ...base, status: "ready_to_confirm", rows: [row(1, "expense_living", 100)] }));
  render(<PreviewPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Import 1 row" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Nothing was imported: rename it.");
  expect(push).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Import 1 row" })).toBeEnabled();
});

it("asks before undoing an import", async () => {
  apiCall.mockResolvedValue({ ...base, status: "confirmed", rowCount: 2, recordedCount: 2 });
  render(<ImportDetailPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Undo import" }));
  expect(apiCall).toHaveBeenCalledTimes(1);
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Undo import" }));
  await waitFor(() => expect(push).toHaveBeenCalledWith("/import"));
  expect(apiCall).toHaveBeenCalledWith("/v1/imports/imp-1/undo", { method: "POST" });
});

it("tells a missing import from one that could not be loaded", async () => {
  apiCall.mockRejectedValue(new ApiRequestError("import not found", 404));
  render(<ImportDetailPage />);
  expect(await screen.findByText("Import not found")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
});

it("offers sign-in again when there is no usable sign-in", () => {
  Object.assign(session, { data: null, status: "unauthenticated" });
  render(<ImportPage />);
  expect(screen.getByText(/sign-in could not be confirmed/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(reloadPage).toHaveBeenCalledOnce();
});

it("keeps a preview on screen when loading it again fails", async () => {
  apiCall
    .mockResolvedValueOnce({ ...base, status: "ready_to_confirm", rows: [row(1, "expense_living", 100)] })
    .mockRejectedValueOnce(new Error("no connection"));
  const { rerender } = render(<PreviewPage />);
  await screen.findByText("Label 1");
  session.data = { accessToken: "renewed" };
  rerender(<PreviewPage />);
  await waitFor(() => expect(apiCall).toHaveBeenCalledTimes(2));
  await act(async () => {});
  expect(screen.getByText("Label 1")).toBeInTheDocument();
});

it("does not offer to import a workbook that is already confirmed", async () => {
  apiCall.mockResolvedValue({ ...base, status: "confirmed", rows: [row(1, "expense_living", 100)] });
  render(<PreviewPage />);
  await screen.findByText("Label 1");
  expect(screen.queryByRole("button", { name: /^Import/ })).not.toBeInTheDocument();
});

it("counts missing rows only for a confirmed import that knows its counts", () => {
  expect(missingRows({ ...base, status: "confirmed", rowCount: 5, recordedCount: 3 })).toBe(2);
  expect(missingRows({ ...base, status: "undone", rowCount: 5, recordedCount: 3 })).toBe(0);
  expect(missingRows({ ...base, status: "confirmed" })).toBe(0);
});

it("points to the workbook's rows, not to undoing, when some are missing", async () => {
  apiCall.mockResolvedValue({ ...base, status: "confirmed", rowCount: 5, recordedCount: 3 });
  render(<ImportDetailPage />);
  expect(await screen.findByText(/2 of the 5 rows/)).toHaveTextContent("add what is missing yourself");
  expect(screen.getByRole("link", { name: /workbook’s rows/ })).toHaveAttribute("href", "/import/imp-1/preview");
});
