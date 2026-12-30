import { describe, expect, it } from "vitest";
import { billDueText, billEntry, typedAmount, type BillToPay } from "./bills";

describe("bills", () => {
  it("says how late a bill is, and how many more have gone by", () => {
    const today = "2026-12-30";
    expect(billDueText({ nextDue: "2026-12-31", overdueCount: 0 }, today)).toBe("Due tomorrow");
    expect(billDueText({ nextDue: "2026-12-01", overdueCount: 1 }, today)).toBe("Was due Tue 1 Dec");
    expect(billDueText({ nextDue: "2026-10-01", overdueCount: 3 }, today)).toBe("Was due Thu 1 Oct, and 2 more since");
  });

  it("writes an amount without passing it through a fraction", () => {
    expect([typedAmount(350000), typedAmount(29), typedAmount(null), typedAmount(100000000000001)]).toEqual(["3500.00", "0.29", "", "1000000000000.01"]);
  });

  it("never offers the bill's figure in another currency, or a category that is gone", () => {
    const bill: BillToPay = { id: "b", name: "Netflix", amountMinor: 1299, currency: "USD", accountId: null, categoryId: "fun", dueDate: "2027-01-01" };
    expect(billEntry(bill, { currency: "USD" }, [{ id: "fun" }])).toEqual({ amount: "12.99", categoryId: "fun", note: "Netflix" });
    expect(billEntry(bill, { currency: "ZMW" }, [])).toEqual({ amount: "", categoryId: "", note: "Netflix" });
  });
});
