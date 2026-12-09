import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_RETENTION_WINDOWS,
  applyStaffLinePrices,
  discountFromInput,
  inactiveFromLastPayment,
  inferRetention,
  marginSeemsHigh,
  medicinesGrossProfitPence,
  orderTotalError,
  prefillPatientPricePence,
  proportionalDiscountShare,
  weightedMarginPercent,
} from './rules.js';

describe('line prices', () => {
  const quoteItems = [{ packId: 'P1', patientPence: 8_500, wholesalePence: 5_000 }];
  const price = (unitPricePence: number, discountPence = 0) => applyStaffLinePrices({
    lines: [{ packId: 'P1', quantity: 1, unitPricePence }],
    quoteItems,
    discountPence,
    pharmacyDeliveryPence: 0,
  });

  it('accepts any price the pharmacy sets, above the old 35% cap or below wholesale', () => {
    assert.ok(!('error' in price(20_000)));
    assert.ok(!('error' in price(1_000)));
  });

  it('warns, without blocking, only when profit is more than 100% of the wholesale cost', () => {
    assert.equal(marginSeemsHigh(10_000, 5_000), false);
    assert.equal(marginSeemsHigh(10_001, 5_000), true);
    assert.equal(marginSeemsHigh(10_001, 0), false);
  });

  it('starts from the saved price, otherwise the RRP, with no band', () => {
    assert.equal(prefillPatientPricePence({ savedPence: 25_000, rrpPence: 20_000 }), 25_000);
    assert.equal(prefillPatientPricePence({ savedPence: null, rrpPence: 20_000 }), 20_000);
  });
});

describe('order discount', () => {
  it('discounts medicines only, below wholesale if the pharmacy chooses, but not to a £0 order', () => {
    assert.equal(discountFromInput(20_000, { mode: 'percent', percent: 10 }), 2_000);
    const discounted = applyStaffLinePrices({ lines: [{ packId: 'P1', quantity: 1, unitPricePence: 8_500 }], quoteItems: [{ packId: 'P1', patientPence: 8_500, wholesalePence: 5_000 }], discountPence: 5_000, pharmacyDeliveryPence: 0 });
    assert.ok(!('error' in discounted) && discounted.totalPence === 3_500);
    const free = applyStaffLinePrices({ lines: [{ packId: 'P1', quantity: 1, unitPricePence: 8_500 }], quoteItems: [{ packId: 'P1', patientPence: 8_500, wholesalePence: 5_000 }], discountPence: 9_000, pharmacyDeliveryPence: 0 });
    assert.ok('error' in free && /above £0/.test(free.error));
    assert.equal(orderTotalError(1), null);
  });

  it('splits a partial refund discount in proportion to the line price', () => {
    assert.equal(proportionalDiscountShare(12_000, 20_000, 2_000), 1_200);
  });
});

describe('medicines-only margin', () => {
  it('uses medicine revenue after discount, not delivery, and weights the period', () => {
    assert.equal(medicinesGrossProfitPence(19_795, 16_395), 3_400);
    assert.equal(weightedMarginPercent(3_400, 19_795), 17.2);
    assert.equal(weightedMarginPercent(11_000, 40_000), 27.5);
  });
});

describe('inactive patients', () => {
  it('waits 56 days from the payment, including when that payment was later refunded', () => {
    const paid = '2026-07-01T00:00:00.000Z';
    assert.equal(inactiveFromLastPayment(paid, new Date('2026-08-25T00:00:00.000Z')), false);
    assert.equal(inactiveFromLastPayment(paid, new Date('2026-08-26T00:00:00.000Z')), true);
  });
});

describe('inferred retention', () => {
  const start = '2026-01-01T00:00:00.000Z';

  it('qualifies on day 120 when the first three windows each have a prescription', () => {
    const result = inferRetention({
      periodStart: start,
      prescriptionDates: ['2026-01-01T00:00:00.000Z', '2026-01-31T00:00:00.000Z', '2026-05-01T00:00:00.000Z'],
      asOf: '2026-05-01T00:00:00.000Z',
    });
    assert.equal(result.status, 'Qualified');
    assert.deepEqual(result.met, ['W1', 'W2', 'W3']);
  });

  it('counts three early prescriptions as the initial appointment only', () => {
    const result = inferRetention({
      periodStart: start,
      prescriptionDates: ['2026-01-01T00:00:00.000Z', '2026-01-11T00:00:00.000Z', '2026-01-21T00:00:00.000Z'],
      asOf: '2026-01-21T00:00:00.000Z',
    });
    assert.deepEqual(result.met, ['W1']);
    assert.equal(result.status, 'On track');
  });

  it('is at risk when the one-month window closes empty', () => {
    const result = inferRetention({
      periodStart: start,
      prescriptionDates: ['2026-01-01T00:00:00.000Z'],
      asOf: '2026-03-03T00:00:00.000Z',
    });
    assert.equal(result.status, 'At risk');
  });

  it('follows a narrower W2 window on the next evaluation', () => {
    const dates = ['2026-01-01T00:00:00.000Z', '2026-02-20T00:00:00.000Z'];
    const asOf = '2026-03-15T00:00:00.000Z';
    assert.equal(inferRetention({ periodStart: start, prescriptionDates: dates, asOf }).status, 'On track');
    assert.equal(inferRetention({
      periodStart: start,
      prescriptionDates: dates,
      asOf,
      settings: { ...DEFAULT_RETENTION_WINDOWS, w2EndDay: 40 },
    }).met.includes('W2'), false);
  });
});
