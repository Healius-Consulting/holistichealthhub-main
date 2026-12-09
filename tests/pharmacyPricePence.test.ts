import assert from 'node:assert/strict';
import test from 'node:test';
import { pharmacyPricePence, quotedDraftLineRetail, type PharmacyPriceOrder } from '../src/utils/commercial.ts';
import { draftCopyOfOrder } from '../src/utils/orderDraftCopy.ts';
import { hydrateSandboxWorkspace, TRAINING_PRODUCT } from '../src/training/sandboxPack.ts';
import type { PatientOrder } from '../src/context/AppContext.tsx';

const ORG = 'org-primary';
const PRODUCT = 'beach-wedding';

const order = (input: {
  id: number;
  date: string;
  retail?: number;
  status?: string;
  organisationId?: string;
  productId?: string;
}): PharmacyPriceOrder => ({
  id: input.id,
  organisationId: input.organisationId ?? ORG,
  date: new Date(input.date),
  payment: { status: input.status ?? 'paid' },
  prescriptions: [{ items: [{ productId: input.productId ?? PRODUCT, retail: input.retail ?? 85 }] }],
});

test('the latest order for the product wins, whatever order the list is in', () => {
  const orders = [
    order({ id: 1, date: '2026-11-01T10:00:00Z', retail: 85 }),
    order({ id: 3, date: '2026-12-01T10:00:00Z', retail: 95, status: 'sent' }),
    order({ id: 2, date: '2026-11-15T10:00:00Z', retail: 90 }),
  ];
  assert.equal(pharmacyPricePence(orders, ORG, PRODUCT), 9_500);
});

test('drafts and cancelled orders do not count', () => {
  const orders = [
    order({ id: 1, date: '2026-11-01T10:00:00Z', retail: 85, status: 'paid' }),
    order({ id: 2, date: '2026-11-20T10:00:00Z', retail: 99, status: 'cancelled' }),
    order({ id: 3, date: '2026-12-01T10:00:00Z', retail: 120, status: 'none' }),
  ];
  assert.equal(pharmacyPricePence(orders, ORG, PRODUCT), 8_500);
});

test('another pharmacy\'s orders are ignored', () => {
  const orders = [
    order({ id: 1, date: '2026-11-01T10:00:00Z', retail: 88 }),
    order({ id: 2, date: '2026-12-01T10:00:00Z', retail: 110, organisationId: 'org-other' }),
  ];
  assert.equal(pharmacyPricePence(orders, ORG, PRODUCT), 8_800);
  assert.equal(pharmacyPricePence(orders, 'org-other', PRODUCT), 11_000);
});

test('the order being priced is left out', () => {
  const orders = [
    order({ id: 1, date: '2026-11-01T10:00:00Z', retail: 85 }),
    order({ id: 2, date: '2026-12-01T10:00:00Z', retail: 95 }),
  ];
  assert.equal(pharmacyPricePence(orders, ORG, PRODUCT, 2), 8_500);
  assert.equal(pharmacyPricePence(orders, ORG, PRODUCT), 9_500);
});

test('a line with no price is skipped in favour of an older priced one', () => {
  const orders = [
    order({ id: 1, date: '2026-11-01T10:00:00Z', retail: 85 }),
    order({ id: 2, date: '2026-12-01T10:00:00Z', retail: 0 }),
  ];
  assert.equal(pharmacyPricePence(orders, ORG, PRODUCT), 8_500);
});

test('a later prescription on the same order is searched when the first lacks the product', () => {
  const orders: PharmacyPriceOrder[] = [{
    id: 1,
    organisationId: ORG,
    date: new Date('2026-12-01T10:00:00Z'),
    payment: { status: 'paid' },
    prescriptions: [
      { items: [{ productId: 'other-product', retail: 40 }] },
      { items: [{ productId: PRODUCT, retail: 92.5 }] },
    ],
  }];
  assert.equal(pharmacyPricePence(orders, ORG, PRODUCT), 9_250);
});

test('with nothing to go on it returns null, so new orders fall back to the RRP', () => {
  assert.equal(pharmacyPricePence([], ORG, PRODUCT), null);
  assert.equal(pharmacyPricePence([order({ id: 1, date: '2026-11-01T10:00:00Z', productId: 'other-product' })], ORG, PRODUCT), null);
  assert.equal(pharmacyPricePence([order({ id: 1, date: '2026-11-01T10:00:00Z', retail: 0 })], ORG, PRODUCT), null);
});

test('a paid replacement is skipped: the server priced it at the quote, not the pharmacy', () => {
  // The pharmacy charged £95; Curaleaf cancelled, and the replacement went out at the £85 RRP.
  const source = order({ id: 1, date: '2026-11-01T10:00:00Z', retail: 95 });
  const replacement = { ...order({ id: 2, date: '2026-12-01T10:00:00Z', retail: 85 }), redoContext: { isPaidRedo: true } };
  assert.equal(pharmacyPricePence([source, replacement], ORG, PRODUCT), 9_500);
  // A replacement that took its own payment was priced by staff as usual, so it counts.
  const unpaidRedo = { ...replacement, redoContext: { isPaidRedo: false } };
  assert.equal(pharmacyPricePence([source, unpaidRedo], ORG, PRODUCT), 8_500);
});

// Beach Wedding: RRP £85, wholesale £68.
const QUOTE = { patientPrice: 85, wholesalePrice: 68 };
const draftLine = { productId: PRODUCT, retail: 0 };
const draft = (redoContext?: { isPaidRedo?: boolean }) => ({ id: 99, organisationId: ORG, ...(redoContext ? { redoContext } : {}) });

