import assert from 'node:assert/strict';
import test from 'node:test';
import { clampPatientPricePence, linePriceError, nudgePatientPricePence, parsePatientPricePence } from '../src/utils/commercial.ts';

test('price steps stop on the wholesale floor and the 35% margin cap', () => {
  const wholesale = 6_800;
  const cap = nudgePatientPricePence(10_400, 10, wholesale);
  assert.equal(cap, 10_461);
  assert.equal(linePriceError(cap, wholesale), null);
  assert.equal(nudgePatientPricePence(cap, 1, wholesale), cap);
  assert.match(linePriceError(cap + 1, wholesale) ?? '', /35%/);

  const floor = nudgePatientPricePence(6_900, -10, wholesale);
  assert.equal(floor, wholesale);
  assert.equal(linePriceError(floor, wholesale), null);
  assert.equal(nudgePatientPricePence(floor, -1, wholesale), floor);
  assert.match(linePriceError(floor - 1, wholesale) ?? '', /wholesale/);
});

test('a step inside the band moves by exactly that many pounds', () => {
  assert.equal(nudgePatientPricePence(9_000, 1, 6_800), 9_100);
  assert.equal(nudgePatientPricePence(9_000, -1, 6_800), 8_900);
});

test('a typed price above or below the band snaps to the cap or the wholesale floor', () => {
  const wholesale = 4_200;
  const cap = clampPatientPricePence(1_000_000, wholesale);
  assert.equal(cap, 6_461);
  assert.equal(linePriceError(cap, wholesale), null);
  assert.equal(clampPatientPricePence(100, wholesale), wholesale);
  assert.equal(clampPatientPricePence(-500, wholesale), wholesale);
  assert.equal(clampPatientPricePence(5_000, wholesale), 5_000);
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
