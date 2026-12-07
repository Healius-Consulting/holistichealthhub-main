import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ORDER_BOARD_LANES,
  orderBoardLane,
  orderBoardSection,
  orderBoardSlug,
  orderBoardStatusLabel,
  orderCardStageLabel,
  orderCardTagLabel,
  orderSplitCardLabel,
  recordAwaitingPayment,
  recordNeedsAction,
  recordReadyToCollect,
  type OrderBoardLane,
} from '../src/utils/orderBoardLanes.ts';
import { orderStage, type OrderStage } from '../src/utils/orderStage.ts';
import type { PatientOrder } from '../src/context/AppContext.tsx';

function line(partial: Record<string, unknown>) {
  return {
    productId: 'p1',
    ordered: 0,
    shipped: 0,
    received: 0,
    remaining: 0,
    collected: 0,
    requested: 0,
    sent: null,
    supplierReportedOrdered: 0,
    allocated: 0,
    returned: 0,
    backordered: false,
    quantityMismatch: false,
    ...partial,
  };
}

function record(order: Partial<PatientOrder>, stage: OrderStage) {
  return { order: { date: new Date(), prescriptions: [], payment: { status: 'paid' }, ...order } as PatientOrder, stage };
}

test('every live stage lands in exactly one lane', () => {
  const liveStages: OrderStage[] = ['awaiting-payment', 'paid', 'curaleaf-pending', 'curaleaf-approved', 'dispatched', 'delivered', 'ready', 'rejected'];
  const laneKeys = new Set(ORDER_BOARD_LANES.map(lane => lane.key));
  for (const stage of liveStages) {
    const lane = orderBoardLane(record({}, stage));
    assert.equal(laneKeys.has(lane), true, `${stage} produced unknown lane ${lane}`);
  }
});

test('lane assignment follows the documented stage mapping', () => {
  const expected: Array<[OrderStage, OrderBoardLane]> = [
    ['awaiting-payment', 'awaiting-payment'],
    ['paid', 'curaleaf'],
    ['curaleaf-pending', 'curaleaf'],
    ['curaleaf-approved', 'curaleaf'],
    ['dispatched', 'delivery'],
    ['delivered', 'ready'],
    ['ready', 'ready'],
    ['rejected', 'needs-action'],
  ];
  for (const [stage, lane] of expected) {
    assert.equal(orderBoardLane(record({}, stage)), lane, `${stage} should sit in ${lane}`);
  }
});

test('awaiting payment is its own lane and is not mixed into needs action exceptions', () => {
  const awaiting = record({ payment: { status: 'sent', amount: 120 } as PatientOrder['payment'] }, 'awaiting-payment');
  assert.equal(orderBoardLane(awaiting), 'awaiting-payment');
  assert.equal(recordAwaitingPayment(awaiting), true);
  // Still "work a human must pick up" for the summary tiles, just not an exception.
  assert.equal(recordNeedsAction(awaiting), true);

  const quoteReview = record({ quoteReview: { status: 'required' } as PatientOrder['quoteReview'] }, 'awaiting-payment');
  assert.equal(orderBoardLane(quoteReview), 'needs-action', 'an open quote review outranks the payment chase');
});

test('an open cancellation outranks wherever the packs are', () => {
  const cancelling = record({
    lifecycleStatus: 'cancelled',
    payment: { status: 'paid' } as PatientOrder['payment'],
    cancellation: { status: 'refund_required' } as PatientOrder['cancellation'],
    prescriptions: [{ status: 'cancelled' }] as PatientOrder['prescriptions'],
  }, 'delivered');
  assert.equal(orderBoardLane(cancelling), 'needs-action');
});

test('checked-in packs move to ready even while supplier remainder stays open', () => {
  const order = {
    date: new Date(),
    payment: { status: 'paid' },
    prescriptions: [{
      status: 'partially-received',
      fulfilmentLines: [line({ ordered: 5, shipped: 2, received: 2, remaining: 3, allocated: 2 })],
    }],
  } as PatientOrder;
  const resolved = orderStage(order);
  assert.equal(orderBoardLane({ order, stage: resolved.stage }), 'ready');
});

test('a split order with collectable packs stays in the handout queue', () => {
  // Ready outranks split: if a pack can be handed over now, the counter must see it.
  const order = {
    date: new Date(),
    payment: { status: 'paid' },
    prescriptions: [{
      status: 'ready',
      fulfilmentLines: [line({ ordered: 5, shipped: 2, received: 2, remaining: 3, allocated: 2 })],
    }],
  } as PatientOrder;
  const stage = orderStage(order).stage;
  assert.equal(stage, 'ready');
  assert.equal(orderBoardLane({ order, stage }), 'ready');
  assert.equal(recordReadyToCollect({ order, stage }), true);
  // The split state is not lost — it moves onto the card.
  assert.equal(orderSplitCardLabel({ order, stage }), '2 of 5 packs ready');
});

