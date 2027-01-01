import { addYearsToDate } from "./date-terms";

/** What someone knows about a bond they bought, as they type it. */
export type BondTerms = {
  couponAmount: string;
  couponFrequency: string;
  issueDate: string;
  maturityDate: string;
  purchaseFee: string;
};

/** The maturity starts empty: a guess there moves every coupon if it is not noticed. */
export function emptyBondTerms(issueDate: string): BondTerms {
  return { couponAmount: "", couponFrequency: "2", issueDate, maturityDate: "", purchaseFee: "0" };
}

const toMinor = (value: string) => Math.round((Number.parseFloat(value || "0") || 0) * 100);

/** What the coupons come to in a year, as a percentage of what was invested. Null until both are known. */
export function yearlyRate(principalMinor: number, { couponAmount, couponFrequency }: Pick<BondTerms, "couponAmount" | "couponFrequency">) {
  const couponMinor = toMinor(couponAmount);
  return principalMinor > 0 && couponMinor > 0 ? (couponMinor * Number(couponFrequency) * 100) / principalMinor : null;
}

const count = (number: number, what: string) => `${number} ${what}${number === 1 ? "" : "s"}`;

/** "15 years", or "Just over 3 years" when the certificate's date is not a round one. Empty until both dates make sense. */
export function termBetween(issueDate: string, maturityDate: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(issueDate) || !/^\d{4}-\d{2}-\d{2}$/.test(maturityDate) || maturityDate <= issueDate) return "";
  const [fromYear, fromMonth, fromDay] = issueDate.split("-").map(Number);
  const [toYear, toMonth, toDay] = maturityDate.split("-").map(Number);
  const months = (toYear - fromYear) * 12 + toMonth - fromMonth - (toDay < fromDay ? 1 : 0);
  if (months < 1) return "Less than a month";
  const years = Math.floor(months / 12);
  const rest = months % 12;
  const length = [years ? count(years, "year") : "", rest ? count(rest, "month") : ""].filter(Boolean).join(" and ");
  // 29 February to 28 February is a whole number of years too.
  const whole = toDay === fromDay || (rest === 0 && addYearsToDate(issueDate, years) === maturityDate);
  return whole ? length : `Just over ${length}`;
}

/** The body of a new bond, or an error in words the form can show. */
export function newBondRequest(
  terms: BondTerms,
  bond: { code: string; principalMinor: number; currency: string; cashAccountId?: string; historicalBackfill: boolean },
) {
  const code = bond.code.trim();
  const couponAmountMinor = toMinor(terms.couponAmount);
  const purchaseFeeMinor = toMinor(terms.purchaseFee);
  if (!code) throw new Error("Enter the bond code.");
  if (bond.principalMinor <= 0) throw new Error("Enter the amount invested, above zero.");
  if (couponAmountMinor < 0) throw new Error("The coupon cannot be negative.");
  if (couponAmountMinor >= bond.principalMinor) throw new Error("The coupon is what the bond pays you each time, so it has to be less than the amount invested.");
  if (purchaseFeeMinor < 0) throw new Error("The purchase fee cannot be negative.");
  if (!terms.maturityDate || terms.maturityDate <= terms.issueDate) throw new Error("The maturity date must be after the issue date.");
  return {
    name: code,
    symbol: code,
    currency: bond.currency,
    cashAccountId: bond.historicalBackfill ? undefined : bond.cashAccountId,
    principalMinor: bond.principalMinor,
    purchaseFeeMinor,
    couponAmountMinor,
    // For an API from before it took the amount, which would otherwise save a
    // bond that pays nothing.
    couponRateBps: Math.round((yearlyRate(bond.principalMinor, terms) ?? 0) * 100),
    issueDate: terms.issueDate,
    maturityDate: terms.maturityDate,
    couponFrequencyPerYear: Number.parseInt(terms.couponFrequency, 10),
    // From the first day, so none of it is counted as reinvested: that is
    // decided when the money arrives.
    reinvestmentCutoffDate: terms.issueDate,
    historicalBackfill: bond.historicalBackfill || undefined,
  };
}

/** A bond by its code, with the name it was given if that says something else. */
export function bondLabel({ name, symbol }: { name: string; symbol?: string | null }) {
  return !symbol || symbol === name ? name : `${name} (${symbol})`;
}

const bareCode = (code?: string | null) => (code ?? "").replace(/\s/g, "").toUpperCase();

/** The bond already held under a code. Bought again, it is more of that bond and not another one. */
export function bondWithCode<Bond extends { name: string; symbol?: string | null }>(bonds: Bond[], code: string) {
  const wanted = bareCode(code);
  return wanted ? bonds.find((bond) => bareCode(bond.symbol) === wanted || bareCode(bond.name) === wanted) : undefined;
}
