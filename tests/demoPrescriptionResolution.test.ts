import assert from 'node:assert/strict';
import test from 'node:test';
import { hydrateSandboxWorkspace, TRAINING_PRODUCTS } from '../src/training/sandboxPack.ts';
import { demoPrescriptionRefund, demoPrescriptionRefundPreview, demoPrescriptionReplacementPreview } from '../src/utils/demoPrescriptionResolution.ts';
import type { PatientOrder, Prescription } from '../src/context/AppContext.tsx';

const frozen = new Date('2026-09-02T12:00:00.000Z');
const workspace = hydrateSandboxWorkspace('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', frozen);
const order = workspace.orders.find(item => item.id === 114)!;
const [flower, oil] = order.prescriptions;
const pence = (pounds: number) => Math.round(pounds * 100);

test('demo refund preview offers only the cancelled oil, against the whole payment', () => {
  const preview = demoPrescriptionRefundPreview(order, oil!);
  assert.deepEqual(preview.medicines.map(line => [line.label, line.quantity, line.unitPricePence]), [
    [TRAINING_PRODUCTS.oil.name, 1, pence(TRAINING_PRODUCTS.oil.retail)],
  ]);
  assert.equal(preview.availablePence, pence(order.payment.amount));
  assert.equal(preview.reservedPence, 0);
  assert.equal(preview.pendingRefundId, null);
  assert.deepEqual(preview.history, []);
  // The flower prescription is not part of this refund; its shipped pack can't come back.
  assert.equal(demoPrescriptionRefundPreview(order, flower!).medicines[0]?.quantity, 1);
});

test('a demo refund reserves the money, then shows as history', () => {
  const preview = demoPrescriptionRefundPreview(order, oil!);
  const line = preview.medicines[0]!;
  const refund = demoPrescriptionRefund(order, oil!, preview, {
    requestId: 'req-1',
    previewVersion: preview.previewVersion,
    medicines: [{ orderLineId: line.orderLineId, quantity: 1 }],
    dispensingPercent: 0,
    deliveryPercent: 0,
  }, frozen);
  assert.equal(refund.status, 'pending_confirmation');
  assert.equal(refund.prescriptionId, oil!.backendId);
  assert.equal(refund.amountPence, line.unitPricePence);
  assert.equal(refund.method, 'pharmacy_manual');

  const after = demoPrescriptionRefundPreview({ ...order, prescriptionRefunds: [refund] }, oil!);
  assert.equal(after.pendingRefundId, refund.id);
  assert.equal(after.reservedPence, line.unitPricePence);
  assert.equal(after.availablePence, pence(order.payment.amount) - line.unitPricePence);
  assert.equal(after.medicines[0]?.quantity, 0, 'the refunded pack is no longer refundable');

  const done = demoPrescriptionRefundPreview({ ...order, prescriptionRefunds: [{ ...refund, status: 'completed' }] }, oil!);
  assert.equal(done.completedPence, line.unitPricePence);
  assert.equal(done.pendingRefundId, null);
});

// Two prescriptions on one order share one dispensing fee and one delivery charge.
const unshipped = (rx: Prescription): Prescription => ({
  ...rx,
  fulfilmentLines: rx.fulfilmentLines?.map(line => ({ ...line, shipped: 0, received: 0, collected: 0 })),
});
const cancelled = (rx: Prescription): Prescription => ({ ...rx, status: 'cancelled', purchaseOrderState: 'CANCELLED' });
const replacedRow = (rx: Prescription, amountPence: number, carriedChargesPence = 0) => ({
  prescriptionId: rx.backendId!, replacementOrderId: `replacement-${rx.id}`, amountPence, carriedChargesPence, status: 'ACTIVE' as const,
});
const deliveryPence = pence(order.pharmacyDelivery ?? 0);

test('replacing the first prescription out moves only its own medicines', () => {
  const preview = demoPrescriptionReplacementPreview(order, oil!);
  assert.equal(preview.medicinePence, pence(TRAINING_PRODUCTS.oil.retail));
  assert.equal(preview.transferPence, pence(TRAINING_PRODUCTS.oil.retail), 'delivery is not carried');
  assert.equal(preview.carriesCharges, false);
  assert.equal(preview.charges.delivery.remainingPence, deliveryPence, 'delivery stays on the order');
  assert.deepEqual(preview.siblings.map(sibling => sibling.state), ['live']);
  assert.equal(preview.sourceResolvedAfter, false, 'the flower prescription keeps the order open');
});

