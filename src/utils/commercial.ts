/** Client copy of the commercial rules. Keep in step with services/api-sql/src/domain/commercial/rules.ts. */

/** Gross margin ceiling: (patient price − wholesale) / patient price. */
export const MAX_GROSS_MARGIN = 0.35;
export const INACTIVE_AFTER_MS = 56 * 24 * 60 * 60 * 1000;

/** Highest whole-pence price whose gross margin is still within 35%. */
export function maxPatientPricePence(wholesalePence: number) {
  const wholesale = Math.max(0, Math.round(wholesalePence));
  if (wholesale === 0) return 0;
  return Math.floor(wholesale / (1 - MAX_GROSS_MARGIN));
}

export function linePriceError(pricePence: number, wholesalePence: number) {
  const price = Math.round(pricePence);
  const floor = Math.max(0, Math.round(wholesalePence));
  const cap = maxPatientPricePence(floor);
  if (price > cap) return 'Price cannot take the margin above 35%.';
  if (price < floor) return 'Price cannot be below wholesale cost.';
  return null;
}

/** Pull a patient price into the band: wholesale cost up to the 35% margin cap. */
export function clampPatientPricePence(pricePence: number, wholesalePence: number) {
  const floor = Math.max(0, Math.round(wholesalePence));
  const cap = maxPatientPricePence(floor);
  return Math.min(cap, Math.max(floor, Math.round(pricePence)));
}

/**
 * Move a patient price by whole pounds, then stop on the wholesale floor and
 * the 35% margin cap. A step never invents a wider band.
 */
export function nudgePatientPricePence(currentPence: number, deltaPounds: number, wholesalePence: number) {
  return clampPatientPricePence(Math.round(currentPence) + Math.round(deltaPounds) * 100, wholesalePence);
}

/**
 * A typed price, in pence, or null when it is not a number (the field then keeps
 * the current price). Accepts "64.6", "£64.61" and "1,064.50".
 */
