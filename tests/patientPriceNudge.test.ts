import assert from 'node:assert/strict';
import test from 'node:test';
import { clampPatientPricePence, formatGlanceMargin, marginSeemsHigh, nudgePatientPricePence, parsePatientPricePence } from '../src/utils/commercial.ts';

// Pharmacies set their own prices (client, 9 Dec 2026): no margin cap and no wholesale floor.
test('price steps move by whole pounds with no ceiling, and minus stops at £1.00', () => {
  assert.equal(nudgePatientPricePence(9_000, 1), 9_100);
  assert.equal(nudgePatientPricePence(9_000, -1), 8_900);
  assert.equal(nudgePatientPricePence(50_000, 10), 51_000);
  assert.equal(nudgePatientPricePence(150, -1), 150);
  assert.equal(nudgePatientPricePence(200, -1), 100);
});

test('a typed price is kept as typed, from 1p up', () => {
  assert.equal(clampPatientPricePence(1_000_000), 1_000_000);
  assert.equal(clampPatientPricePence(100), 100);
  assert.equal(clampPatientPricePence(-500), 1);
  assert.equal(clampPatientPricePence(0), 1);
});

test('the margin note shows only when profit is more than 100% of the wholesale cost', () => {
  assert.equal(marginSeemsHigh(13_600, 6_800), false);
  assert.equal(marginSeemsHigh(13_601, 6_800), true);
  assert.equal(marginSeemsHigh(1_000, 6_800), false);
  assert.equal(marginSeemsHigh(5_000, 0), false);
});

test('a price below cost shows its loss with a leading minus', () => {
  assert.equal(formatGlanceMargin(-22, 20), '−£22.00 · −110% margin');
  assert.equal(formatGlanceMargin(43, 85), '£43.00 · 50.6% margin');
});

test('typed prices parse to pence; anything else keeps the current price', () => {
  assert.equal(parsePatientPricePence('64.61'), 6_461);
  assert.equal(parsePatientPricePence('64.6'), 6_460);
  assert.equal(parsePatientPricePence(' £1,064.50 '), 106_450);
  assert.equal(parsePatientPricePence('70'), 7_000);
  assert.equal(parsePatientPricePence('.5'), 50);
  assert.equal(parsePatientPricePence('-3'), -300);
  assert.equal(parsePatientPricePence(''), null);
  assert.equal(parsePatientPricePence('abc'), null);
  assert.equal(parsePatientPricePence('6.4.1'), null);
});
