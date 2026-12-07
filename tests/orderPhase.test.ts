import assert from 'node:assert/strict';
import test from 'node:test';
import type { PatientOrder, Prescription } from '../src/context/AppContext.tsx';
import { hydrateSandboxWorkspace } from '../src/training/sandboxPack.ts';
import { orderPhase } from '../src/utils/orderPhase.ts';
import { orderStage } from '../src/utils/orderStage.ts';
import { buildPrescriptionWorkItems } from '../src/utils/prescriptionWorkItems.ts';

const frozen = new Date('2026-09-02T12:00:00.000Z');
const workspace = hydrateSandboxWorkspace('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', frozen);

function phaseOf(order: PatientOrder, prescription: Prescription = order.prescriptions[0]!) {
  return orderPhase({ order, prescription, stage: orderStage(order, frozen).stage });
}
const demo = (id: number) => {
  const order = workspace.orders.find(item => item.id === id);
  assert.ok(order, `missing demo order ${id}`);
  return order;
};

test('every demo order lands on the phase its board card describes', () => {
  // Two-prescription orders are checked per prescription below, as the board shows them.
  const board = workspace.orders.filter(order => order.id <= 114 && order.prescriptions.length === 1);
  const history = workspace.orders.filter(order => order.id > 114);
  assert.ok(history.length > 0);
  assert.equal(history.every(order => phaseOf(order).kind === 'collected'), true, 'past repeats are all collected');
  const kinds = Object.fromEntries(board.map(order => [order.orderNumber, phaseOf(order).kind]));
  assert.deepEqual(kinds, {
    'SBX-101': 'take-payment',
    'SBX-102': 'curaleaf-check',
    'SBX-103': 'shipped',
    'SBX-104': 'ready',
    'SBX-105': 'ready',
    'SBX-106': 'lab',
    'SBX-107': 'collected',
    'SBX-108': 'quote-review',
    'SBX-109': 'replace-or-refund',
    'SBX-110': 'refund-due',
    'SBX-111': 'shipped',
    'SBX-112': 'sending',
    'SBX-113': 'lab',
  });
});

test('a two-prescription order has a phase per prescription', () => {
  const phases = buildPrescriptionWorkItems({ order: demo(114), patient: null }).map(item => (
    orderPhase({ order: item.record.order, prescription: item.prescription!, stage: orderStage(item.record.order, frozen).stage }).kind
  ));
  assert.deepEqual(phases, ['shipped', 'replace-or-refund']);
});

test('split delivery: one pack arriving, one still with Curaleaf', () => {
  const phase = phaseOf(demo(111));
  assert.equal(phase.kind, 'shipped');
  if (phase.kind !== 'shipped') return;
  assert.equal(phase.parcel.arrivingPacks, 1);
  assert.equal(phase.parcel.stillWithCuraleafPacks, 1);
  assert.equal(phase.packs.total, 2);
});

test('lab acceptance counts the accepted packs', () => {
  const phase = phaseOf(demo(106));
  assert.deepEqual(phase.kind === 'lab' ? phase.packs : null, { total: 1, accepted: 1, shipped: 0, received: 0, collected: 0, onShelf: 0, withCuraleaf: 1 });
});

const base = demo(111);
const rx = base.prescriptions[0]!;
const withLine = (line: Partial<NonNullable<Prescription['fulfilmentLines']>[number]>, extras: Partial<Prescription> = {}): PatientOrder => ({
  ...base,
  prescriptions: [{ ...rx, ...extras, fulfilmentLines: [{ ...rx.fulfilmentLines![0]!, ...line }] }],
});

test('part ready: one pack on the shelf, the other still with Curaleaf', () => {
  const order = withLine({ shipped: 1, received: 1 }, { status: 'partially-received', receivedItems: [{ productId: rx.items[0]!.productId, quantityReceived: 1 }] });
  const phase = phaseOf(order);
  assert.equal(phase.kind, 'ready');
  if (phase.kind !== 'ready') return;
  assert.equal(phase.packs.onShelf, 1);
  assert.equal(phase.packs.withCuraleaf, 1);
  assert.equal(phase.parcel, null);
});

