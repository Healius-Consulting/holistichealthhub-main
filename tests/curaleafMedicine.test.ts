import assert from 'node:assert/strict';
import test from 'node:test';
import {
  curaleafMedicineKey,
  describeMedicine,
  formatPackSize,
  groupCuraleafProducts,
  medicineDetailLine,
} from '../packages/domain/curaleaf-medicine.js';
import { CURALEAF_PRODUCT_LIST } from '../packages/domain/curaleaf-product-list.js';

const read = (name: string) => {
  const { name: title, strength } = describeMedicine(name);
  return { title, strength };
};

test('strength reads the same whichever way round Curaleaf writes it', () => {
  assert.deepEqual(read('4C Labs ALJ T27 Alien Jelly, 27% THC <1% CBD'), { title: '4C Labs ALJ T27 Alien Jelly', strength: 'THC 27% · CBD <1%' });
  assert.deepEqual(read('Four-GMO Flower THC 30% CBD <1%'), { title: 'Four-GMO Flower', strength: 'THC 30% · CBD <1%' });
  assert.deepEqual(read('Upstate HKB Flower THC 23%, CBD <1%'), { title: 'Upstate HKB Flower', strength: 'THC 23% · CBD <1%' });
  assert.deepEqual(read('Peace Naturals Atomic Sour Grapefruit 30%THC<1%CBD Flos'), { title: 'Peace Naturals Atomic Sour Grapefruit Flos', strength: 'THC 30% · CBD <1%' });
  assert.deepEqual(read('Aurora 31/1 COS Flower (THC 31%, CBD <1%)'), { title: 'Aurora 31/1 COS Flower', strength: 'THC 31% · CBD <1%' });
  assert.deepEqual(read('Bedrolite, <1% THC 9% CBD'), { title: 'Bedrolite', strength: 'THC <1% · CBD 9%' });
});

test('a name that switches style part-way still gives every cannabinoid', () => {
  assert.deepEqual(read('Therismos Craft ATG Atlantic Glue THC 29% <1%CBD Flos'), { title: 'Therismos Craft ATG Atlantic Glue Flos', strength: 'THC 29% · CBD <1%' });
});

test('a code before the strength does not set how it is read', () => {
  assert.deepEqual(read('Tilray Oral Solution THC25:CBD50, 25mg/ml THC : 50mg/ml CBD'), { title: 'Tilray Oral Solution THC25:CBD50', strength: 'THC 25mg/ml · CBD 50mg/ml' });
});

test('oils, vapes and edibles keep their units, THC first, in one style', () => {
  assert.equal(read('Curaleaf Oil 20mg/ml THC 10mg/ml CBD').strength, 'THC 20mg/ml · CBD 10mg/ml');
  assert.equal(read('Satoline Full Spectrum Oil 25mg/ml CBD 12.5mg/ml THC').strength, 'THC 12.5mg/ml · CBD 25mg/ml');
  assert.equal(read('Bloom T800 AP 800MG/ML THC <50MG/ML CBD Vape Cart (1ml)').strength, 'THC 800mg/ml · CBD <50mg/ml');
  assert.equal(read('Curaleaf Oil 50mg/ml THC ≤1mg/ml CBD').strength, 'THC 50mg/ml · CBD <1mg/ml');
  assert.equal(read('Curaleaf Liquid Vape THC 200mg CBD 200mg JHR per 0.5g QUE Cartridge').strength, 'THC 200mg · CBD 200mg per 0.5g');
  assert.equal(read('Curaleaf Oil 20mg/ml THC 20mg/ml CBD 20mg/ml CBG Terpenes').strength, 'THC 20mg/ml · CBD 20mg/ml · CBG 20mg/ml');
  assert.equal(read('Satoline White Widow 15-18% THC, <1% CBD Flos').strength, 'THC 15-18% · CBD <1%');
});

test('nothing is guessed: a strength written only as a code, or a device, has none', () => {
  for (const name of ['SOMAI T10:C10 FS oil', 'Althea CBD10:THC5 Oil', 'Therismos THC 22 CBD 01: GRG Medicinal Cannabis Flower', 'Mighty Medic Vaping Device']) {
    assert.deepEqual(read(name), { title: name, strength: null }, name);
  }
});