test('after a part collection the remainder follows the lab: accepted waits to ship, otherwise with Curaleaf', () => {
  const remainder = (allocated: number) => ({
    date: new Date(),
    payment: { status: 'paid' },
    prescriptions: [{
      status: 'partially-received',
      fulfilmentLines: [line({ ordered: 2, shipped: 1, received: 1, remaining: 1, allocated, collected: 1 })],
    }],
  } as PatientOrder);
  const accepted = remainder(2);
  const stage = orderStage(accepted).stage;
  assert.equal(stage, 'curaleaf-approved');
  assert.equal(recordReadyToCollect({ order: accepted, stage }), false);
  assert.equal(orderBoardLane({ order: accepted, stage }), 'delivery');
  assert.equal(orderBoardSection({ order: accepted, stage }, 'delivery', 'x').label, 'Waiting to be Shipped');
  assert.equal(orderSplitCardLabel({ order: accepted, stage }), '1 of 2 packs collected');

  const notYet = remainder(1);
  assert.equal(orderBoardLane({ order: notYet, stage: orderStage(notYet).stage }), 'curaleaf');
  assert.equal(orderBoardSection({ order: notYet, stage: orderStage(notYet).stage }, 'curaleaf', 'x').label, 'Awaiting Lab Acceptance');
});

test('Curaleaf allocation decides lab acceptance: nothing allocated waits for the lab, any allocation waits to ship', () => {
  const placed = (allocated: number) => ({
    date: new Date(),
    payment: { status: 'paid' },
    prescriptions: [{
      status: 'processing',
      placed: true,
      purchaseOrderId: 'PO-1',
      fulfilmentLines: [line({ ordered: 2, shipped: 0, received: 0, remaining: 2, allocated, collected: 0 })],
    }],
  } as PatientOrder);
  const where = (order: PatientOrder) => {
    const stage = orderStage(order).stage;
    const lane = orderBoardLane({ order, stage });
    return [lane, orderBoardSection({ order, stage }, lane, 'x').label, orderBoardStatusLabel({ order, stage })];
  };
  // PO CREATED: the lab has not picked anything.
  assert.deepEqual(where(placed(0)), ['curaleaf', 'Awaiting Lab Acceptance', 'Awaiting Lab Acceptance']);
  // PO PROCESSING: part picked. Accepted, and the card says how much.
  assert.deepEqual(where(placed(1)), ['delivery', 'Waiting to be Shipped', 'Waiting to be Shipped']);
  assert.equal(orderSplitCardLabel({ order: placed(1), stage: 'curaleaf-approved' }), '1 of 2 packs accepted');
  // PO FULLY_ALLOCATED: every pack picked.
  assert.deepEqual(where(placed(2)), ['delivery', 'Waiting to be Shipped', 'Waiting to be Shipped']);
  // A shipment exists: on the road.
  assert.equal(orderBoardStatusLabel({ order: placed(2), stage: 'dispatched' }), 'Out for Delivery');
});

test('the Delivery lane always shows whether a parcel is packing or on the road', () => {
  assert.equal(ORDER_BOARD_LANES.find(lane => lane.key === 'delivery')?.alwaysShowSections, true);
});

test('split card label names the stage the fraction refers to', () => {
  const inTransit = {
    date: new Date(),
    payment: { status: 'paid' },
    prescriptions: [{
      status: 'partially-received',
      fulfilmentLines: [line({ ordered: 5, shipped: 4, received: 2, remaining: 1, allocated: 4 })],
    }],
  } as PatientOrder;
  assert.equal(orderSplitCardLabel({ order: inTransit, stage: 'dispatched' }), '2 of 5 packs received');

  const awaitingDispatch = {
    date: new Date(),
    payment: { status: 'paid' },
    prescriptions: [{
      status: 'partially-received',
      fulfilmentLines: [line({ ordered: 5, shipped: 2, received: 2, remaining: 3, allocated: 2 })],
    }],
  } as PatientOrder;
  assert.equal(orderSplitCardLabel({ order: awaitingDispatch, stage: 'dispatched' }), '2 of 5 packs received');

  const notSplit = {
    date: new Date(),
    payment: { status: 'paid' },
    prescriptions: [{ status: 'received', fulfilmentLines: [line({ ordered: 2, shipped: 2, received: 2, allocated: 2 })] }],
  } as PatientOrder;
  assert.equal(orderSplitCardLabel({ order: notSplit, stage: 'delivered' }), null);
});

