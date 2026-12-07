import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { financeTrendBuckets } from '../src/utils/financeTrend.ts';
import { sandboxFinanceReport } from '../src/utils/sandboxFinanceReport.ts';
import type { PatientOrder } from '../src/context/AppContext.tsx';
import type { OrderRefundState } from '../src/shared/contracts.ts';

const order = (id: number, input: {
  paidAt?: string | null;
  amount?: number;
  fee?: number;
  cost?: number | null;
  retail?: number;
  status?: string;
  refund?: Partial<OrderRefundState>;
  paymentStatus?: string;
  date?: string;
  organisationId?: string;
}) => ({
  id,
  orderNumber: `HHH-${id}`,
  organisationId: input.organisationId ?? 'org-1',
  patientId: `patient-${id}`,
  date: new Date(input.date ?? input.paidAt ?? '2026-12-01T10:00:00Z'),
  dispensingFee: input.fee ?? 5,
  pharmacyDelivery: 0,
  pharmacyDeliveryAllowed: false,
  payment: {
    status: input.paymentStatus ?? (input.paidAt ? 'paid' : 'sent'),
    route: 'worldpay',
    amount: input.amount ?? 105,
    ref: null,
    sentAt: null,
    paidAt: input.paidAt ? new Date(input.paidAt) : null,
    manualTender: null,
    manualReference: null,
    manualNotes: null,
    manualRecordedBy: null,
  },
  prescriptions: [{
    id: id * 10,
    status: input.status ?? 'collected',
    items: [{ productId: `pack-${id}`, name: 'Flower 10g', qty: 1, cost: input.cost === undefined ? 60 : input.cost, retail: input.retail ?? 100 }],
  }],
  refund: input.refund ? { id: `refund-${id}`, amountPence: 10_500, method: 'pharmacy_manual', paymentReference: 'TILL-1', reason: 'patient_cancelled', resolution: 'cancel', requestedAt: '2026-12-05T09:00:00Z', status: 'completed', ...input.refund } : undefined,
}) as unknown as PatientOrder;

const report = (orders: PatientOrder[], range: { from?: string; to?: string }) => sandboxFinanceReport({
  organisationId: 'org-1',
  orders,
  patientName: patientId => `Name of ${patientId}`,
  range,
  now: new Date('2026-12-07T12:00:00Z'),
});

test('the chart unit follows the range: days for a month, weeks for a quarter, months for a year', () => {
  assert.equal(financeTrendBuckets([], { from: '2026-12-01', to: '2026-12-07' }, '2026-12-07').buckets.length, 7);
  assert.equal(financeTrendBuckets([], { from: '2026-12-01', to: '2026-12-07' }, '2026-12-07').unit, 'day');
  assert.equal(financeTrendBuckets([], { from: '2026-10-01', to: '2026-12-07' }, '2026-12-07').unit, 'week');
  const year = financeTrendBuckets([], { from: '2026-01-01', to: '2026-12-07' }, '2026-12-07');
  assert.equal(year.unit, 'month');
  assert.deepEqual(year.buckets.map(bucket => bucket.label).slice(0, 2), ['Jan 26', 'Feb']);
  assert.equal(year.buckets.length, 12);
});

test('a payment counts on the day it was paid and a refund comes off the day it was issued', () => {
  const orders = [
    order(1, { paidAt: '2026-12-01T10:00:00Z' }),
    order(2, { paidAt: '2026-12-02T10:00:00Z', refund: { verifiedAt: '2026-12-05T09:00:00Z' } }),
    order(3, { paidAt: '2026-12-03T10:00:00Z', cost: null, status: 'ready' }),
  ];
  const range = { from: '2026-12-01', to: '2026-12-07' };
  const built = report(orders, range);
  const { buckets } = financeTrendBuckets(built.rows, range, '2026-12-07');
  const day = (key: string) => buckets.find(bucket => bucket.key === key)!;

  assert.equal(day('2026-12-02').revenuePence, 10_500, 'the refunded order still counts on the day it was paid');
  assert.equal(day('2026-12-05').revenuePence, -10_500, 'the refund comes off the day it was issued');
  assert.equal(day('2026-12-03').uncosted, 1);

  // The chart adds up to the summary tiles.
  const chartRevenue = buckets.reduce((total, bucket) => total + bucket.revenuePence, 0);
  const chartProfit = buckets.reduce((total, bucket) => total + bucket.grossProfitPence, 0);
  assert.equal(chartRevenue, built.totals.revenuePence);
  assert.equal(chartProfit, built.totals.grossProfitPence);
  assert.equal(built.totals.revenuePence, 10_500 * 2);
  assert.equal(built.totals.refundsIssuedPence, 10_500);
  // Gross profit is the two costed orders only: £105 paid, £5 dispensing fee included,
  // less £60 cost is +£45 each, and the £105 refund comes off in full. The order
  // awaiting its cost adds revenue but no profit.
  assert.equal(day('2026-12-02').grossProfitPence, 4_500);
  assert.equal(day('2026-12-03').grossProfitPence, 0);
  assert.equal(day('2026-12-05').grossProfitPence, -10_500);
  assert.equal(built.totals.grossProfitPence, 4_500 + 4_500 - 10_500);
});

