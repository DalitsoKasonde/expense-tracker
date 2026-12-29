export type LoanAmounts = {
  currency?: string;
  totalRemainingBalance: number;
  remainingPrincipal: number;
  outstandingInterest: number;
  outstandingFees: number;
};

export type LoanTotal = { currency: string; outstanding: number; principal: number; costs: number };

/**
 * What is owed, one total per currency, the person's own first.
 *
 * Never one figure: there is no approved exchange rate to add them with. The
 * person's own currency is always present, so owing nothing reads as zero.
 */
export function loanTotals(loans: LoanAmounts[], ownCurrency: string): LoanTotal[] {
  const totals = new Map<string, LoanTotal>([[ownCurrency, { currency: ownCurrency, outstanding: 0, principal: 0, costs: 0 }]]);
  for (const loan of loans) {
    const currency = loan.currency ?? ownCurrency;
    const total = totals.get(currency) ?? { currency, outstanding: 0, principal: 0, costs: 0 };
    total.outstanding += loan.totalRemainingBalance;
    total.principal += loan.remainingPrincipal;
    total.costs += loan.outstandingInterest + loan.outstandingFees;
    totals.set(currency, total);
  }
  const [own, ...others] = [...totals.values()];
  const owed = others.filter((total) => total.outstanding > 0).sort((a, b) => a.currency.localeCompare(b.currency));
  // Someone who owes only in another currency does not need a row of zeros.
  return own.outstanding === 0 && owed.length ? owed : [own, ...owed];
}
