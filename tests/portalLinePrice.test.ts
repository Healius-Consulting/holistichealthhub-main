import assert from 'node:assert/strict';
import test from 'node:test';
import { portalLinePrice, portalSavedLine, type PortalLinePriceInput } from '../src/utils/portalLinePrice.ts';

const line = (input: Partial<PortalLinePriceInput>): PortalLinePriceInput => ({
  quotedRetail: null,
  quantity: 1,
  orderQuantity: 1,
  totalPence: 0,
  dispensingFeePence: 0,
  pharmacyDeliveryPence: 0,
  ...input,
});

test('the price the pharmacy saved beats Curaleaf\'s quoted price, which is kept as the suggestion', () => {
  const price = portalLinePrice(line({ savedUnitPricePence: 9_500, quotedRetail: 85, totalPence: 9_500 }));
  assert.deepEqual(price, { retail: 95, suggestedRetail: 85 });
});

test('an older order whose saved price equals the quote shows the same price as before', () => {
  assert.deepEqual(
    portalLinePrice(line({ savedUnitPricePence: 8_500, quotedRetail: 85, quantity: 4, orderQuantity: 4, totalPence: 34_000 + 500, pharmacyDeliveryPence: 500 })),
    { retail: 85, suggestedRetail: 85 },
  );
  // Two packs with one pack's price off: the medicines total equals one pack, but a
  // price that matches Curaleaf's pack price is a pack price, not a basket total.
  assert.deepEqual(
    portalLinePrice(line({ savedUnitPricePence: 8_500, quotedRetail: 85, quantity: 2, orderQuantity: 2, totalPence: 8_500 })),
    { retail: 85, suggestedRetail: 85 },
  );
});

test('with no saved price the line falls back to the quote', () => {
  assert.deepEqual(portalLinePrice(line({ quotedRetail: 85, totalPence: 9_500 })), { retail: 85, suggestedRetail: 85 });
  assert.deepEqual(portalLinePrice(line({ savedUnitPricePence: 0, quotedRetail: 85, totalPence: 9_500 })), { retail: 85, suggestedRetail: 85 });
});

test('a saved price equal to the whole medicines total is spread over the packs', () => {
  const price = portalLinePrice(line({
    savedUnitPricePence: 19_000,
    quantity: 2,
    orderQuantity: 2,
    totalPence: 19_000 + 1_000 + 500,
    dispensingFeePence: 1_000,
    pharmacyDeliveryPence: 500,
  }));
  assert.deepEqual(price, { retail: 95 });
  // One pack: the total is the pack price, so nothing is divided.
  assert.deepEqual(portalLinePrice(line({ savedUnitPricePence: 9_500, totalPence: 9_500 })), { retail: 95 });
});

test('with no quote and no saved price the medicines total is spread over every pack on the order', () => {
  assert.deepEqual(
    portalLinePrice(line({ quantity: 1, orderQuantity: 4, totalPence: 40_000 + 1_000, dispensingFeePence: 1_000 })),
    { retail: 100 },
  );
  // Fees larger than the total leave no medicines figure, so the whole total is spread.
  assert.deepEqual(portalLinePrice(line({ orderQuantity: 2, totalPence: 1_000, dispensingFeePence: 2_000 })), { retail: 5 });
  assert.deepEqual(portalLinePrice(line({})), { retail: 0 });
});

test('each pack finds its own saved line, even with two packs of one formula on the order', () => {
  const lines = [
    { packId: 'bw-10g', productId: 'bw-10g', formulaId: 'beach-wedding', unitPricePence: 8_500 },
    { packId: 'bw-30g', productId: 'bw-30g', formulaId: 'beach-wedding', unitPricePence: 23_000 },
  ];
  assert.equal(portalSavedLine(lines, { packId: 'bw-10g', formulaId: 'beach-wedding' }, 0)?.unitPricePence, 8_500);
  assert.equal(portalSavedLine(lines, { packId: 'bw-30g', formulaId: 'beach-wedding' }, 1)?.unitPricePence, 23_000);
  // Listed in the other order, the 30g pack still finds its own line.
  assert.equal(portalSavedLine([...lines].reverse(), { packId: 'bw-30g', formulaId: 'beach-wedding' }, 0)?.unitPricePence, 23_000);
});

test('a saved line falls back to the formula, then the position, and an empty id never matches', () => {
  const lines = [
    { packId: '', productId: '', formulaId: '', unitPricePence: 8_500 },
    { packId: 'old-pack', productId: 'old-pack', formulaId: 'formula-b', unitPricePence: 6_000 },
  ];
  assert.equal(portalSavedLine(lines, { packId: 'new-pack', formulaId: 'formula-b' }, 0)?.unitPricePence, 6_000);
  assert.equal(portalSavedLine(lines, { packId: 'other', formulaId: '' }, 1)?.unitPricePence, 6_000);
  assert.equal(portalSavedLine(lines, { packId: '', formulaId: '' }, 1)?.unitPricePence, 6_000);
  assert.equal(portalSavedLine([], { packId: 'p1', formulaId: 'f1' }, 0), undefined);
});
