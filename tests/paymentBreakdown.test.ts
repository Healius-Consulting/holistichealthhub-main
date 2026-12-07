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
