import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';

// Order creation needs a live quote to exercise end to end, so this pins the wiring.
describe('order creation records the prices-confirmed tick', () => {
  const router = readFileSync(new URL('./order.router.ts', import.meta.url), 'utf8');

  it('accepts the tick as optional, so an older frontend still creates orders', () => {
    assert.match(router, /pricesConfirmed: z\.boolean\(\)\.optional\(\),/);
  });

  it('stores who confirmed and when only when the tick was sent', () => {
    assert.match(router, /\.\.\.\(input\.pricesConfirmed \? \{ priceConfirmation: \{ confirmedAt: new Date\(\)\.toISOString\(\), staffUid: scope\.uid \} \} : \{\}\)/);
  });

  it('no longer rejects a price for its margin', () => {
    assert.doesNotMatch(router, /linePriceError|discountFloorError/);
  });
});
