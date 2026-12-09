import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { toPortalOrder } from './pharmacy-contracts.js';

/**
 * The medicine lines carry their full price, so the workspace needs the order's discount
 * to show lines that add up to what the patient is charged.
 */
function unpaidOrder(snapshotExtra: Record<string, unknown> = {}) {
  return {
    id: 'order-1',
    organisationId: 'org-1',
    orderNumber: 'HHH-1001',
    patientId: 'patient-1',
    status: 'SUBMITTED',
    fulfilmentStatus: 'SUPPLIER_PENDING',
    paymentStatus: 'PENDING',
    paymentRoute: 'MANUAL',
    currency: 'GBP',
    medicineTotalPence: 16500,
    dispensingFeePence: 0,
    pharmacyDeliveryPence: 500,
    deliveryPence: 0,
    totalPence: 17000,
    createdAt: '2026-08-20T09:00:00.000Z',
    updatedAt: '2026-08-20T09:00:00.000Z',
    submittedAt: '2026-08-20T09:00:00.000Z',
    quoteSnapshot: {
      lineItems: [{ packId: 'p1', productId: 'p1', quantity: 2, unitPricePence: 8500 }],
      ...snapshotExtra,
    },
  };
}

describe('the order discount reaches the pharmacy workspace', () => {
  it('passes on the discount saved when the order was created', () => {
    assert.equal(toPortalOrder(unpaidOrder({ orderDiscountPence: 500 }) as never).orderDiscountPence, 500);
  });

  it('reads 0 for an order saved without one', () => {
    assert.equal(toPortalOrder(unpaidOrder() as never).orderDiscountPence, 0);
  });

  it('never passes on a negative or unreadable discount', () => {
    assert.equal(toPortalOrder(unpaidOrder({ orderDiscountPence: -500 }) as never).orderDiscountPence, 0);
    assert.equal(toPortalOrder(unpaidOrder({ orderDiscountPence: 'five pounds' }) as never).orderDiscountPence, 0);
    assert.equal(toPortalOrder(unpaidOrder({ orderDiscountPence: 499.6 }) as never).orderDiscountPence, 500);
  });
});

/**
 * An order priced under the current policy charges the pharmacy's own line price, so the
 * line must carry that price, not Curaleaf's suggested one, or the line and the total
 * disagree on screen. Curaleaf's price stays on the quote for the RRP comparison.
 */
describe('the pharmacy\'s own line price reaches the workspace', () => {
  const rawQuote = {
    shippingPrice: '5.00',
    taxRate: '0',
    items: [{ packId: 'p1', quantity: 1, inStock: true, wholesalePackPrice: '68.00', patientPackPrice: '85.00' }],
  };
  const pricedAbove = (snapshotExtra: Record<string, unknown> = {}) => ({
    ...unpaidOrder(),
    medicineTotalPence: 9500,
    pharmacyDeliveryPence: 0,
    totalPence: 9500,
    quoteSnapshot: {
      lineItems: [{ packId: 'p1', productId: 'p1', quantity: 1, unitPricePence: 9500 }],
      pricingQuote: rawQuote,
      quote: rawQuote,
      pricingPolicyVersion: 2,
      ...snapshotExtra,
    },
  });

  it('sends the saved £95 rather than the quoted £85, and keeps £85 on the quote', () => {
    const mapped = toPortalOrder(pricedAbove() as never);
    assert.equal(mapped.lineItems[0]?.unitPricePence, 9500);
    assert.equal(mapped.pricingQuote?.items[0]?.patientPackPrice, '85.00');
    assert.equal(mapped.totalPence, 9500);
  });

  it('sends the saved price from the SQL order lines too', () => {
    const mapped = toPortalOrder({
      ...pricedAbove(),
      sqlLines: [{ packId: 'p1', productId: 'p1', quantity: 1, unitPricePence: 9500 }],
    } as never);
    assert.equal(mapped.lineItems[0]?.unitPricePence, 9500);
    assert.equal(mapped.pricingQuote?.items[0]?.patientPackPrice, '85.00');
  });

  it('falls back to the quote when the line has no saved price', () => {
    const mapped = toPortalOrder(pricedAbove({ lineItems: [{ packId: 'p1', productId: 'p1', quantity: 1 }] }) as never);
    assert.equal(mapped.lineItems[0]?.unitPricePence, 8500);
  });

  it('keeps the quote first on orders priced before the current policy', () => {
    const mapped = toPortalOrder(pricedAbove({ pricingPolicyVersion: 1 }) as never);
    assert.equal(mapped.lineItems[0]?.unitPricePence, 8500);
  });
});
