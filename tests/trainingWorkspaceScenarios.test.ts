import assert from 'node:assert/strict';
import test from 'node:test';
import { hydrateSandboxWorkspace, sandboxOverviewSnapshot, sandboxPatientId, TRAINING_PRODUCTS } from '../src/training/sandboxPack.ts';
import { sandboxFinanceReport } from '../src/utils/sandboxFinanceReport.ts';
import { WORKSPACE_TOUR_STEPS } from '../src/training/workspaceTour.ts';
import {
  hydrateWorkspaceTourFromPreferences,
  mergeStaffPreferences,
  replayWorkspaceTour,
  setWorkspaceTourCompleted,
  workspaceTourCompleted,
} from '../src/training/workspaceTourPreferences.ts';
import { orderBoardLane, orderBoardSection, orderSplitCardLabel } from '../src/utils/orderBoardLanes.ts';
import { cancellationRefundDue, orderCancellationResolution, orderIsSplitFulfilment, orderStage } from '../src/utils/orderStage.ts';
import { buildPrescriptionWorkItems } from '../src/utils/prescriptionWorkItems.ts';
import { DEFAULT_ACCESSIBILITY_PREFERENCES } from '../src/accessibility/preferences.ts';

const organisationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const frozen = new Date('2026-09-02T12:00:00.000Z');
const workspace = hydrateSandboxWorkspace(organisationId, frozen);
const byId = (id: number) => {
  const order = workspace.orders.find(item => item.id === id);
  assert.ok(order, `missing sandbox order ${id}`);
  return order;
};
const laneFor = (id: number) => {
  const order = byId(id);
  return orderBoardLane({ order, stage: orderStage(order, frozen).stage });
};
const stageFor = (id: number) => orderStage(byId(id), frozen).stage;
const sectionFor = (id: number) => orderBoardSection({ order: byId(id), stage: stageFor(id) }, laneFor(id), 'unused').label;

test('sandbox pack matches the fill-list people: twelve orders on the board and their history', () => {
  assert.equal(workspace.orders.filter(order => order.id <= 114).length, 14);
  assert.equal(workspace.orders.length, 37);
  assert.equal(workspace.crm.length, 14);
  assert.equal(workspace.enquiries.length, 1);
  assert.equal(workspace.enquiries[0]?.caseReference, 'SBX-ENQ-01');
  assert.equal(workspace.enquiries[0]?.displayStatus, 'New enquiry');

  const casey = workspace.crm.find(patient => patient.id === sandboxPatientId(organisationId, 'casey'));
  const jamie = workspace.crm.find(patient => patient.id === sandboxPatientId(organisationId, 'jamie'));
  const morgan = workspace.crm.find(patient => patient.id === sandboxPatientId(organisationId, 'morgan'));
  assert.equal(casey?.status, 'Referred');
  assert.equal(workspace.orders.some(order => order.patientId === casey?.id), false);
  assert.equal(jamie?.status, 'Referred');
  assert.equal(byId(101).patientId, jamie?.id);
  assert.equal(morgan?.status, 'HHH approved');
  assert.equal(byId(107).patientId, morgan?.id);
  assert.equal(orderStage(byId(107)).stage, 'collected');
});

test('fill-list orders sit in the live lanes the tour points at', () => {
  assert.equal(stageFor(101), 'awaiting-payment');
  assert.equal(laneFor(101), 'awaiting-payment');
  assert.equal(stageFor(102), 'curaleaf-pending');
  assert.equal(laneFor(102), 'curaleaf');
  assert.equal(stageFor(103), 'dispatched');
  assert.equal(laneFor(103), 'delivery');
  assert.equal(byId(104).prescriptions[0]?.status, 'received');
  assert.ok(byId(104).prescriptions[0]?.goodsInAt);
  assert.equal(laneFor(104), 'ready');
  assert.equal(stageFor(105), 'ready');
  assert.equal(laneFor(105), 'ready');
  // Accepted by the lab and being packed: Delivery, waiting to be shipped.
  assert.equal(stageFor(106), 'curaleaf-approved');
  assert.equal(laneFor(106), 'delivery');
  assert.equal(sectionFor(106), 'Waiting to be Shipped');
  assert.equal(sectionFor(103), 'Out for Delivery');
  assert.equal(sectionFor(111), 'Out for Delivery');
  assert.equal(laneFor(108), 'needs-action');
  assert.equal(byId(108).quoteReview?.type, 'patient_price_changed');
  assert.equal(orderCancellationResolution(byId(109)), 'needs-action');
  assert.equal(byId(109).prescriptions[0]?.purchaseOrderState, 'CANCELLED');
  assert.equal(byId(109).cancellation?.status, 'resolution_required', 'as the Curaleaf poller writes it');
  assert.equal(cancellationRefundDue(byId(109)), true);
  assert.equal(byId(110).refund?.status, 'pending_confirmation');
  assert.equal(orderCancellationResolution(byId(110)), 'needs-action');
  assert.equal(orderIsSplitFulfilment(byId(111)), true);
  assert.equal(laneFor(111), 'delivery');
  assert.equal(byId(111).prescriptions.length, 1);
  assert.equal(stageFor(112), 'paid');
  assert.equal(laneFor(112), 'curaleaf');
  assert.ok(byId(112).prescriptions[0]?.items.length);
  // Purchase order sent, nothing allocated: still with Curaleaf, awaiting the lab.
  assert.equal(byId(113).prescriptions[0]?.purchaseOrderState, 'CREATED');
  assert.equal(stageFor(113), 'curaleaf-approved');
  assert.equal(laneFor(113), 'curaleaf');
  assert.equal(sectionFor(113), 'Awaiting Lab Acceptance');
});

