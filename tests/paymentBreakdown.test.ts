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
  // Replace or refund Rx 2: the oil only, with no shared charges and no Rx tag.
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
