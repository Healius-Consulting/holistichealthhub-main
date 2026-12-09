/**
 * Commercial rules from the 27 Sep 2026 pharmacy pack.
 * Patient status, line prices, discounts and medicines-only margin live here
 * so Overview, Financials and Create order cannot drift apart.
 */

/**
 * Pharmacies set their own prices: no margin ceiling and no wholesale floor (client,
 * 9 Dec 2026). A price more than double the wholesale cost (profit above 100% of cost)
 * only shows a warning on screen; nothing is blocked.
 */
export const HIGH_MARGIN_MARKUP = 1;
export const INACTIVE_AFTER_MS = 56 * 24 * 60 * 60 * 1000;

export type DiscountMode = 'amount' | 'percent';

/** True when the price's profit is more than 100% of the wholesale cost. False when cost is unknown. */
export function marginSeemsHigh(pricePence: number, wholesalePence: number) {
  const wholesale = Math.round(wholesalePence);
  if (!(wholesale > 0)) return false;
  return Math.round(pricePence) - wholesale > wholesale * HIGH_MARGIN_MARKUP;
}

/** The pharmacy's last price for the product, otherwise the RRP. No band. */
export function prefillPatientPricePence(input: {
  savedPence: number | null;
  rrpPence: number;
}) {
  return Math.max(1, Math.round(input.savedPence == null ? input.rrpPence : input.savedPence));
}

/** Not a margin rule: a payment link or card payment can't be for £0. */
export function orderTotalError(totalPence: number) {
  return Math.round(totalPence) > 0 ? null : 'The order total must be above £0.';
}

export function discountFromInput(medicinesPence: number, input: { mode: DiscountMode; amountPence?: number; percent?: number }) {
  const medicines = Math.max(0, Math.round(medicinesPence));
  if (input.mode === 'percent') {
    const percent = Number(input.percent ?? 0);
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null;
    return Math.round((medicines * percent) / 100);
  }
  const amount = Math.round(input.amountPence ?? 0);
  if (!Number.isFinite(amount) || amount < 0) return null;
  return Math.min(medicines, amount);
}

/** Share of an order discount that belongs to the refunded lines, by price. */
export function proportionalDiscountShare(linePricePence: number, medicinesSubtotalPence: number, discountPence: number) {
  const subtotal = Math.max(0, Math.round(medicinesSubtotalPence));
  const discount = Math.max(0, Math.round(discountPence));
  if (subtotal <= 0 || discount <= 0) return 0;
  return Math.round((Math.max(0, Math.round(linePricePence)) / subtotal) * discount);
}

export function medicinesGrossProfitPence(medicineRevenuePence: number, wholesaleExVatPence: number) {
  return Math.round(medicineRevenuePence) - Math.round(wholesaleExVatPence);
}

/** Null when there is no medicine revenue to divide by. Not an average of order percentages. */
export function weightedMarginPercent(grossProfitPence: number, medicineRevenuePence: number) {
  if (!(medicineRevenuePence > 0)) return null;
  return Math.round((grossProfitPence / medicineRevenuePence) * 1000) / 10;
}

export function applyStaffLinePrices<T extends { packId: string; quantity: number; unitPricePence?: number }>(input: {
  lines: T[];
  quoteItems: Array<{ packId: string; patientPence: number; wholesalePence: number }>;
  discountPence: number;
  pharmacyDeliveryPence: number;
}): { error: string } | { lines: T[]; medicineTotalPence: number; totalPence: number; discountPence: number; wholesalePence: number } {
  let grossMedicine = 0;
  let wholesale = 0;
  const lines = input.lines.map(line => {
    const quote = input.quoteItems.find(item => item.packId === line.packId);
    if (!quote) return line;
    const price = line.unitPricePence && line.unitPricePence > 0 ? line.unitPricePence : quote.patientPence;
    grossMedicine += price * line.quantity;
    wholesale += quote.wholesalePence * line.quantity;
    return { ...line, unitPricePence: price };
  });
  // Staff prices are the pharmacy's call, above or below Curaleaf's numbers. The discount
  // can't exceed the medicines, and the order must still cost something to pay for.
  const discount = Math.min(grossMedicine, Math.max(0, Math.round(input.discountPence)));
  const medicineTotalPence = grossMedicine - discount;
  const totalPence = medicineTotalPence + Math.max(0, Math.round(input.pharmacyDeliveryPence));
  const totalError = orderTotalError(totalPence);
  if (totalError) return { error: totalError };
  return {
    lines,
    medicineTotalPence,
    discountPence: discount,
    wholesalePence: wholesale,
    totalPence,
  };
}

export function patientTotalPence(medicinePence: number, discountPence: number, deliveryPence: number) {
  return Math.max(0, Math.round(medicinePence) - Math.max(0, Math.round(discountPence))) + Math.max(0, Math.round(deliveryPence));
}

export function inactiveFromLastPayment(lastPaidAt: string | null | undefined, asOf: Date) {
  if (!lastPaidAt) return false;
  const paid = Date.parse(lastPaidAt);
  if (!Number.isFinite(paid)) return false;
  return asOf.getTime() >= paid + INACTIVE_AFTER_MS;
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

export type RetentionWindowId = 'W1' | 'W2' | 'W3' | 'W4' | 'W5';

export function retentionWindows(settings: RetentionWindowSettings = DEFAULT_RETENTION_WINDOWS) {
  const windows: Array<{ id: RetentionWindowId; startDay: number; endDay: number }> = [
    { id: 'W1', startDay: 0, endDay: Math.max(0, settings.w2StartDay - 1) },
    { id: 'W2', startDay: settings.w2StartDay, endDay: settings.w2EndDay },
  ];
  for (let step = 1; step <= 3; step += 1) {
    const center = settings.w2StartDay + step * settings.quarterlyEveryDays;
    const tolerance = settings.quarterlyToleranceDays;
    windows.push({
      id: `W${step + 2}` as RetentionWindowId,
      startDay: center - tolerance,
      endDay: center + tolerance,
    });
  }
  return windows;
}

function dayNumber(fromIso: string, toIso: string) {
  const from = Date.parse(fromIso);
  const to = Date.parse(toIso);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
  return Math.floor((to - from) / (24 * 60 * 60 * 1000));
}

/**
 * Infer at most one appointment per window. Qualified once three windows are met.
 * A closed window with no prescription is At risk. Cadence is not a displayed date.
 */
export function inferRetention(input: {
  periodStart: string;
  prescriptionDates: string[];
  asOf: string;
  settings?: RetentionWindowSettings;
}): { status: RetentionStatus; met: RetentionWindowId[]; periodStart: string } {
  const settings = input.settings ?? DEFAULT_RETENTION_WINDOWS;
  const windows = retentionWindows(settings);
  const asOfDay = dayNumber(input.periodStart, input.asOf) ?? 0;
  const met = new Set<RetentionWindowId>();
  for (const date of input.prescriptionDates) {
    const day = dayNumber(input.periodStart, date);
    if (day == null || day < 0) continue;
    const window = windows.find(item => day >= item.startDay && day <= item.endDay);
    if (window) met.add(window.id);
  }
  const missed = windows.some(window => asOfDay > window.endDay && !met.has(window.id));
  const status: RetentionStatus = met.size >= 3 ? 'Qualified' : missed ? 'At risk' : 'On track';
  return { status, met: [...met], periodStart: input.periodStart };
}
