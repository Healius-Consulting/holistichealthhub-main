import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const ordersSource = readFileSync(new URL('../src/pages/Orders.tsx', import.meta.url), 'utf8');
const cssSource = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');

test('every phase shows the same six-step tracker, before and after the Curaleaf PO', () => {
  assert.doesNotMatch(ordersSource, /function OrderPlacementRail/);
  assert.doesNotMatch(ordersSource, /<OrderPlacementRail /);
  assert.doesNotMatch(ordersSource, /label="Pharmacy placement"/);
  assert.match(ordersSource, /function PhaseTracker/);
  assert.match(ordersSource, /buildPrescriptionStageRail\(order, prescription\)\.dispensing \?\? buildPreOrderSteps\(preOrder\)/);
  assert.match(ordersSource, /className="order-tracker" aria-label="Prescription fulfilment progress"/);
  // What is happening explains the stage, then the tracker, then the task.
  assert.match(ordersSource, /<section className="order-phase"[^>]*>\s*<PhaseNow [^\n]+\n\s*<ExpiryCountdown [^\n]+\n\s*\{TRACKED_PHASES\.includes\(phase\.kind\) \? \(\s*<PhaseTracker /);
  assert.doesNotMatch(ordersSource, /All prescriptions placed/);
  assert.doesNotMatch(ordersSource, /Waiting for remaining prescriptions/);
  assert.doesNotMatch(ordersSource, /prescriptions placed/);
});

test('Curaleaf support controls never fall back to an HHH order reference as a PO', () => {
  assert.doesNotMatch(ordersSource, /purchaseOrderId[^\n]+\?\? orderReference/);
  assert.match(ordersSource, /No Curaleaf PO created yet/);
  assert.match(ordersSource, /value=\{selectedPrescription\.purchaseOrderId\} label="PO reference"/);
});

test('order-list accessible names distinguish otherwise identical patients', () => {
  assert.match(ordersSource, /aria-label=\{`\$\{compactPatientName\(patientName\)\}, order \$\{listReference\}/);
  assert.match(ordersSource, /\$\{money\(workValue\)\}/);
  assert.match(ordersSource, /\$\{formatDate\(sourceOrder\.date\)\}/);
});

test('multi-prescription dialogs expose one accessible selected workflow', () => {
  assert.match(ordersSource, /function PrescriptionSwitcher/);
  assert.match(ordersSource, /role="tablist"/);
  assert.match(ordersSource, /selectedPrescriptionId/);
  assert.match(ordersSource, /role="tabpanel" id=\{`order-rx-panel-\$\{phasePrescription\.id\}`\}/);
  assert.match(ordersSource, /<OrderPhaseView\n\s+key=\{phasePrescription\.id\}/);
  assert.match(cssSource, /@media \(max-width: 640px\)[\s\S]+order-rx-switcher__tabs\{ display: none/);
});

test('handout confirmation is portalled above the order record stacking context', () => {
  assert.match(ordersSource, /handoutOrderId[\s\S]+createPortal\(/);
  assert.match(ordersSource, /chaseDeliveryModal \? createPortal\(/);
  assert.match(ordersSource, /callCuraleafModal \? createPortal\(/);
  assert.match(ordersSource, /document\.body/);
  assert.match(cssSource, /\.crm-dialog__scrim\{[\s\S]+z-index: 1400/);
  assert.match(cssSource, /\.order-handout-backdrop\{[^}]+z-index: 1520/);
});

test('the placement and prescription rails retain a compact 360px layout', () => {
  assert.match(cssSource, /@media \(max-width: 360px\)/);
  assert.match(cssSource, /order-stage-rail--placement[^{]+order-stage-rail__steps li\{ flex-basis: 50%/);
});

test('paid orders expose supplier contact without a direct cancellation escape', () => {
  assert.match(ordersSource, /Call Curaleaf to cancel/);
  assert.match(ordersSource, /Calling does not change this HHH order/);
  assert.doesNotMatch(ordersSource, /onResolve\('cancel'\)/);
  assert.doesNotMatch(ordersSource, /Curaleaf confirmed cancellation/);
});

test('cancelling an unpaid order offers a new draft with the same details, never a draft of a draft', () => {
  assert.match(ordersSource, /Keep Order<\/button>/);
  assert.match(ordersSource, /aria-hidden="true" \/> Create New Draft/);
  // Both answers that cancel ask "Are you sure?" first.
  assert.match(ordersSource, /onClick=\{\(\) => setConfirming\('redraft'\)\}/);
  assert.match(ordersSource, /onClick=\{\(\) => setConfirming\('cancel'\)\}/);
  assert.match(ordersSource, /<ConfirmDialog\s+tone=\{confirming === 'cancel' \? 'danger' : 'primary'\}/);
  assert.match(ordersSource, /onRedraft=\{onRequestRedraft && \(phase\?\.kind === 'take-payment' \|\| phase\?\.kind === 'payment-link'\)/);
  assert.match(ordersSource, /if \(next === 'redraft' && !hasCuraleafOrder && order\.payment\.status !== 'paid'\) \{\s*dispatch\(\{ type: 'START_DRAFT_FROM_ORDER'/);
});

test('sending from Create order lands on Orders with that order already open', () => {
  const createOrder = readFileSync(new URL('../src/pages/create-order/CreateOrderPage.tsx', import.meta.url), 'utf8');
  const target = createOrder.indexOf("dispatch({ type: 'SET_NAVIGATION_TARGET', target: { kind: 'order', key: String(activeOrder.id) } });");
  const toOrders = createOrder.indexOf("dispatch({ type: 'SET_SCREEN', screen: 'orders' });");
  assert.ok(target > 0, 'the sent order is set as the Orders target');
  assert.ok(toOrders > target, 'the target is set before switching to Orders, so Orders opens it on arrival');
  assert.match(ordersSource, /target\?\.kind !== 'order'/);
});
