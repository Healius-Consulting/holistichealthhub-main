import assert from 'node:assert/strict';
import test from 'node:test';
import type { PatientOrder } from '../src/context/AppContext.tsx';
import { hydrateSandboxWorkspace } from '../src/training/sandboxPack.ts';
import { paymentBreakdownRows } from '../src/utils/paymentBreakdown.ts';

const workspace = hydrateSandboxWorkspace('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', new Date('2026-09-02T12:00:00.000Z'));
const demo = (id: number) => workspace.orders.find(order => order.id === id)!;
const name = () => 'Curaleaf flower 10g';

test('a paid order lists each medicine with packs, then the delivery charge', () => {
  const rows = paymentBreakdownRows(demo(109), undefined, name);
  assert.deepEqual(rows.map(row => [row.label, row.paidPence, row.refundPence]), [
    ['Curaleaf flower 10g · 1 pack', 8500, null],
    ['Delivery', 500, null],
  ]);
});

test('a full refund with no line split refunds every line in full', () => {
  const order = demo(110);
  assert.deepEqual(paymentBreakdownRows(order, order.refund, name).map(row => row.refundPence), [8500]);
});

test('a composed refund shows what each line gets back, and what is kept', () => {
  const order = demo(109);
  const refund = {
    ...demo(110).refund!,
    amountPence: 8750,
    scope: 'partial',
    lines: [
      { key: `medicine:${order.prescriptions[0]!.items[0]!.productId}`, kind: 'medicine', label: 'Curaleaf flower 10g', amountPence: 8500 },
    ],
  } as unknown as PatientOrder['refund'];
  assert.deepEqual(paymentBreakdownRows(order, refund, name).map(row => row.refundPence), [8500, 0]);
});

test('an older part refund with no split shows no per-line amount', () => {
  const order = demo(110);
  const refund = { ...order.refund!, amountPence: 4000 };
  assert.deepEqual(paymentBreakdownRows(order, refund, name).map(row => row.refundPence), [null]);
});

test('a split delivery names both packs', () => {
  assert.equal(paymentBreakdownRows(demo(111), undefined, name)[0]!.label, 'Curaleaf flower 10g · 2 packs');
  assert.equal(paymentBreakdownRows(demo(111), undefined, name)[0]!.paidPence, 17000);
});

test('a refund for one prescription fills only its own lines and the charge share it took', () => {
  const order = demo(114);
  const oil = order.prescriptions[1]!;
  const refund: NonNullable<PatientOrder['refund']> = {
    id: 'rx-refund', prescriptionId: oil.backendId!, status: 'pending_confirmation', amountPence: 12250, method: 'pharmacy_manual',
    paymentReference: 'TILL-SBX-114', reason: 'patient_cancelled', resolution: 'cancel', requestedAt: '2026-09-02T12:00:00.000Z',
    breakdown: {
      version: 1, prescriptionId: oil.backendId!, requestHash: 'h', dispensingFeePence: 0, deliveryFeePence: 250,
      // Live lines carry the medicine's name rather than a product key.
      medicines: [{ orderLineId: 'line-uuid', quantity: 1, unitPricePence: 12000, amountPence: 12000, label: oil.items[0]!.name }],
    },
  };
  const rows = paymentBreakdownRows(order, refund, item => item.name ?? item.productId);
  assert.deepEqual(rows.map(row => [row.label.endsWith('(Rx 2)') ? 'oil' : row.key === 'charge:delivery' ? 'delivery' : 'flower', row.refundPence]), [
    ['flower', 0],
    ['oil', 12000],
    ['delivery', 250],
  ]);
});

