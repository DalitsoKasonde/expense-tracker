import { termBetween, yearlyRate, type BondTerms } from "@/lib/bond-form";
import { Button } from "@/components/ui";
import { formatMoney } from "@/lib/format-money";

/** What the certificate says. The yearly rate and the term follow from it, so neither is asked for. */
export function NewBondFields({
  terms,
  principalMinor,
  currency,
  onChange,
}: {
  terms: BondTerms;
  principalMinor: number;
  currency: string;
  onChange: (changed: Partial<BondTerms>) => void;
}) {
  const rate = yearlyRate(principalMinor, terms);
  const term = termBetween(terms.issueDate, terms.maturityDate);
  const feeMinor = Math.round((Number.parseFloat(terms.purchaseFee || "0") || 0) * 100);

  return (
    <>
      <div className="splitFields items-start">
        <div className="field">
          <label htmlFor="couponAmount">Coupon each time, before tax ({currency})</label>
          <input id="couponAmount" type="number" min="0" step="0.01" value={terms.couponAmount} onChange={(event) => onChange({ couponAmount: event.target.value })} required />
          <span className="field-hint">{rate === null ? "What one payment comes to. The yearly rate is worked out from it." : `That is ${rate.toFixed(2)}% a year.`}</span>
        </div>
        <div className="field">
          <label htmlFor="couponFrequency">How often it pays</label>
          <select id="couponFrequency" value={terms.couponFrequency} onChange={(event) => onChange({ couponFrequency: event.target.value })}>
            <option value="2">Twice a year</option>
            <option value="1">Once a year</option>
            <option value="4">Every 3 months</option>
            <option value="12">Every month</option>
          </select>
        </div>
      </div>
      <div className="splitFields items-start">
        <div className="field">
          <label htmlFor="issueDate">Start date</label>
          <input id="issueDate" type="date" value={terms.issueDate} onChange={(event) => onChange({ issueDate: event.target.value })} required />
        </div>
        <div className="field">
          <label htmlFor="maturityDate">Maturity date</label>
          <input id="maturityDate" type="date" min={terms.issueDate} value={terms.maturityDate} onChange={(event) => onChange({ maturityDate: event.target.value })} required />
          <span className="field-hint">{term ? `${term}.` : "When you get the principal back."}</span>
        </div>
      </div>
      <div className="field">
        <label htmlFor="purchaseFee">Purchase charge / fee ({currency})</label>
        <input id="purchaseFee" type="number" min="0" step="0.01" value={terms.purchaseFee} onChange={(event) => onChange({ purchaseFee: event.target.value })} />
        <span className="field-hint">Total cost: {formatMoney(principalMinor + feeMinor, currency)}</span>
      </div>
      <p className="muted">Each coupon is yours to spend or reinvest as you like. None of it is counted as reinvested.</p>
    </>
  );
}

/** Takes the place of the new bond's details when its code is one already held: they are known. */
export function AlreadyHeldBond({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="grid justify-items-start gap-3" role="status">
      <p className="text-sm text-on-surface">You already have this bond. What you buy now is added to it: coupons due from the day you buy go up, and so does what you get back at maturity.</p>
      <Button size="sm" onClick={onAdd}>Add to this bond</Button>
    </div>
  );
}
