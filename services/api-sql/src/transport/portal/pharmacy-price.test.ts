import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { pricesToSave } from '../../repositories/sql/pharmacy-price.sql.js';

const here = dirname(fileURLToPath(import.meta.url));
const src = join(here, '../..');
const router = readFileSync(join(here, 'order.router.ts'), 'utf8');
const repo = readFileSync(join(src, 'repositories/sql/pharmacy-price.sql.ts'), 'utf8');
const lines = readFileSync(join(src, 'repositories/sql/order-line.sql.ts'), 'utf8');

function handler(method: string, path: string) {
  const start = router.indexOf(`router.${method}('${path}',`);
  assert.ok(start >= 0, `${method.toUpperCase()} ${path} exists`);
  const next = router.indexOf('\n  router.', start + 10);
  return router.slice(start, next < 0 ? undefined : next);
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

test('an order keeps the price it was sent for payment at: its lines are written once and never repriced', () => {
  assert.match(lines, /if \(existing\.length > 0 \|\| lines\.length === 0\) return;/);
  for (const file of sources(src)) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/orderLine_update(Many)?\([\s\S]*?\n\s*\)/g)) {
      assert.doesNotMatch(match[0], /fixedPatientPricePence/, `${file} reprices an order line`);
    }
  }
});

test('sending an order for payment saves each pack price for the branch, but not for replacements', () => {
  const create = handler('post', '/portal/orders');
  const save = create.indexOf('pharmacyPriceRepo.upsertMany(scope.organisationId');
  assert.ok(save > create.indexOf('orderLineRepo.replaceOrderLines('), 'saved after the order lines are written');
  assert.match(create, /if \(!replacement && !redoContext\?\.isPaidRedo\) \{\n\s+await pharmacyPriceRepo\.upsertMany/);
  assert.match(create, /patientPricePence: item\.unitPricePence/);
  // A failed price save never fails the order: the order lines are the record.
  assert.match(create, /\)\.catch\(error => console\.error\('\[Order create\] Pharmacy price save failed:'/);
});

test('a branch reads only its own prices, and nothing else reads them', () => {
  const list = handler('get', '/portal/pricing');
  assert.match(list, /requireStaff\('pharmacy'\)/);
  assert.match(list, /assertTenantScope\(req\.context!\)/);
  assert.match(list, /pharmacyPriceRepo\.listForBranch\(scope\.organisationId\)/);
  assert.match(repo, /pharmacyPrices\(where: \{ organisationId: \{ eq: \$organisationId \} \}/);
  const readers = sources(src).filter(file => /pharmacyPrices\(|listForBranch\(/.test(readFileSync(file, 'utf8')));
  assert.deepEqual(readers.map(file => file.slice(src.length + 1)).sort(), ['repositories/ports/pharmacy-price.port.ts', 'repositories/sql/pharmacy-price.sql.ts', 'transport/portal/order.router.ts']);
});

test('the saved price row holds a pack and a price: no patient, order or staff', () => {
  const schema = readFileSync(join(src, '../../../dataconnect/schema/schema.gql'), 'utf8');
  const start = schema.indexOf('type PharmacyPrice @table');
  const table = schema.slice(start, schema.indexOf('}', start));
  assert.match(table, /@table\(key: \["organisation", "packId"\]\)/);
  assert.doesNotMatch(table, /patient: |order: |orderId|staff|Uid/);
});

test('one price per pack, the last line wins, and lines with no price are skipped', () => {
  assert.deepEqual(pricesToSave([
    { packId: 'p1', formulaId: 'f1', patientPricePence: 9000 },
    { packId: 'p2', patientPricePence: 0 },
    { packId: ' ', patientPricePence: 500 },
    { packId: 'p1', formulaId: 'f1', patientPricePence: 9500 },
    { packId: 'p3', patientPricePence: 1234.4 },
  ]), [
    { packId: 'p1', formulaId: 'f1', patientPricePence: 9500 },
    { packId: 'p3', formulaId: null, patientPricePence: 1234 },
  ]);
});