test('pack amounts in the name move to the pack size; a vape keeps its fill there', () => {
  assert.equal(describeMedicine('Puro SRC T20 Sour Cherry, 20% THC <1% CBD (10g)', { packSize: 10, unit: 'g', form: 'FLOS' }).pack, '10 g');
  assert.equal(describeMedicine('Puro SRC T20 Sour Cherry, 20% THC <1% CBD (10g)').name, 'Puro SRC T20 Sour Cherry');
  const vape = describeMedicine('Aurora Resin EHD T765, 765mg/g THC <10mg/g CBD Vape Cart 1.2g', { packSize: 1, unit: 'count', form: 'VAPE_CARTRIDGE' });
  assert.deepEqual([vape.name, vape.strength, vape.pack], ['Aurora Resin EHD T765 Vape Cart', 'THC 765mg/g · CBD <10mg/g', '1 cartridge · 1.2 g']);
  assert.equal(medicineDetailLine(vape), 'THC 765mg/g · CBD <10mg/g · 1 cartridge · 1.2 g');
});

test('pack sizes are worded by unit and form', () => {
  assert.equal(formatPackSize(10, 'g', 'FLOS'), '10 g');
  assert.equal(formatPackSize(30, 'ml', 'OIL'), '30 ml');
  assert.equal(formatPackSize(1, 'count', 'VAPE_CARTRIDGE'), '1 cartridge');
  assert.equal(formatPackSize(1, 'count', 'DEVICE'), '1 device');
  assert.equal(formatPackSize(28, 'count', 'CAPSULE'), '28 capsules');
  assert.equal(formatPackSize(14, 'count', 'PASTILLE'), '14 pastilles');
  assert.equal(formatPackSize(6, 'count', 'PESSARY_SUPPOSITORY'), '6 suppositories');
  assert.equal(formatPackSize(3, 'count', undefined), '3 units');
  assert.equal(formatPackSize(undefined, 'g'), null);
});

test("Curaleaf's list: discontinued left out, every SKU kept, one entry per medicine", () => {
  const { products, receivedAt } = CURALEAF_PRODUCT_LIST;
  assert.equal(receivedAt, '2026-12-09');
  assert.equal(products.length, 877);
  assert.equal(new Set(products.map(product => product.sku)).size, 877);
  assert.ok(products.every(product => product.status !== 'DISCONTINUED'));
  assert.ok(products.every(product => product.packSize > 0 && ['g', 'ml', 'count'].includes(product.unit) && product.form));
  const medicines = groupCuraleafProducts(products);
  assert.equal(medicines.length, 734);
  const gzz = medicines.find(medicine => medicine.name === 'Cura-GZZ Flower THC 23% CBD <1%');
  assert.deepEqual(gzz?.skus.sort(), ['M011124', 'SPSTM00580']);
});

test('every listed name reads without losing anything but its strength and pack amount', () => {
  let withStrength = 0;
  for (const product of CURALEAF_PRODUCT_LIST.products) {
    const described = describeMedicine(product.name, product);
    assert.ok(described.name.length >= 3, product.name);
    assert.equal(described.curaleafName, product.name);
    assert.ok(described.pack, product.name);
    // What is left of the name is all Curaleaf's own words, in order.
    const words = described.name.split(/\s+/);
    let from = 0;
    for (const word of words) {
      const at = product.name.indexOf(word, from);
      assert.ok(at >= 0, `${product.name} → ${described.name}`);
      from = at + word.length;
    }
    if (described.strength) withStrength += 1;
  }
  assert.ok(withStrength >= 850, `strength read for ${withStrength} of 877`);
});

test('a live product and a listed one share a key on name and pack, whatever the spacing', () => {
  assert.equal(curaleafMedicineKey('Curaleaf Oil  50mg/ml THC ≤1mg/ml CBD', 30), curaleafMedicineKey('curaleaf oil 50mg/ml thc <1mg/ml cbd', 30.0));
  assert.notEqual(curaleafMedicineKey('Curaleaf Oil 50mg/ml THC ≤1mg/ml CBD', 30), curaleafMedicineKey('Curaleaf Oil 50mg/ml THC ≤1mg/ml CBD', 10));
});