test('the last prescription out carries the shared charges when nothing shipped', () => {
  // Nothing shipped; the oil was replaced earlier and took only its medicine.
  const quiet: PatientOrder = {
    ...order,
    prescriptions: [cancelled(unshipped(flower!)), unshipped(oil!)],
    prescriptionReplacements: [replacedRow(oil!, pence(TRAINING_PRODUCTS.oil.retail))],
  };
  const last = demoPrescriptionReplacementPreview(quiet, quiet.prescriptions[0]!);
  assert.deepEqual(last.siblings.map(sibling => sibling.state), ['replaced']);
  assert.equal(last.carriesCharges, true);
  assert.equal(last.carried.deliveryPence, deliveryPence);
  assert.equal(last.transferPence, last.medicinePence + deliveryPence);
  assert.equal(last.medicinePence, pence(TRAINING_PRODUCTS.flower.retail) * 2);
  assert.equal(last.sourceResolvedAfter, true);

  // While the other prescription is still cancelled but unresolved, the charges wait.
  const waiting = demoPrescriptionReplacementPreview({ ...quiet, prescriptions: [cancelled(unshipped(flower!)), cancelled(unshipped(oil!))], prescriptionReplacements: [] }, quiet.prescriptions[0]!);
  assert.deepEqual(waiting.siblings.map(sibling => sibling.state), ['cancelled_open']);
  assert.equal(waiting.carriesCharges, false);
  assert.equal(waiting.transferPence, waiting.medicinePence);
});

test('once part of the order has shipped, the shared charges never move', () => {
  // Morgan's flower shipped one pack, so the delivery was earned even after both prescriptions end.
  const shipped: PatientOrder = {
    ...order,
    prescriptions: [cancelled(flower!), oil!],
    prescriptionReplacements: [replacedRow(oil!, pence(TRAINING_PRODUCTS.oil.retail))],
  };
  const last = demoPrescriptionReplacementPreview(shipped, shipped.prescriptions[0]!);
  assert.equal(last.carriesCharges, false);
  assert.equal(last.carriedChargesPence, 0);
  assert.equal(last.medicinePence, pence(TRAINING_PRODUCTS.flower.retail), 'only the unshipped pack moves');
});

test('the shared charges are carried once', () => {
  const quiet: PatientOrder = {
    ...order,
    prescriptions: [cancelled(unshipped(flower!)), unshipped(oil!)],
    prescriptionReplacements: [replacedRow(oil!, pence(TRAINING_PRODUCTS.oil.retail) + deliveryPence, deliveryPence)],
  };
  const preview = demoPrescriptionReplacementPreview(quiet, quiet.prescriptions[0]!);
  assert.equal(preview.carriesCharges, false);
  assert.equal(preview.charges.delivery.remainingPence, 0);
});

test('the refund balance leaves out what a replacement already took', () => {
  const preview = demoPrescriptionRefundPreview({ ...order, prescriptionReplacements: [replacedRow(oil!, pence(TRAINING_PRODUCTS.oil.retail))] }, flower!);
  assert.equal(preview.availablePence, pence(order.payment.amount) - pence(TRAINING_PRODUCTS.oil.retail));
});

test('every demo order carries the server ids and refund flag a live order has', () => {
  for (const demo of workspace.orders) {
    assert.equal(demo.prescriptionRefundsEnabled, true, `${demo.orderNumber} has the per-prescription refund flag`);
    for (const rx of demo.prescriptions) assert.ok(rx.backendId, `${demo.orderNumber} Rx ${rx.id} has a server id`);
  }
});

test('a single Curaleaf-cancelled prescription refunds on its own, as on live', () => {
  // Sage's only prescription: Curaleaf cancelled its purchase order before anything shipped.
  const sage = workspace.orders.find(item => item.id === 109)!;
  const preview = demoPrescriptionRefundPreview(sage, sage.prescriptions[0]!);
  assert.deepEqual(preview.medicines.map(line => [line.label, line.quantity]), [[TRAINING_PRODUCTS.flower.name, 1]]);
  assert.equal(preview.availablePence, pence(sage.payment.amount));
});
