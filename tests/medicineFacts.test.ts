import assert from 'node:assert/strict';
import test from 'node:test';
import { medicineFacts } from '../src/utils/medicineFacts.ts';
import type { CatalogueItem, LineItem } from '../src/context/AppContext.tsx';

const line: LineItem = { productId: 'p1', name: 'Curaleaf oil 30ml', qty: 2, cost: 62, retail: 120 };

test('a medicine hover card leads with what it is, then its price', () => {
  const catalogue: CatalogueItem[] = [{ id: 'p1', name: 'Curaleaf oil 30ml', cost: 62, retail: 120, availability: 'in', type: 'oil', packSize: 30, unit: 'ml', sku: 'CL-OIL-30' }];
  assert.deepEqual(medicineFacts(line, catalogue), [
    ['Form', 'Oil'],
    ['Pack size', '30 ml'],
    ['Price per pack', '£120.00'],
    ['Line total', '£240.00 for 2 packs'],
    ['Wholesale cost', '£62.00 a pack, ex VAT'],
    ['SKU', 'CL-OIL-30'],
    ['Curaleaf name', 'Curaleaf oil 30ml'],
  ]);
});

test('the hover card gives the strength read from the name, every listed SKU and Curaleaf\'s own wording', () => {
  const flower: LineItem = { productId: 'live-1', name: 'Cura-GZZ Flower THC 23% CBD <1%', qty: 1, cost: null, retail: 85 };
  const catalogue: CatalogueItem[] = [{ id: 'live-1', name: 'Cura-GZZ Flower THC 23% CBD <1%', cost: null, retail: 85, availability: 'in', type: 'flos', form: 'FLOS', packSize: 10, unit: 'g' }];
  assert.deepEqual(medicineFacts(flower, catalogue, ['M011124', 'SPSTM00580']), [
    ['Form', 'Flower'],
    ['Strength', 'THC 23% · CBD <1%'],
    ['Pack size', '10 g'],
    ['Price per pack', '£85.00'],
    ['SKUs', 'M011124, SPSTM00580'],
    ['Curaleaf name', 'Cura-GZZ Flower THC 23% CBD <1%'],
  ]);
});

test('without a catalogue entry it shows only what the order line knows', () => {
  assert.deepEqual(medicineFacts({ ...line, qty: 1, cost: null }, []), [
    ['Price per pack', '£120.00'],
    ['Curaleaf name', 'Curaleaf oil 30ml'],
  ]);
  assert.deepEqual(medicineFacts({ ...line, name: 'Curaleaf oil', qty: 1, cost: null }, []), [['Price per pack', '£120.00']]);
  assert.deepEqual(medicineFacts(undefined, []), []);
});

test('a demo medicine still says what it is without a live catalogue', () => {
  const flower: LineItem = { productId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1', name: 'Curaleaf flower 10g', qty: 1, cost: 42, retail: 85 };
  assert.deepEqual(medicineFacts(flower, []).slice(0, 2), [['Form', 'Flower'], ['Pack size', '10 g']]);
});