test('a new draft line starts from the pharmacy\'s own price', () => {
  const orders = [order({ id: 1, date: '2026-11-01T10:00:00Z', retail: 95 })];
  assert.equal(quotedDraftLineRetail(orders, draft(), draftLine, QUOTE), 95);
  // With no price of its own yet, it starts at the RRP.
  assert.equal(quotedDraftLineRetail([], draft(), draftLine, QUOTE), 85);
  // A price staff set stays.
  assert.equal(quotedDraftLineRetail(orders, draft(), { ...draftLine, retail: 90, priceOverridden: true }, QUOTE), 90);
});

test('a paid replacement draft takes the quote price, whatever the pharmacy charged before', () => {
  // The source order was paid at £95, so the pharmacy's own price is £95. The server
  // charges the replacement at the £85 quote, so the draft must too, or Step 4 reports
  // "Amounts match" while the server asks for the £10 to be absorbed.
  const orders = [order({ id: 1, date: '2026-11-01T10:00:00Z', retail: 95 })];
  assert.equal(pharmacyPricePence(orders, ORG, PRODUCT, 99), 9_500);
  assert.equal(quotedDraftLineRetail(orders, draft({ isPaidRedo: true }), { ...draftLine, retail: 95 }, QUOTE), 85);
  // The server ignores staff prices on a replacement too.
  assert.equal(quotedDraftLineRetail(orders, draft({ isPaidRedo: true }), { ...draftLine, retail: 95, priceOverridden: true }, QUOTE), 85);
  // It charges the quote as it is.
  assert.equal(quotedDraftLineRetail([], draft({ isPaidRedo: true }), draftLine, { patientPrice: 120, wholesalePrice: 68 }), 120);
  // A replacement that is not carrying a payment is priced like any new order.
  assert.equal(quotedDraftLineRetail(orders, draft({ isPaidRedo: false }), draftLine, QUOTE), 95);
});

test('a kept price stays as set, above or below Curaleaf\'s numbers', () => {
  // Pharmacies set their own prices (client, 9 Dec 2026): no margin cap, no wholesale floor.
  assert.equal(quotedDraftLineRetail([], draft(), { ...draftLine, retail: 160, priceOverridden: true }, QUOTE), 160);
  assert.equal(quotedDraftLineRetail([], draft(), { ...draftLine, retail: 60, priceOverridden: true }, QUOTE), 60);
  // A saved price above the old cap carries into the next order unchanged.
  const orders = [order({ id: 1, date: '2026-11-01T10:00:00Z', retail: 150 })];
  assert.equal(quotedDraftLineRetail(orders, draft(), draftLine, QUOTE), 150);
});

const SANDBOX_ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const sandbox = hydrateSandboxWorkspace(SANDBOX_ORG, new Date('2026-09-02T12:00:00.000Z'));

test('in training, the catalogue\'s Your Price shows the demo order priced above RRP', () => {
  // SBX-101 charges £5 over the £85 RRP and is the latest flower order.
  assert.equal(pharmacyPricePence(sandbox.orders, SANDBOX_ORG, TRAINING_PRODUCT.id), (TRAINING_PRODUCT.retail + 5) * 100);
});

test('Cancel and redraft of SBX-101 keeps the price it was sent at', () => {
  const source = sandbox.orders.find(item => item.id === 101) as PatientOrder;
  const blank = { ...source, id: 999, prescriptions: [], payment: { ...source.payment, status: 'none' } } as PatientOrder;
  const redraft = draftCopyOfOrder(source, blank, 1);
  const quote = { patientPrice: TRAINING_PRODUCT.retail, wholesalePrice: TRAINING_PRODUCT.cost };
  const sourceLines = source.prescriptions.flatMap(rx => rx.items);
  for (const line of redraft.prescriptions.flatMap(rx => rx.items)) {
    const sent = sourceLines.find(item => item.productId === line.productId)!;
    assert.equal(quotedDraftLineRetail(sandbox.orders, redraft, line, quote), sent.retail, `${line.productId}`);
  }
});

test('the branch\'s saved price wins over the order history, and with none the history is used', () => {
  const orders = [order({ id: 1, date: '2026-11-01T10:00:00Z', retail: 85 })];
  assert.equal(pharmacyPricePence(orders, ORG, PRODUCT, undefined, { [PRODUCT]: 9_900 }), 9_900);
  assert.equal(pharmacyPricePence(orders, ORG, PRODUCT, undefined, { 'another-pack': 9_900 }), 8_500);
  assert.equal(pharmacyPricePence(orders, ORG, PRODUCT, undefined, {}), 8_500);
  assert.equal(pharmacyPricePence([], ORG, PRODUCT, undefined, { [PRODUCT]: 0 }), null);
});

test('a new order starts from the saved price, and a price typed on the draft still wins', () => {
  const draft = { id: 7, organisationId: ORG };
  const quote = { patientPrice: 85, wholesalePrice: 48 };
  assert.equal(quotedDraftLineRetail([], draft, { productId: PRODUCT, retail: 0 }, quote, { [PRODUCT]: 9_200 }), 92);
  assert.equal(quotedDraftLineRetail([], draft, { productId: PRODUCT, retail: 101, priceOverridden: true }, quote, { [PRODUCT]: 9_200 }), 101);
  assert.equal(quotedDraftLineRetail([], draft, { productId: PRODUCT, retail: 0 }, quote), 85);
});