test('a task about one prescription lists only its own lines', () => {
  const order = demo(114);
  const oil = order.prescriptions[1]!;
  const nameOf = (item: { name?: string; productId: string }) => item.name ?? item.productId;
  // Refund or Replace Rx 2: the oil only, with no shared charges and no Rx tag.
  assert.deepEqual(paymentBreakdownRows(order, undefined, nameOf, oil.id).map(row => [row.label, row.paidPence]), [
    [`${oil.items[0]!.name} · 1 pack`, 12000],
  ]);
  // Its refund took a share of delivery, so that shared charge is listed too.
  const refund: NonNullable<PatientOrder['refund']> = {
    id: 'rx-refund', prescriptionId: oil.backendId!, status: 'pending_confirmation', amountPence: 12250, method: 'pharmacy_manual',
    paymentReference: 'TILL-SBX-114', reason: 'patient_cancelled', resolution: 'cancel', requestedAt: '2026-09-02T12:00:00.000Z',
    breakdown: {
      version: 1, prescriptionId: oil.backendId!, requestHash: 'h', dispensingFeePence: 0, deliveryFeePence: 250,
      medicines: [{ orderLineId: 'line-uuid', quantity: 1, unitPricePence: 12000, amountPence: 12000, label: oil.items[0]!.name }],
    },
  };
  assert.deepEqual(paymentBreakdownRows(order, refund, nameOf, oil.id).map(row => [row.label, row.refundPence]), [
    [`${oil.items[0]!.name} · 1 pack`, 12000],
    ['Delivery, shared', 250],
  ]);
});

const total = (rows: ReturnType<typeof paymentBreakdownRows>) => rows.reduce((sum, row) => sum + row.paidPence, 0);

test('a discounted order lists the discount after its medicines, and the rows add up to its total', () => {
  // £85 medicine, £5 off, £5 delivery: £85 taken.
  const order: PatientOrder = { ...demo(109), discount: { mode: 'amount', amount: 500 }, payment: { ...demo(109).payment, amount: 85 } };
  const rows = paymentBreakdownRows(order, undefined, name);
  assert.deepEqual(rows.map(row => [row.key, row.label, row.paidPence, row.refundPence]), [
    [`medicine:${order.prescriptions[0]!.items[0]!.productId}`, 'Curaleaf flower 10g · 1 pack', 8500, null],
    ['discount', 'Discount', -500, null],
    ['charge:delivery', 'Delivery', 500, null],
  ]);
  assert.equal(total(rows), Math.round(order.payment.amount * 100));
});

test('a discount on an order with several prescriptions comes off the whole order', () => {
  const source = demo(114);
  const medicines = source.prescriptions.flatMap(rx => rx.items).reduce((sum, item) => sum + Math.round(item.retail * item.qty * 100), 0);
  const order: PatientOrder = { ...source, discount: { mode: 'percent', amount: 10 }, payment: { ...source.payment, amount: (Math.round(source.payment.amount * 100) - Math.round(medicines / 10)) / 100 } };
  const rows = paymentBreakdownRows(order, undefined, name);
  assert.equal(rows.find(row => row.key === 'discount')?.paidPence, -Math.round(medicines / 10));
  assert.equal(total(rows), Math.round(order.payment.amount * 100));
});

test('a list scoped to one prescription leaves the discount out', () => {
  const source = demo(114);
  const order: PatientOrder = { ...source, discount: { mode: 'amount', amount: 500 } };
  const oil = order.prescriptions[1]!;
  const rows = paymentBreakdownRows(order, undefined, item => item.name ?? item.productId, oil.id);
  assert.equal(rows.some(row => row.key === 'discount'), false);
  assert.deepEqual(rows.map(row => row.paidPence), [12000]);
});

const refundTotal = (rows: ReturnType<typeof paymentBreakdownRows>) => rows.reduce((sum, row) => sum + (row.refundPence ?? 0), 0);

test('a full refund of a discounted order with no line split keeps the discount off, so the refund column adds up', () => {
  // £85 medicine, £5 off, £5 delivery: £85 taken and £85 refunded (for example the
  // automatic refund of a late Worldpay payment), recorded as one sum.
  const order: PatientOrder = { ...demo(109), discount: { mode: 'amount', amount: 500 }, payment: { ...demo(109).payment, amount: 85 } };
  const refund = { ...demo(110).refund!, amountPence: 8500 };
  const rows = paymentBreakdownRows(order, refund, name);
  assert.deepEqual(rows.map(row => [row.key.split(':')[0], row.refundPence]), [
    ['medicine', 8500],
    ['discount', -500],
    ['charge', 500],
  ]);
  assert.equal(refundTotal(rows), refund.amountPence);
});