test('card stage copy only names Curaleaf on lab acceptance', () => {
  const stages: OrderStage[] = ['awaiting-payment', 'paid', 'curaleaf-pending', 'curaleaf-approved', 'dispatched', 'delivered', 'ready', 'collected', 'rejected', 'archived', 'cancelled'];
  for (const stage of stages) {
    const label = orderCardStageLabel(stage, 'Curaleaf Fallback');
    if (stage === 'curaleaf-approved') {
      assert.equal(label, 'Curaleaf Lab Acceptance');
      continue;
    }
    assert.equal(/curaleaf/i.test(label), false, `${stage} card label leaked the supplier name: ${label}`);
  }
});

test('sectioning is total: every live stage gets a section inside its own lane', () => {
  const liveStages: OrderStage[] = ['awaiting-payment', 'paid', 'curaleaf-pending', 'curaleaf-approved', 'dispatched', 'delivered', 'ready', 'rejected'];
  for (const stage of liveStages) {
    const entry = record({}, stage);
    const section = orderBoardSection(entry, orderBoardLane(entry), 'Needs action');
    assert.equal(typeof section.key, 'string');
    assert.equal(section.key.length > 0, true, `${stage} produced an empty section key`);
    assert.equal(section.label.length > 0, true, `${stage} produced an empty section label`);
  }
});

test('the With Curaleaf lane breaks down into its three real waits', () => {
  const seen = new Map<string, string>();
  for (const stage of ['paid', 'curaleaf-pending', 'curaleaf-approved'] as OrderStage[]) {
    const section = orderBoardSection(record({}, stage), 'curaleaf', 'unused');
    seen.set(section.key, section.label);
  }
  assert.deepEqual([...seen.keys()], ['processing', 'rx-check', 'awaiting-lab']);
});

test('a section heading and the card tag under it never say the same thing twice', () => {
  // The board hides a tag whose slug matches its section key, so these must agree.
  assert.equal(orderBoardSection(record({}, 'curaleaf-pending'), 'curaleaf', 'unused').key, orderBoardSlug(orderCardTagLabel('Prescription Check')));
  assert.equal(orderBoardSection(record({}, 'curaleaf-approved'), 'curaleaf', 'unused').key, orderBoardSlug(orderCardTagLabel('Awaiting Lab Acceptance')));
  assert.equal(orderBoardSection(record({}, 'curaleaf-approved'), 'delivery', 'unused').key, orderBoardSlug(orderCardTagLabel('Waiting to be Shipped')));
  assert.equal(orderBoardSection(record({}, 'dispatched'), 'delivery', 'unused').key, orderBoardSlug(orderCardTagLabel('Out for Delivery')));
  // Exceptions section on the card's own status, so they always match by construction.
  assert.equal(orderBoardSection(record({}, 'rejected'), 'needs-action', 'Quote review').key, orderBoardSlug('Quote review'));
});

test('a shipped split order sits in Delivery and keeps its pack count on the card', () => {
  const noneHere = {
    date: new Date(),
    payment: { status: 'paid' },
    prescriptions: [{ status: 'dispatched', fulfilmentLines: [line({ ordered: 2, shipped: 1, received: 0, remaining: 1, allocated: 1 })] }],
  } as PatientOrder;
  const someHere = {
    date: new Date(),
    payment: { status: 'paid' },
    prescriptions: [{ status: 'partially-received', fulfilmentLines: [line({ ordered: 2, shipped: 1, received: 1, remaining: 1, allocated: 1 })] }],
  } as PatientOrder;
  assert.equal(orderBoardLane({ order: noneHere, stage: 'dispatched' }), 'delivery');
  assert.equal(orderBoardSection({ order: noneHere, stage: 'dispatched' }, 'delivery', 'x').key, 'shipped');
  // The tag is not the hidden "Shipped": it says how much of the order is on the way.
  assert.equal(orderSplitCardLabel({ order: noneHere, stage: 'dispatched' }), '1 of 2 packs shipped');
  // Packs on the shelf leave Delivery for Ready to Collect.
  assert.equal(orderBoardLane({ order: someHere, stage: 'ready' }), 'ready');
  assert.notEqual(orderBoardSection({ order: someHere, stage: 'ready' }, orderBoardLane({ order: someHere, stage: 'ready' }), 'x').key, 'split-here');
});