test('a two-prescription order splits into a card per prescription', () => {
  const order = byId(114);
  assert.equal(order.prescriptions.length, 2);
  assert.equal(order.prescriptionRefundsEnabled, true);
  // Stage at the frozen date, as the board would see it on the demo day.
  const [flower, oil] = buildPrescriptionWorkItems({ order, patient: null })
    .map(item => ({ ...item, record: { ...item.record, stage: orderStage(item.record.order, frozen).stage } }));
  assert.ok(flower && oil);

  // Rx 1: one of two flower packs shipped.
  assert.equal(flower.record.stage, 'dispatched');
  assert.equal(orderBoardLane(flower.record), 'delivery');
  assert.equal(orderBoardSection(flower.record, 'delivery', 'unused').label, 'Out for Delivery');
  assert.equal(orderSplitCardLabel(flower.record), '1 of 2 packs shipped');
  assert.equal(flower.record.order.cancellation, undefined, 'the cancellation stays with the oil');

  // Rx 2: Curaleaf's lab turned the oil down, which arrives as a cancelled purchase order.
  assert.equal(oil.prescription?.purchaseOrderState, 'CANCELLED');
  assert.equal(oil.prescription?.fulfilmentLines?.[0]?.allocated, 0);
  assert.equal(orderBoardLane(oil.record), 'needs-action');
  assert.equal(orderCancellationResolution(oil.record.order), 'needs-action');
  assert.equal(oil.record.order.cancellation?.status, 'resolution_required');
});

test('sandbox pack is honest: no empty Processing draft, Training flower, or fake GMC wall', () => {
  assert.equal(workspace.orders.some(order => order.orderNumber === 'TRAINING-100' || order.payment.status === 'none'), false);
  const names = workspace.orders.flatMap(order => order.prescriptions.flatMap(rx => rx.items.map(item => item.name)));
  const demoNames = Object.values(TRAINING_PRODUCTS).map(product => product.name);
  assert.equal(names.every(name => demoNames.includes(name as typeof demoNames[number])), true);
  assert.equal(new Set(names).size, 3, 'orders use the flower, the oil and the vape');
  assert.ok(workspace.orders.some(order => order.prescriptions.some(rx => rx.items.length > 1)), 'some orders have more than one medicine');
  assert.equal(workspace.orders.every(order => order.prescriptions.every(rx => !rx.prescriberGmcNumber)), true);
  assert.equal(workspace.orders.every(order => order.prescriptions.every(rx => !rx.carrier)), true);
  const notes = workspace.orders.map(order => order.payment.manualNotes ?? '');
  assert.equal(notes.some(note => note.includes('Training flower') || note.includes('Training courier')), false);
});

test('demo people look real but can never be contacted, and their names stay out of URLs', () => {
  for (const patient of workspace.crm) {
    assert.match(patient.email, /@example\.com$/);
    assert.match(patient.mobile, /^07700 900\d{3}$/, 'Ofcom drama range');
    assert.ok(patient.address.length > 10, 'a street address, not a postcode alone');
    assert.equal(patient.triedTwoTreatments, true);
    assert.equal(patient.psychiatricExclusion, false);
    assert.ok(patient.heardAbout);
    const first = patient.name.split(' ')[0]!.toLowerCase();
    assert.equal(patient.id.toLowerCase().includes(first), false, `${patient.name}'s id carries no name`);
  }
  assert.ok(new Set(workspace.crm.map(patient => patient.referredAt?.slice(0, 10))).size > 8, 'referred on different days');
});

