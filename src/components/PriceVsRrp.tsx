import { money } from '../context/AppContext';

/**
 * A small line under a price that compares it with Curaleaf's suggested patient price
 * (RRP): "Suggested £85.00 · +£10.00" above it, "Suggested £85.00 · −£5.00" below it. The sign and
 * the words carry the meaning; the tint only echoes them. Nothing shows when the RRP is
 * unknown or the price matches it to the penny.
 */
export default function PriceVsRrp({ price, rrp }: {
  /** What the line charges, in pounds (the line total, so per-pack price × packs). */
  price: number;
  /** Curaleaf's RRP for the same packs, in pounds. */
  rrp: number | null | undefined;
}) {
  if (typeof rrp !== 'number' || !Number.isFinite(rrp) || rrp <= 0 || !Number.isFinite(price)) return null;
  const rrpPence = Math.round(rrp * 100);
  const gapPence = Math.round(price * 100) - rrpPence;
  if (gapPence === 0) return null;
  const above = gapPence > 0;
  const gap = money(Math.abs(gapPence) / 100);
  const suggested = money(rrpPence / 100);
  return (
    <span className={`price-vs-rrp price-vs-rrp--${above ? 'above' : 'below'}`}>
      {/* Non-breaking spaces keep "Suggested £85.00 ·" whole, so a narrow cell wraps the note
          only before the gap. */}
      <span aria-hidden="true">
        {`Suggested\u00a0${suggested}\u00a0·`} <span className="price-vs-rrp__gap">{above ? '+' : '−'}{gap}</span>
      </span>
      <span className="sr-only">, {gap} {above ? 'above' : 'below'} Curaleaf’s suggested price of {suggested}</span>
    </span>
  );
}