export function parsePatientPricePence(typed: string) {
  const cleaned = typed.replace(/[£,\s]/g, '');
  if (!/^-?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
  const pence = Math.round(Number(cleaned) * 100);
  return Number.isFinite(pence) ? pence : null;
}

export function prefillPatientPricePence(savedPence: number | null, rrpPence: number, wholesalePence: number) {
  return clampPatientPricePence(savedPence == null ? rrpPence : savedPence, wholesalePence);
}

/** The parts of an order the pharmacy's own price is read from. */
export type PharmacyPriceOrder = {
  id: number;
  organisationId: string;
  date: Date | string | number;
  payment: { status: string };
  prescriptions: ReadonlyArray<{ items: ReadonlyArray<{ productId: string; retail: number }> }>;
  redoContext?: { isPaidRedo?: boolean };
};

/**
 * The pharmacy's own price for a product, in pence: the per-pack price on its most
 * recent order (by date) that has gone out for payment, whether sent or paid. Drafts
 * and cancelled orders don't count, nor do lines with no price. Paid replacements don't
 * count either: the server charges them at Curaleaf's quote, so their price is not one
 * the pharmacy chose. Null when there is none, so new orders fall back to Curaleaf's RRP.
 */
export function pharmacyPricePence(
  orders: ReadonlyArray<PharmacyPriceOrder>,
  organisationId: string,
  productId: string,
  exceptOrderId?: number,
): number | null {
  const recent = orders
    .filter(order => order.organisationId === organisationId && order.id !== exceptOrderId && order.payment.status !== 'none' && order.payment.status !== 'cancelled' && !order.redoContext?.isPaidRedo)
    .sort((left, right) => new Date(right.date).getTime() - new Date(left.date).getTime());
  for (const order of recent) {
    for (const prescription of order.prescriptions) {
      const line = prescription.items.find(item => item.productId === productId && item.retail > 0);
      if (line) return Math.round(line.retail * 100);
    }
  }
  return null;
}

/**
 * The per-pack price, in pounds, a draft line takes when a Curaleaf quote arrives.
 * A paid replacement takes the quote's patient price as it is: the server charges it
 * at the quote and ignores staff prices, so anything else makes the carry-over check
 * here disagree with the server's. Any other line keeps a price staff set, or starts
 * from the pharmacy's own price (or the RRP); either way it is kept within the
 * wholesale-to-35% band.
 */
export function quotedDraftLineRetail(
  orders: ReadonlyArray<PharmacyPriceOrder>,
  draft: { id: number; organisationId: string; redoContext?: { isPaidRedo?: boolean } },
  line: { productId: string; retail: number; priceOverridden?: boolean },
  quote: { patientPrice: number; wholesalePrice: number },
): number {
  if (draft.redoContext?.isPaidRedo) return quote.patientPrice;
  // A kept price (typed, or carried over by Cancel and redraft) stays, but within the new
  // quote's band: wholesale may have moved since, and the server rejects a price outside it.
  if (line.priceOverridden) return clampPatientPricePence(Math.round(line.retail * 100), Math.round(quote.wholesalePrice * 100)) / 100;
  return prefillPatientPricePence(
    pharmacyPricePence(orders, draft.organisationId, line.productId, draft.id),
    Math.round(quote.patientPrice * 100),
    Math.round(quote.wholesalePrice * 100),
  ) / 100;
}

type OrderDiscount = { mode: 'amount' | 'percent'; amount: number };

/**
 * The number the Step 4 discount field shows: an amount in pounds (it is held in
 * pence), a percentage as it is. 0 when there is no discount.
 */
export function discountFieldValue(discount: OrderDiscount | null | undefined): number {
  if (!discount || !(discount.amount > 0)) return 0;
  return discount.mode === 'amount' ? discount.amount / 100 : discount.amount;
}

/** The discount for a number in the Step 4 field: pounds become pence, a percentage stays. */
export function discountFromField(mode: OrderDiscount['mode'], shown: number): OrderDiscount {
  return { mode, amount: mode === 'amount' ? Math.round(shown * 100) : shown };
}

/**
 * The order discount in pence. For mode 'amount' the amount is in PENCE, as the server
 * stores orderDiscountPence and mapPortalOrder reads it back. The Step 4 "£" field
 * converts what staff type in pounds (discountFromField); do not change this to read pounds.
 */
export function discountPence(medicinesPence: number, discount: { mode: 'amount' | 'percent'; amount: number } | null | undefined) {
  const medicines = Math.max(0, Math.round(medicinesPence));
  if (!discount || !(discount.amount > 0)) return 0;
  if (discount.mode === 'percent') return Math.min(medicines, Math.round((medicines * Math.min(100, discount.amount)) / 100));
  return Math.min(medicines, Math.round(discount.amount));
}

export function discountFloorError(medicinesPence: number, discountAmount: number, wholesalePence: number) {
  if (Math.max(0, medicinesPence) - Math.max(0, discountAmount) < Math.max(0, wholesalePence)) {
    return 'Discount would take medicines below wholesale cost.';
  }
  return null;
}

export function basketMarginTone(marginPct: number | null): 'is-good' | 'is-amber' | 'is-muted' | '' {
  if (marginPct === null || !Number.isFinite(marginPct)) return '';
  if (marginPct >= 25) return 'is-good';
  if (marginPct >= 15) return 'is-amber';
  return 'is-muted';
}

export function formatGlanceMargin(profitPounds: number, medicinePounds: number) {
  if (!(medicinePounds > 0)) return `£${profitPounds.toFixed(2)}`;
  const percent = Math.round((profitPounds / medicinePounds) * 1000) / 10;
  const label = Number.isInteger(percent) ? String(percent) : percent.toFixed(1);
  return `£${profitPounds.toFixed(2)} · ${label}% margin`;
}

export function patientTotalBreakdown(medicinePounds: number, discountPounds: number, deliveryPounds: number) {
  const parts = [`£${medicinePounds.toFixed(2)} medicines`];
  if (discountPounds > 0) parts.push(`− £${discountPounds.toFixed(2)} discount`);
  if (deliveryPounds > 0) parts.push(`+ £${deliveryPounds.toFixed(2)} delivery`);
  return parts.join(' ');
}

export type CommercialStatus = 'Referred' | 'Active' | 'Inactive' | 'Declined';

export function commercialPatientStatus(input: {
  declined: boolean;
  referred: boolean;
  submittedToCuraleaf: boolean;
  lastPaidAt: number | null;
  submittedAfterLastPayment: boolean;
  now?: number;
}): CommercialStatus {
  if (input.declined) return 'Declined';
  const now = input.now ?? Date.now();
  if (input.submittedToCuraleaf) {
    const lapsed = input.lastPaidAt != null && now >= input.lastPaidAt + INACTIVE_AFTER_MS && !input.submittedAfterLastPayment;
    return lapsed ? 'Inactive' : 'Active';
  }
  return input.referred ? 'Referred' : 'Declined';
}

export type RetentionWindowSettings = {
  w2StartDay: number;
  w2EndDay: number;
  quarterlyEveryDays: number;
  quarterlyToleranceDays: number;
};

export const DEFAULT_RETENTION_WINDOWS: RetentionWindowSettings = {
  w2StartDay: 21,
  w2EndDay: 60,
  quarterlyEveryDays: 90,
  quarterlyToleranceDays: 30,
};

export type RetentionStatus = 'On track' | 'At risk' | 'Qualified';

export function inferRetention(input: {
  periodStart: string;
  prescriptionDates: string[];
  asOf: string;
  settings?: RetentionWindowSettings;
}): { status: RetentionStatus; met: string[] } {
  const settings = input.settings ?? DEFAULT_RETENTION_WINDOWS;
  const windows = [
    { id: 'W1', startDay: 0, endDay: Math.max(0, settings.w2StartDay - 1) },
    { id: 'W2', startDay: settings.w2StartDay, endDay: settings.w2EndDay },
  ];
  for (let step = 1; step <= 3; step += 1) {
    const center = settings.w2StartDay + step * settings.quarterlyEveryDays;
    windows.push({ id: `W${step + 2}`, startDay: center - settings.quarterlyToleranceDays, endDay: center + settings.quarterlyToleranceDays });
  }
  const dayNumber = (fromIso: string, toIso: string) => {
    const from = Date.parse(fromIso);
    const to = Date.parse(toIso);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
    return Math.floor((to - from) / 86_400_000);
  };
  const asOfDay = dayNumber(input.periodStart, input.asOf) ?? 0;
  const met = new Set<string>();
  for (const date of input.prescriptionDates) {
    const day = dayNumber(input.periodStart, date);
    if (day == null || day < 0) continue;
    const window = windows.find(item => day >= item.startDay && day <= item.endDay);
    if (window) met.add(window.id);
  }
  const missed = windows.some(window => asOfDay > window.endDay && !met.has(window.id));
  const status: RetentionStatus = met.size >= 3 ? 'Qualified' : missed ? 'At risk' : 'On track';
  return { status, met: [...met] };
}