test('patient status follows the live rules: active once sent to Curaleaf, inactive after 56 days unpaid', () => {
  const status = (slug: Parameters<typeof sandboxPatientId>[1]) => workspace.crm.find(patient => patient.id === sandboxPatientId(organisationId, slug))?.commercialStatus;
  for (const slug of ['morgan', 'taylor', 'rowan', 'quinn', 'blair', 'avery', 'sage', 'harper', 'riley', 'ellis'] as const) assert.equal(status(slug), 'Active', slug);
  for (const slug of ['casey', 'jamie', 'drew'] as const) assert.equal(status(slug), 'Referred', slug);
  assert.equal(status('jordan'), 'Inactive');
});

test('every step on a demo order happens after the one before it', () => {
  for (const order of workspace.orders) {
    const created = new Date(order.date).getTime();
    assert.ok(created <= frozen.getTime(), `${order.orderNumber} is not in the future`);
    if (order.payment.paidAt) assert.ok(new Date(order.payment.paidAt).getTime() >= created, `${order.orderNumber} paid after it was created`);
    for (const rx of order.prescriptions) {
      const steps = [rx.placedAt, rx.goodsInAt, rx.readyAt].filter(Boolean).map(value => new Date(value!).getTime());
      assert.deepEqual(steps, [...steps].sort((left, right) => left - right), `${order.orderNumber} steps in order`);
      if (rx.placedAt) assert.ok(new Date(rx.placedAt).getTime() >= created, `${order.orderNumber} sent to Curaleaf after it was created`);
    }
  }
});

test('the demo Overview is worked out from the demo orders, on the live rules', () => {
  const overview = sandboxOverviewSnapshot(organisationId, frozen, 'Primary Branch');
  assert.equal(overview.enquiries.pendingCount, 1);
  assert.equal(overview.summary.awaitingPayment, 1);
  // Live flags only payments and collections waiting 10 days or more, named "Surname, F".
  assert.deepEqual(overview.priorityItems.map(item => [item.kind, item.orderReference, item.maskedPatientLabel]), [
    ['collection', '#SBX-105', 'Hale, R'],
    ['payment', '#SBX-101', 'Cole, J'],
  ]);
  assert.equal(overview.patientCensus?.activeAllTime, 10);
  assert.equal(overview.patientCensus?.referredAllTime, 3);
  // The month's money is the same figure Financials shows for this month.
  const month = sandboxFinanceReport({ organisationId, orders: workspace.orders, patientName: () => '', range: { from: '2026-09-01', to: '2026-09-02' }, now: frozen });
  assert.equal(overview.finance?.revenuePence, month.totals.revenuePence);
  assert.equal(overview.finance?.grossProfitPence, month.totals.grossProfitPence);
  assert.ok(overview.finance?.comparison, 'compared with the same days last month');
  const change = overview.finance?.comparison?.revenuePercent;
  assert.ok(change != null && Math.abs(change) < 100, `regulars reorder monthly, so the month-on-month change is believable (${change}%)`);
});

test('tour walks every pharmacy section in order', () => {
  assert.deepEqual(WORKSPACE_TOUR_STEPS.map(step => step.screen), [
    'home', 'home', 'home', 'home', 'home',
    'patients', 'patients', 'patients',
    'orders', 'create', 'formulary', 'finance', 'settings',
  ]);
  assert.equal(WORKSPACE_TOUR_STEPS.some(step => /[A-Z][a-z]+ [A-Z][a-z]+/.test(step.body) && step.body.includes('@')), false);
});

test('skip and complete persist on preferences; replay clears the flag', () => {
  hydrateWorkspaceTourFromPreferences(undefined, false);
  assert.equal(workspaceTourCompleted(), false);
  setWorkspaceTourCompleted(true);
  assert.equal(workspaceTourCompleted(), true);
  assert.equal(mergeStaffPreferences(DEFAULT_ACCESSIBILITY_PREFERENCES).workspaceTourCompleted, true);
  replayWorkspaceTour();
  assert.equal(workspaceTourCompleted(), false);
  assert.equal(mergeStaffPreferences(DEFAULT_ACCESSIBILITY_PREFERENCES).workspaceTourCompleted, false);
});
