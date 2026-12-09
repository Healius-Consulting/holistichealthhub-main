import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { authoritativeQuoteLineItems, authoritativeQuotePricing, evaluateQuoteGate, orderPatientTotalPence, quoteBasketFingerprint, quoteCheckInput, quotePaymentTotalPence } from './quote-gate.js';

const raw = {
  shippingPrice: '5.00',
  taxRate: '0',
  items: [{ packId: 'pack-a', quantity: 2, inStock: true, wholesalePackPrice: '68.00', patientPackPrice: '85.00' }],
};

describe('quote gates', () => {
  it('derives payment amount from the supplier quote and server fee', () => {
    const check = evaluateQuoteGate({ rawQuote: raw, basket: [{ packId: 'pack-a', quantity: 2 }], dispensingFeePence: 1000 });
    assert.equal(check.status, 'MATCHED');
    assert.equal(check.patientTotalPence, 18_000);
    assert.equal(quotePaymentTotalPence(check.quote, 1000), 18_000);
  });

  it('freezes totals and line prices from the supplier quote', () => {
    const check = evaluateQuoteGate({ rawQuote: raw, basket: [{ packId: 'pack-a', quantity: 2 }], dispensingFeePence: 1000 });
    const pricing = authoritativeQuotePricing(check);
    assert.equal(pricing.medicineTotalPence, 17_000);
    assert.equal(pricing.deliveryPence, 500);
    assert.equal(pricing.totalPence, 18_000);
    assert.deepEqual(pricing.unitPrices.get('pack-a'), { patientPence: 8_500, wholesalePence: 6_800 });
    assert.deepEqual(authoritativeQuoteLineItems([
      { packId: 'pack-a', quantity: 2, unitPricePence: 1, name: 'Caller metadata is retained' },
    ], check), [{
      packId: 'pack-a', quantity: 2, unitPricePence: 8_500, wholesalePackPricePence: 6_800,
      name: 'Caller metadata is retained',
    }]);
  });

  it('adds Pharmacy Delivery but never Curaleaf Delivery to a new patient total', () => {
    assert.equal(quotePaymentTotalPence(evaluateQuoteGate({ rawQuote: raw, basket: [{ packId: 'pack-a', quantity: 2 }] }).quote, 500, 1_500), 19_000);
  });

  it('retains Curaleaf Delivery for unstamped legacy-order rechecks', () => {
    assert.equal(quotePaymentTotalPence(evaluateQuoteGate({ rawQuote: raw, basket: [{ packId: 'pack-a', quantity: 2 }] }).quote, 500, 0, true), 18_000);
  });

  it('rejects incomplete or substituted baskets', () => {
    const check = evaluateQuoteGate({ rawQuote: raw, basket: [{ packId: 'pack-b', quantity: 2 }] });
    assert.equal(check.status, 'RECONCILIATION_REQUIRED');
  });

  it('holds out of stock before payment', () => {
    const check = evaluateQuoteGate({
      rawQuote: { ...raw, items: [{ ...raw.items[0], inStock: false }] },
      basket: [{ packId: 'pack-a', quantity: 2 }],
    });
    assert.equal(check.status, 'OUT_OF_STOCK');
  });

  const paidBaseline = () => {
    const baselineEvaluation = evaluateQuoteGate({ rawQuote: raw, basket: [{ packId: 'pack-a', quantity: 2 }] });
    return {
      id: 'quote-1', organisationId: 'org', orderId: 'order', phase: 'PRE_PAYMENT' as const, status: 'MATCHED' as const,
      basketFingerprint: quoteBasketFingerprint([{ packId: 'pack-a', quantity: 2 }]),
      quoteFingerprint: baselineEvaluation.quoteFingerprint,
      patientTotalPence: baselineEvaluation.patientTotalPence,
      wholesaleTotalPence: baselineEvaluation.wholesaleTotalPence,
      shippingPence: 500, taxPence: 0, rawQuote: raw, createdAt: '2026-01-01T00:00:00Z',
    };
  };
  const recheck = (rawQuote: unknown) => evaluateQuoteGate({
    rawQuote, basket: [{ packId: 'pack-a', quantity: 2 }], baseline: paidBaseline(),
  });

  it('places the order when the wholesale price is unchanged', () => {
    const check = recheck(raw);
    assert.equal(check.status, 'MATCHED');
    assert.equal(check.comparison.reason, 'quote_unchanged');
  });

  it('places the order when the wholesale price drops', () => {
    const check = recheck({ ...raw, items: [{ ...raw.items[0], wholesalePackPrice: '60.00' }] });
    assert.equal(check.status, 'MATCHED');
    assert.equal(check.comparison.reason, 'wholesale_decreased');
    assert.equal(check.comparison.wholesaleDeltaPence, -1_600);
    assert.equal(check.wholesaleTotalPence, 12_500);
  });

  it('holds the line when the wholesale price rises', () => {
    const check = recheck({ ...raw, items: [{ ...raw.items[0], wholesalePackPrice: '70.00' }] });
    assert.equal(check.status, 'REVIEW_REQUIRED');
    assert.equal(check.comparison.type, 'supplier_cost_changed');
  });

  it('holds a stock change even when the wholesale price drops', () => {
    const check = recheck({ ...raw, items: [{ ...raw.items[0], wholesalePackPrice: '60.00', stockStatus: 'low_stock' }] });
    assert.equal(check.status, 'REVIEW_REQUIRED');
    assert.equal(check.comparison.type, 'supplier_cost_changed');
  });

  it('holds a patient price change or a delivery change alongside a wholesale drop', () => {
    for (const changed of [
      { ...raw, items: [{ ...raw.items[0], patientPackPrice: '90.00' }] },
      { ...raw, items: [{ ...raw.items[0], patientPackPrice: '80.00' }] },
      { ...raw, items: [{ ...raw.items[0], patientPackPrice: '80.00', wholesalePackPrice: '60.00' }] },
      { ...raw, shippingPrice: '6.00', items: [{ ...raw.items[0], wholesalePackPrice: '60.00' }] },
      { ...raw, taxRate: '0.2', items: [{ ...raw.items[0], wholesalePackPrice: '60.00' }] },
    ]) {
      assert.equal(recheck(changed).status, 'REVIEW_REQUIRED');
    }
  });

  it('does not adopt a missing paid baseline', () => {
    const invalidBaseline = {
      id: 'quote-1', organisationId: 'org', orderId: 'order', phase: 'PRE_PAYMENT' as const, status: 'MATCHED' as const,
      basketFingerprint: quoteBasketFingerprint([{ packId: 'pack-a', quantity: 2 }]), quoteFingerprint: 'old',
      patientTotalPence: 17000, wholesaleTotalPence: 13600, shippingPence: 500, taxPence: 0,
      rawQuote: null, createdAt: '2026-01-01T00:00:00Z',
    };
    assert.equal(evaluateQuoteGate({ rawQuote: raw, basket: [{ packId: 'pack-a', quantity: 2 }], baseline: invalidBaseline }).status, 'RECONCILIATION_REQUIRED');
  });

  describe('orders that carry their own price', () => {
    // ORD-MXG85SCY-E60A9797C8: Curaleaf suggests £85 a pack, the pharmacy charged £95.
    const single = {
      shippingPrice: '0',
      taxRate: '0.2',
      items: [{ packId: 'pack-a', quantity: 1, inStock: true, wholesalePackPrice: '68.00', patientPackPrice: '85' }],
    };
    const basket = [{ packId: 'pack-a', quantity: 1 }];
    const order = { totalPence: 9_500, quoteSnapshot: { pricingPolicyVersion: 2 } };

    it('reads the order total for current-policy orders only', () => {
      assert.equal(orderPatientTotalPence(order), 9_500);
      assert.equal(orderPatientTotalPence({ totalPence: '9500', quoteSnapshot: { pricingPolicyVersion: 2 } }), 9_500);
      assert.equal(orderPatientTotalPence({ totalPence: 9_500, quoteSnapshot: {} }), null);
      assert.equal(orderPatientTotalPence({ totalPence: 9_500, quoteSnapshot: { pricingPolicyVersion: 1 } }), null);
      assert.equal(orderPatientTotalPence({ totalPence: 0, quoteSnapshot: { pricingPolicyVersion: 2 } }), null);
      assert.equal(orderPatientTotalPence({ totalPence: null, quoteSnapshot: { pricingPolicyVersion: 2 } }), null);
    });

    it("charges the pharmacy's price, not Curaleaf's suggested price, before payment", () => {
      const check = quoteCheckInput({
        organisationId: 'org', orderId: 'order', phase: 'PRE_PAYMENT', basket, rawQuote: single,
        orderPatientTotalPence: orderPatientTotalPence(order),
      });
      assert.equal(check.status, 'MATCHED');
      assert.equal(check.patientTotalPence, 9_500);
      assert.equal(check.wholesaleTotalPence, 6_800);
    });

    it('charges a discounted order total below the suggested price', () => {
      const check = evaluateQuoteGate({ rawQuote: single, basket, orderPatientTotalPence: 7_900 });
      assert.equal(check.status, 'MATCHED');
      assert.equal(check.patientTotalPence, 7_900);
    });

    it('still holds out-of-stock and substituted baskets', () => {
      assert.equal(evaluateQuoteGate({
        rawQuote: { ...single, items: [{ ...single.items[0], inStock: false }] }, basket, orderPatientTotalPence: 9_500,
      }).status, 'OUT_OF_STOCK');
      assert.equal(evaluateQuoteGate({
        rawQuote: single, basket: [{ packId: 'pack-b', quantity: 1 }], orderPatientTotalPence: 9_500,
      }).status, 'RECONCILIATION_REQUIRED');
    });

    it('keeps the patient unchanged when Curaleaf raises its cost after payment', () => {
      const pre = quoteCheckInput({ organisationId: 'org', orderId: 'order', phase: 'PRE_PAYMENT', basket, rawQuote: single, orderPatientTotalPence: 9_500 });
      const baseline = { ...pre, id: 'quote-1', createdAt: '2026-12-09T14:30:04Z' };
      const unchanged = evaluateQuoteGate({ rawQuote: single, basket, baseline, orderPatientTotalPence: 9_500 });
      assert.equal(unchanged.status, 'MATCHED');
      assert.equal(unchanged.patientTotalPence, 9_500);
      const risen = evaluateQuoteGate({
        rawQuote: { ...single, items: [{ ...single.items[0], wholesalePackPrice: '70.00' }] }, basket, baseline, orderPatientTotalPence: 9_500,
      });
      assert.equal(risen.status, 'REVIEW_REQUIRED');
      assert.equal(risen.comparison.type, 'supplier_cost_changed');
      assert.equal(risen.comparison.patientDeltaPence, 0);
      assert.equal(risen.comparison.wholesaleDeltaPence, 200);
    });

    it('leaves orders without their own total on the quote-derived amount', () => {
      const check = evaluateQuoteGate({ rawQuote: single, basket, orderPatientTotalPence: null });
      assert.equal(check.patientTotalPence, 8_500);
    });
  });
});
