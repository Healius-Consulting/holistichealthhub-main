export type PortalLinePriceInput = {
  /** The price saved on the order line, in pence per pack. */
  savedUnitPricePence?: number;
  /** Curaleaf's quoted patient pack price (RRP) for this pack, in pounds, or null when unknown. */
  quotedRetail: number | null;
  /** Packs on this line. */
  quantity: number;
  /** Packs across every medicine on the order, for spreading the basket total. */
  orderQuantity: number;
  totalPence: number;
  dispensingFeePence?: number;
  pharmacyDeliveryPence?: number;
};

export type PortalLinePrice = {
  /** What the order charges per pack, in pounds; 0 when nothing is known. */
  retail: number;
  /** Curaleaf's quoted patient pack price, in pounds, when the order's quote has one. */
  suggestedRetail?: number;
};

/**
 * The per-pack price an order line shows. The price saved on the line comes first,
 * because it is what the pharmacy set and what the patient pays; Curaleaf's quoted
 * price comes next, then the medicines total spread over its packs.
 */
export function portalLinePrice(input: PortalLinePriceInput): PortalLinePrice {
  const quantity = input.quantity || 1;
  const basketPounds = Math.max(0, (input.totalPence - (input.dispensingFeePence || 0) - (input.pharmacyDeliveryPence || 0)) / 100);
  const priced = (retail: number): PortalLinePrice => (
    input.quotedRetail != null ? { retail, suggestedRetail: input.quotedRetail } : { retail }
  );

  const savedPence = input.savedUnitPricePence ?? 0;
  if (savedPence > 0) {
    const saved = savedPence / 100;
    const matchesQuote = input.quotedRetail != null && Math.round(input.quotedRetail * 100) === savedPence;
    // Some older orders saved the whole medicines total as the line price. A price that
    // matches Curaleaf's pack price is a real pack price, so it is left alone.
    if (!matchesQuote && basketPounds > 0 && Math.abs(saved - basketPounds) < 0.01 && quantity > 1) {
      return priced(saved / quantity);
    }
    return priced(saved);
  }
  if (input.quotedRetail != null) return priced(input.quotedRetail);
  if (input.totalPence > 0) {
    const orderQuantity = input.orderQuantity || 1;
    return priced(basketPounds > 0 ? basketPounds / orderQuantity : (input.totalPence / 100) / orderQuantity);
  }
  return priced(0);
}

/**
 * The saved order line for a prescription item: the same pack first, then the same
 * formula, then the line in the same position. One order can hold two packs of one
 * formula at different prices, and the saved price wins, so a formula match is only a
 * fallback, and an empty id never matches.
 */
export function portalSavedLine<Line extends { packId: string; productId: string; formulaId: string }>(
  lines: ReadonlyArray<Line>,
  item: { packId: string; formulaId: string },
  index: number,
): Line | undefined {
  return (item.packId ? lines.find(line => line.packId === item.packId || line.productId === item.packId) : undefined)
    ?? (item.formulaId ? lines.find(line => line.formulaId === item.formulaId) : undefined)
    ?? lines[index];
}
