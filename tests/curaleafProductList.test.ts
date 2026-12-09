import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { listedMedicineAsCatalogueItem, loadCuraleafProductList, skusForCatalogueItem } from '../src/utils/curaleafProductList.ts';

test('a listed medicine is a catalogue row with no prices and no pack id to order with', async () => {
  const list = await loadCuraleafProductList();
  assert.equal(list.medicines.length, 734);
  const row = listedMedicineAsCatalogueItem(list.medicines.find(medicine => medicine.name === 'Cura-GZZ Flower THC 23% CBD <1%')!);
  assert.equal(row.retail, 0);
  assert.equal(row.cost, null);
  assert.equal(row.type, 'flos');
  assert.equal(row.packSize, 10);
  assert.ok(row.id.startsWith('listed:'));
});

test('a live product finds every SKU on the list by name and pack; its own SKU wins', async () => {
  const list = await loadCuraleafProductList();
  const live = { name: 'Cura-GZZ Flower THC 23% CBD <1%', packSize: 10 };
  assert.deepEqual(skusForCatalogueItem(live, list).sort(), ['M011124', 'SPSTM00580']);
  assert.deepEqual(skusForCatalogueItem({ ...live, packSize: 15 }, list), []);
  assert.deepEqual(skusForCatalogueItem({ ...live, sku: 'FROM-API' }, list), ['FROM-API']);
  assert.deepEqual(skusForCatalogueItem(live, null), []);
});

test('Catalogue shows the list only when the pharmacy is not connected, with prices left to the live connection', () => {
  const page = readFileSync(new URL('../src/pages/FormularyPricing.tsx', import.meta.url), 'utf8');
  assert.match(page, /const showListed = state\.catalogueSource !== 'curaleaf' && state\.catalogueNotConnected;/);
  assert.match(page, /Prices appear when your pharmacy connects to Curaleaf live\./);
  // RRP, Your Price and Wholesale each say Pending, with the reason on the yellow i.
  assert.equal(page.match(/<PendingLivePrice \/>/g)?.length, 3);
  assert.match(page, /'Pending until the live price arrives from Curaleaf'/);
  // SKUs are kept for the CD register, not shown to pharmacies.
  assert.doesNotMatch(page, /columnheader">SKU</);
  const context = readFileSync(new URL('../src/context/AppContext.tsx', import.meta.url), 'utf8');
  assert.match(context, /notConnected: error instanceof ApiRequestError && error\.code === 'INTEGRATION_NOT_CONNECTED'/);
  // Not being connected is not shown as a fault.
  assert.match(context, /catalogueError: action\.notConnected \? null : action\.message/);
});
