import assert from 'node:assert/strict';
import test from 'node:test';
import type { PatientOrder } from '../src/context/AppContext.tsx';
import { hydrateSandboxWorkspace } from '../src/training/sandboxPack.ts';
import { orderBoardLane } from '../src/utils/orderBoardLanes.ts';
import { NEEDS_YOU_KINDS, needsYouGroups } from '../src/utils/needsYou.ts';
import { orderCancellationResolution, orderStage, stageMatchesFilter } from '../src/utils/orderStage.ts';
import { buildPrescriptionWorkItems, prescriptionWorkItemIsLive } from '../src/utils/prescriptionWorkItems.ts';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const now = new Date('2026-12-09T12:00:00Z');
const workspace = hydrateSandboxWorkspace(ORG, now);
const groups = needsYouGroups({ orders: workspace.orders, patients: workspace.crm, organisationId: ORG, now });
const items = groups.flatMap(group => group.items);

test('every card in the Orders board’s Needs Action lane is in Needs You', () => {
  const boardNeedsAction = workspace.orders
    .filter(order => order.organisationId === ORG && order.payment.status !== 'none')
    .filter(order => {
      const resolution = orderCancellationResolution(order);
      return resolution !== 'none' ? resolution === 'needs-action' : stageMatchesFilter(orderStage(order).stage, 'current');
    })
    .flatMap(order => buildPrescriptionWorkItems({ order, patient: null }))
    .filter(prescriptionWorkItemIsLive)
    .filter(work => orderBoardLane(work.record) === 'needs-action');
  assert.ok(boardNeedsAction.length >= 3, 'the demo has Needs Action cards to compare');
  for (const work of boardNeedsAction) {
    assert.ok(items.some(item => item.id.startsWith(`${work.key}:`)), `${work.key} is missing from Needs You`);
  }
});

test('the demo shows the refunds, the quote review and the old collection, most urgent first', () => {
  const kinds = groups.map(group => group.kind);
  assert.ok(kinds.includes('refund-due'));
  assert.ok(kinds.includes('replace-or-refund'));
  assert.ok(kinds.includes('quote-review'));
  assert.ok(kinds.includes('collection-overdue'));
  assert.deepEqual(kinds, [...kinds].sort((a, b) => NEEDS_YOU_KINDS.indexOf(a) - NEEDS_YOU_KINDS.indexOf(b)));
  assert.equal(items.filter(item => item.kind === 'follow-up').length, 0, 'every demo exception has a named task');
});

test('references match the board card', () => {
  const quote = items.find(item => item.kind === 'quote-review')!;
  assert.match(quote.reference, /-P1$/);
});

function unpaid(sentDaysAgo: number, route: 'worldpay' | 'till' = 'till'): PatientOrder {
  const template = workspace.orders.find(order => order.payment.status === 'sent')!;
  return {
    ...template,
    id: 9000 + sentDaysAgo,
    backendId: undefined,
    payment: { ...template.payment, route, sentAt: new Date(now.getTime() - sentDaysAgo * 86_400_000).toISOString() },
  } as PatientOrder;
}

test('a payment is chased after two days, not the day it was asked for', () => {
  const list = (order: PatientOrder) => needsYouGroups({ orders: [order], patients: workspace.crm, organisationId: ORG, now }).flatMap(group => group.items);
  assert.equal(list(unpaid(1)).length, 0);
  const chased = list(unpaid(3, 'worldpay'));
  assert.equal(chased.length, 1);
  assert.equal(chased[0]!.kind, 'payment-overdue');
  assert.match(chased[0]!.summary, /link sent 3 days ago/);
  assert.match(list(unpaid(2))[0]!.summary, /at the till/);
});

test('another pharmacy’s orders never show', () => {
  assert.equal(needsYouGroups({ orders: workspace.orders, patients: workspace.crm, organisationId: 'other-org', now }).length, 0);
});
