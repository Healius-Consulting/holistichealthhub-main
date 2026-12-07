import type { PharmacyPrescriptionFinanceReport } from '../shared/contracts';

type FinanceRow = PharmacyPrescriptionFinanceReport['rows'][number];

export type TrendUnit = 'day' | 'week' | 'month';

export type TrendBucket = {
  key: string;
  /** Short axis label. */
  label: string;
  /** Full name for the tooltip and the table. */
  long: string;
  revenuePence: number;
  grossProfitPence: number;
  orders: number;
  /** Orders in this bucket whose wholesale cost is not known yet. */
  uncosted: number;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTHS_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAY = 86_400_000;

/** The London calendar day an instant falls on, as YYYY-MM-DD. */
export function londonDay(value: string | Date) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
}

function utc(day: string) {
  return Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)));
}

function dayString(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}

/** When the patient paid: the date every finance figure follows. */
export function financeRowDay(row: FinanceRow) {
  return londonDay(row.paidAt ?? row.recognisedAt ?? row.financialEventAt);
}

/**
 * Revenue and gross profit for one order, before any refund, as the ledger shows them.
 * Gross profit is everything the patient paid, fees included (no cost is recorded
 * against them), less wholesale cost. Null profit: cost not known yet.
 */
export function financeRowMoney(row: FinanceRow) {
  const revenue = row.grossPatientRevenuePence ?? row.patientRevenuePence;
  const medicine = row.grossProductRevenuePence ?? row.productRevenuePence;
  const medicineProfit = row.wholesaleProductPence == null ? null : medicine - row.wholesaleProductPence;
  const grossProfit = row.wholesaleProductPence == null ? null : revenue - row.wholesaleProductPence;
  const margin = grossProfit != null && revenue > 0 ? Math.round((grossProfit / revenue) * 1000) / 10 : null;
  return { revenue, medicine, medicineProfit, grossProfit, margin };
}

/** The completed refund on an order, in pence. Older API builds only send the net figure. */
export function financeRowRefundPence(row: FinanceRow) {
  if (typeof row.refundAmountPence === 'number') return row.refundAmountPence;
  if (!row.refunded && !row.partialRefund) return 0;
  return Math.max(0, (row.grossPatientRevenuePence ?? row.patientRevenuePence) - row.patientRevenuePence);
}

/**
 * Revenue and gross profit per day, week or month across the reporting range, on the
 * same rules as the totals: a payment counts on the day it was paid, a completed refund
 * comes off the day it was issued. Gross profit is what the patient paid, fees
 * included, less wholesale cost, for orders whose cost is known; one still awaiting its
 * cost adds revenue only and is counted in `uncosted`. The unit follows the range's
 * length so a month reads by day, a quarter by week and a year by month.
 */
export function financeTrendBuckets(rows: readonly FinanceRow[], range: { from?: string | null; to?: string | null }, today: string): { unit: TrendUnit; buckets: TrendBucket[] } {
  const days = rows.filter(row => row.paidAt).map(financeRowDay).sort();
  const from = range.from ?? days[0] ?? today;
  const to = range.to ?? (days.length && days[days.length - 1]! > today ? days[days.length - 1]! : today);
  const start = utc(from);
  const end = Math.max(utc(to), start);
  const span = Math.round((end - start) / DAY) + 1;
  const unit: TrendUnit = span <= 62 ? 'day' : span <= 200 ? 'week' : 'month';

  const buckets: TrendBucket[] = [];
  const empty = (key: string, label: string, long: string): TrendBucket => ({ key, label, long, revenuePence: 0, grossProfitPence: 0, orders: 0, uncosted: 0 });
  let keyOf: (day: string) => string;

  if (unit === 'day') {
    for (let ms = start; ms <= end; ms += DAY) {
      const day = dayString(ms);
      const date = new Date(ms);
      const first = ms === start || date.getUTCDate() === 1;
      buckets.push(empty(day, first ? `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}` : String(date.getUTCDate()), `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`));
    }
    keyOf = day => day;
  } else if (unit === 'week') {
    // Weeks start on Monday.
    const monday = (ms: number) => ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY;
    for (let ms = monday(start); ms <= end; ms += 7 * DAY) {
      const date = new Date(ms);
      buckets.push(empty(dayString(ms), `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`, `Week of ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`));
    }
    keyOf = day => dayString(monday(utc(day)));
  } else {
    const first = new Date(start);
    for (let ms = Date.UTC(first.getUTCFullYear(), first.getUTCMonth(), 1); ms <= end;) {
      const date = new Date(ms);
      const year = date.getUTCFullYear();
      const month = date.getUTCMonth();
      const label = month === 0 || buckets.length === 0 ? `${MONTHS[month]} ${String(year).slice(2)}` : MONTHS[month]!;
      buckets.push(empty(`${year}-${String(month + 1).padStart(2, '0')}`, label, `${MONTHS_LONG[month]} ${year}`));
      ms = Date.UTC(year, month + 1, 1);
    }
    keyOf = day => day.slice(0, 7);
  }

  // Only days inside the range count: the first week can start before `from`.
  const inRange = (day: string) => day >= from && day <= to;
  const byKey = new Map(buckets.map(bucket => [bucket.key, bucket]));
  for (const row of rows) {
    const { revenue, grossProfit } = financeRowMoney(row);
    const paidDay = row.paidAt ? londonDay(row.paidAt) : null;
    const paid = paidDay && inRange(paidDay) ? byKey.get(keyOf(paidDay)) : undefined;
    if (paid) {
      paid.revenuePence += revenue;
      paid.orders += 1;
      if (grossProfit == null) paid.uncosted += 1;
      else paid.grossProfitPence += grossProfit;
    }
    const refund = financeRowRefundPence(row);
    const refundDay = refund > 0 && row.refundedAt ? londonDay(row.refundedAt) : null;
    const refunded = refundDay && inRange(refundDay) ? byKey.get(keyOf(refundDay)) : undefined;
    if (refunded) {
      refunded.revenuePence -= refund;
      if (grossProfit != null) refunded.grossProfitPence -= refund;
    }
  }
  return { unit, buckets };
}