test('an older part refund of a discounted order shows no amount against the discount', () => {
  const order: PatientOrder = { ...demo(109), discount: { mode: 'amount', amount: 500 }, payment: { ...demo(109).payment, amount: 85 } };
  const refund = { ...demo(110).refund!, amountPence: 4000 };
  assert.equal(paymentBreakdownRows(order, refund, name).find(row => row.key === 'discount')?.refundPence, null);
});

test('a split refund shows its discount line when it has one, and "–" when it has none', () => {
  const order: PatientOrder = { ...demo(109), discount: { mode: 'amount', amount: 500 }, payment: { ...demo(109).payment, amount: 85 } };
  const medicineKey = `medicine:${order.prescriptions[0]!.items[0]!.productId}`;
  const split = (lines: NonNullable<PatientOrder['refund']>['lines']) => ({ ...demo(110).refund!, scope: 'full' as const, amountPence: 8500, lines });
  const withDiscount = split([
    { key: medicineKey, kind: 'medicine', label: 'Curaleaf flower 10g', amountPence: 8500 },
    { key: 'charge:delivery', kind: 'delivery', label: 'Delivery charge', amountPence: 500, percent: 100 },
    // The server's 'Less discount' line: the share kept off the refund, as a positive amount.
    { key: 'discount', kind: 'discount', label: 'Less discount', amountPence: 500 },
  ]);
  const rows = paymentBreakdownRows(order, withDiscount, name);
  assert.equal(rows.find(row => row.key === 'discount')?.refundPence, -500);
  assert.equal(refundTotal(rows), withDiscount.amountPence);
  // Today's refunds carry no discount line, so nothing is shown against it.
  const withoutDiscount = split([{ key: medicineKey, kind: 'medicine', label: 'Curaleaf flower 10g', amountPence: 4000 }]);
  assert.equal(paymentBreakdownRows(order, withoutDiscount, name).find(row => row.key === 'discount')?.refundPence, null);
});

test('an order with no discount gets no discount row', () => {
  assert.equal(paymentBreakdownRows({ ...demo(109), discount: null }, undefined, name).some(row => row.key === 'discount'), false);
});

/** The demo order with every medicine line given (or stripped of) Curaleaf's suggested price. */
const withSuggested = (order: PatientOrder, suggestedRetail: number | undefined): PatientOrder => ({
  ...order,
  prescriptions: order.prescriptions.map(prescription => ({
    ...prescription,
    items: prescription.items.map(({ suggestedRetail: _dropped, ...item }) => (suggestedRetail === undefined ? item : { ...item, suggestedRetail })),
  })),
});

test('a medicine row carries Curaleaf\'s RRP for its packs when the order kept a suggested price', () => {
  // Curaleaf suggests £80 a pack; the pharmacy charges £85, which the row keeps.
  const one = paymentBreakdownRows(withSuggested(demo(109), 80), undefined, name);
  assert.deepEqual(one.map(row => [row.key.split(':')[0], row.paidPence, row.rrpPence]), [
    ['medicine', 8500, 8000],
    ['charge', 500, undefined],
  ]);
  // Two packs: the RRP is the pack price times the packs, like the paid amount.
  const two = paymentBreakdownRows(withSuggested(demo(111), 80), undefined, name)[0]!;
  assert.equal(two.paidPence, 17000);
  assert.equal(two.rrpPence, 16000);
});

test('a medicine row has no RRP when the order has no suggested price', () => {
  const rows = paymentBreakdownRows(withSuggested(demo(109), undefined), undefined, name);
  assert.equal(rows.some(row => 'rrpPence' in row), false);
  // A suggested price of nothing is not an RRP either.
  assert.equal(paymentBreakdownRows(withSuggested(demo(109), 0), undefined, name).some(row => 'rrpPence' in row), false);
});

test('the discount and charge rows never carry an RRP', () => {
  const order: PatientOrder = { ...withSuggested(demo(109), 85), discount: { mode: 'amount', amount: 500 } };
  const rows = paymentBreakdownRows(order, undefined, name);
  assert.deepEqual(rows.map(row => [row.key.split(':')[0], row.rrpPence]), [
    ['medicine', 8500],
    ['discount', undefined],
    ['charge', undefined],
  ]);
});
