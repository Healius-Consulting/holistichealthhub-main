import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { placeTourCard, tourNeedsScroll, tourSpotlight } from '../src/training/workspaceTourPlacement.ts';
import { WORKSPACE_TOUR_STEPS } from '../src/training/workspaceTour.ts';

const screen = { width: 1280, height: 800 };
const card = { width: 360, height: 210 };
const inside = (place: { top: number; left: number }) =>
  place.top >= 12 && place.left >= 12 && place.top + card.height <= screen.height - 12 && place.left + card.width <= screen.width - 12;

test('the card goes below a target with room, and stays on screen', () => {
  const spot = tourSpotlight({ top: 100, left: 1100, width: 160, height: 60 }, screen)!;
  const place = placeTourCard(spot, card, screen);
  assert.equal(place.top, spot.top + spot.height + 12);
  assert.ok(inside(place), 'clamped back from the right edge');
});

test('the card goes above a target near the bottom, then beside, then in the corner', () => {
  const low = tourSpotlight({ top: 600, left: 100, width: 300, height: 120 }, screen)!;
  assert.ok(placeTourCard(low, card, screen).top + card.height <= low.top);
  const tall = tourSpotlight({ top: 80, left: 40, width: 500, height: 680 }, screen)!;
  const beside = placeTourCard(tall, card, screen);
  assert.ok(beside.left >= tall.left + tall.width && inside(beside));
  const page = tourSpotlight({ top: 0, left: 0, width: 1280, height: 3000 }, screen)!;
  const corner = placeTourCard(page, card, screen);
  assert.ok(inside(corner));
});

test('a target taller than the window is cut at its edges; one off screen has no spotlight', () => {
  const page = tourSpotlight({ top: 60, left: 20, width: 1200, height: 4000 }, screen)!;
  assert.equal(page.top + page.height, screen.height - 8);
  assert.equal(tourSpotlight({ top: 1200, left: 20, width: 300, height: 100 }, screen), null);
});

test('scrolls only when the target is partly or wholly out of view', () => {
  assert.equal(tourNeedsScroll({ top: 200, left: 0, width: 300, height: 200 }, screen), false);
  assert.equal(tourNeedsScroll({ top: 900, left: 0, width: 300, height: 200 }, screen), true);
  assert.equal(tourNeedsScroll({ top: 700, left: 0, width: 300, height: 200 }, screen), true);
  assert.equal(tourNeedsScroll({ top: 100, left: 0, width: 900, height: 2400 }, screen), false, 'a long table with its top in view stays put');
});

test('every step points at something specific before falling back to its page', () => {
  const pages = new Set(['orders-board', 'create-order', 'catalogue', 'finance', 'settings']);
  for (const step of WORKSPACE_TOUR_STEPS) assert.ok(!pages.has(step.targets[0] ?? ''), `${step.id} spotlights a whole page first`);
  const sources = ['src/pages/Orders.tsx', 'src/pages/create-order/OrderStepper.tsx', 'src/pages/FormularyPricing.tsx', 'src/pages/PharmacyFinance.tsx', 'src/pages/PharmacySettings.tsx']
    .map(path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')).join('\n');
  for (const id of ['orders-lanes', 'create-order-steps', 'catalogue-table', 'finance-summary', 'settings-tour-replay']) {
    assert.match(sources, new RegExp(`data-tour="${id}"`));
  }
});

test('the tour glides, and stays still for reduced motion', () => {
  const css = readFileSync(new URL('../src/components/WorkspaceTour.css', import.meta.url), 'utf8');
  assert.match(css, /\.workspace-tour__spot\{[^}]*transition: top/);
  assert.match(css, /prefers-reduced-motion: reduce\)\{\s*\.workspace-tour__spot,\s*\.workspace-tour__card\{\s*transition: none;/);
});

test('the Patients steps point at rows in the current patient list', () => {
  const patients = readFileSync(new URL('../src/pages/Patients.tsx', import.meta.url), 'utf8');
  assert.match(patients, /className=\{`patient-hub-row[^`]*`\} data-tour=\{tourTarget\}/);
  for (const id of ['patients-enquiry-record', 'patients-referred-record', 'patients-active-record']) {
    assert.match(patients, new RegExp(`return '${id}'`));
  }
});

test('the tour never mentions HHH fees', () => {
  for (const step of WORKSPACE_TOUR_STEPS) {
    assert.doesNotMatch(`${step.title} ${step.body}`, /£|\bfees?\b|commission/i, `${step.id} mentions money HHH charges`);
  }
});