test('part ready with the second parcel on its way keeps both in view', () => {
  const order = withLine({ shipped: 2, received: 1 }, {
    status: 'partially-received',
    shipmentIds: ['s1', 's2'],
    shipmentStates: { s1: 'ready_for_collection', s2: 'dispatched_to_pharmacy' },
    shipments: [
      { id: 's1', items: [{ productId: rx.items[0]!.productId, packCount: 1 }] },
      { id: 's2', items: [{ productId: rx.items[0]!.productId, packCount: 1 }] },
    ],
  } as Partial<Prescription>);
  const phase = phaseOf(order);
  assert.equal(phase.kind, 'ready');
  if (phase.kind !== 'ready') return;
  assert.equal(phase.parcel?.shipmentId, 's2', 'the parcel to check in is the one not checked in yet');
  assert.equal(phase.parcel?.arrivingPacks, 1);
  assert.equal(phase.parcel?.receivedPacks, 1);
});

test('part collected, remainder still with Curaleaf: nothing to hand over yet', () => {
  const order = withLine({ shipped: 1, received: 1, collected: 1 }, { status: 'partially-received' });
  assert.equal(phaseOf(order).kind, 'lab');
});

test('manual placement and placement waits come before any purchase order', () => {
  const unplaced = demo(112);
  const manual = { ...unplaced, prescriptions: [{ ...unplaced.prescriptions[0]!, manualPlaceRequired: true }] };
  assert.equal(phaseOf(manual).kind, 'place-manually');

  const waiting = (stage: NonNullable<PatientOrder['curaleafPlacement']>['stage'], attentionReason: NonNullable<PatientOrder['curaleafPlacement']>['attentionReason'] = null) => phaseOf({
    ...unplaced,
    curaleafPlacement: { route: 'MANUAL_PRESCRIPTION', stage, attentionReason, updatedAt: frozen.toISOString(), slaDueAt: '2026-09-03T11:00:00.000Z', slaAlert: false },
  });
  assert.deepEqual(waiting('AWAITING_PRESCRIBER_VERIFICATION'), { kind: 'curaleaf-check', waitingOn: 'prescriber', followUpAt: '2026-09-03T11:00:00.000Z', followUpOverdue: false, nextCheckAt: null });
  assert.equal(waiting('UPLOAD_CORRECTION_REQUIRED').kind, 'curaleaf-needs-copy');
  assert.deepEqual(waiting('TERMINAL'), { kind: 'placement-stuck', terminal: true });
});

test('payment phases follow the payment route', () => {
  const awaiting = demo(101);
  assert.equal(phaseOf({ ...awaiting, payment: { ...awaiting.payment, route: 'worldpay' } }).kind, 'payment-link');
});

test('refund states and closure', () => {
  const refundDue = demo(110);
  const refund = refundDue.refund!;
  assert.equal(phaseOf({ ...refundDue, refund: { ...refund, status: 'verifying' } }).kind, 'refund-checking');
  assert.equal(phaseOf({ ...refundDue, refund: { ...refund, status: 'reconciliation_required' } }).kind, 'refund-reconcile');
  assert.deepEqual(phaseOf({ ...refundDue, refund: { ...refund, status: 'completed' } }), { kind: 'closed', how: 'refunded' });
});

test('a paid order Curaleaf still holds waits for their cancellation', () => {
  const shipped = demo(106);
  const order: PatientOrder = {
    ...shipped,
    cancellation: { status: 'awaiting_curaleaf_confirmation', reason: 'patient_request', note: '', requestedAt: frozen.toISOString(), requestedBy: null, paymentLinkStatus: 'not_applicable' },
  } as PatientOrder;
  assert.equal(phaseOf(order).kind, 'cancel-pending');
});

test('an active sibling keeps its own phase when the other prescription was cancelled and closed', () => {
  const live = demo(105).prescriptions[0]!;
  const cancelled = { ...demo(109).prescriptions[0]!, id: 9999 };
  const order: PatientOrder = { ...demo(105), prescriptions: [live, cancelled], resolution: { status: 'REPLACED' } as PatientOrder['resolution'] };
  const displayOrder = { ...order, prescriptions: [live] };
  assert.equal(orderPhase({ order, displayOrder, prescription: live, stage: 'ready' }).kind, 'ready');
});
