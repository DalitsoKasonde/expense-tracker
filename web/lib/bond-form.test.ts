import { describe, expect, it } from "vitest";
import { bondLabel, bondWithCode, emptyBondTerms, newBondRequest, termBetween, yearlyRate } from "./bond-form";

const terms = { ...emptyBondTerms("2026-11-23"), couponAmount: "115.37", maturityDate: "2046-11-23" };
const bond = { code: " ZM1 ", principalMinor: 100_000, currency: "ZMW", cashAccountId: "a", historicalBackfill: false };

describe("a new bond", () => {
  it("has its yearly rate worked out from one coupon", () => {
    expect(yearlyRate(100_000, terms)).toBeCloseTo(23.074);
    expect(yearlyRate(100_000, { ...terms, couponFrequency: "1" })).toBeCloseTo(11.537);
    expect(yearlyRate(0, terms)).toBeNull();
  });

  it.each([
    ["2026-11-23", "2046-11-23", "20 years"],
    ["2026-11-23", "2027-11-23", "1 year"],
    ["2026-01-01", "2029-01-19", "Just over 3 years"],
    ["2026-11-23", "2028-05-23", "1 year and 6 months"],
    ["2028-02-29", "2030-02-28", "Just over 1 year and 11 months"],
    ["2026-11-23", "2026-12-01", "Less than a month"],
    ["2026-11-23", "2026-11-23", ""],
    ["2026-11-23", "", ""],
  ])("from %s to %s lasts %s", (from, to, length) => expect(termBetween(from, to)).toBe(length));

  it("is sent with the coupon as typed and nothing reinvested", () => {
    expect(newBondRequest(terms, bond)).toMatchObject({ name: "ZM1", symbol: "ZM1", couponAmountMinor: 11_537, couponRateBps: 2307, reinvestmentCutoffDate: "2026-11-23", cashAccountId: "a" });
    expect(newBondRequest(terms, { ...bond, historicalBackfill: true })).toMatchObject({ cashAccountId: undefined, historicalBackfill: true });
  });

  it("refuses what cannot be right", () => {
    expect(() => newBondRequest(terms, { ...bond, code: " " })).toThrow("bond code");
    expect(() => newBondRequest({ ...terms, couponAmount: "1000" }, bond)).toThrow("less than the amount invested");
    expect(() => newBondRequest({ ...terms, maturityDate: "2026-11-23" }, bond)).toThrow("maturity date");
  });
});

it("does not say a bond's code twice", () => {
  expect(bondLabel({ name: "ZM1", symbol: "ZM1" })).toBe("ZM1");
  expect(bondLabel({ name: "GRZ 5 year", symbol: "ZM1" })).toBe("GRZ 5 year (ZM1)");
});

describe("a code typed for a new bond", () => {
  const held = [{ name: "My bond", symbol: "ZM1000007659" }, { name: "zm2", symbol: null }];

  it("is recognised as a bond already held, however it is typed", () => {
    expect(bondWithCode(held, " zm1000 007659 ")).toBe(held[0]);
    expect(bondWithCode(held, "ZM2")).toBe(held[1]);
  });

  it("is a new bond until the whole code matches", () => {
    expect(bondWithCode(held, "ZM100000765")).toBeUndefined();
    expect(bondWithCode([{ name: "", symbol: "" }], " ")).toBeUndefined();
  });
});