test('demo finance keeps to the paid date, this pharmacy and the period', () => {
  const orders = [
    order(1, { paidAt: '2026-12-01T10:00:00Z' }),
    order(2, { paidAt: '2026-11-20T10:00:00Z' }),
    order(3, { paidAt: '2026-12-02T10:00:00Z', organisationId: 'org-2' }),
    order(4, { paidAt: null, amount: 85, date: '2026-12-04T10:00:00Z' }),
  ];
  const built = report(orders, { from: '2026-12-01', to: '2026-12-07' });
  assert.deepEqual(built.rows.map(row => row.orderId), ['HHH-1']);
  assert.equal(built.rows[0]!.patientName, 'Name of patient-1');
  assert.equal(built.totals.awaitingPaymentCount, 1);
  assert.equal(built.totals.awaitingPaymentValuePence, 8_500);
  // £100 medicine at £60 cost, plus the £5 dispensing fee, which has no cost against it.
  assert.equal(built.totals.grossProfitPence, 4_500);
  assert.equal(built.totals.marginPercent, 42.9);
});

test('a refund in progress keeps the payment in the period and marks the order', () => {
  const built = report([order(1, { paidAt: '2026-12-01T10:00:00Z', refund: { status: 'pending_confirmation' } })], { from: '2026-12-01', to: '2026-12-07' });
  const row = built.rows[0]!;
  assert.equal(row.refundPending, true);
  assert.equal(row.refunded, false);
  assert.equal(row.realised, false);
  assert.equal(built.totals.revenuePence, 10_500);
  assert.equal(built.totals.refundsIssuedPence, 0);
});

test('Financials is built from the shared CRM pieces and the admin chart, with no duplicate title', () => {
  const page = readFileSync(new URL('../src/pages/PharmacyFinance.tsx', import.meta.url), 'utf8');
  const chart = readFileSync(new URL('../src/pages/finance/FinanceTrendChart.tsx', import.meta.url), 'utf8');
  assert.match(page, /className="page-body order-crm patient-crm pharmacy-finance"/);
  assert.match(page, /className="order-crm-workspace"/);
  assert.match(page, /sandboxFinanceReport\(/);
  assert.doesNotMatch(page, /Prescription financials/i);
  assert.doesNotMatch(page, /localPreviewFinanceReport/);
  // Status is said in words on every row, not by colour alone.
  assert.match(page, /<span className=\{`order-stage-pill order-tone--\$\{status\.tone\}`\}>\{status\.label\}<\/span>/);
  // A £0 fee is not listed. Fees sit below the medicines subtotal and count in full in
  // gross profit, so price less cost is gross profit on every row.
  assert.match(page, /\]\.filter\(fee => fee\.pence > 0\)/);
  assert.match(page, /fees\.length \|\| refund > 0 \? 'Medicines' : 'Total'/);
  assert.doesNotMatch(page, /<th scope="row">Dispensing fee<\/th>/);
  assert.match(page, /<td>\{pounds\(fee\.pence\)\}<\/td>\n\s*<td className="pharmacy-finance__cost-col" \/>\n\s*<td>\{pounds\(fee\.pence\)\}<\/td>/);
  assert.doesNotMatch(page, /not in gross profit|fees are not in it|margin on medicines/);
  assert.match(chart, /from '\.\.\/admin\/FeeChart'/);
  assert.match(chart, /Show Table/);
});
