import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the Catalogue has one price column, Your Price, with Curaleaf\'s suggested price under it', () => {
  const page = read('src/pages/FormularyPricing.tsx');
  assert.doesNotMatch(page, /columnheader">RRP</);
  assert.match(page, /columnheader">Your Price</);
  assert.match(page, /<PriceVsRrp price=\{yourPence \/ 100\} rrp=\{product\.retail\} \/>/);
  assert.match(page, /className="pricing-your-price__note">Suggested price</);
  assert.doesNotMatch(page, /Uses RRP/);
});

test('pharmacies read "Suggested", not "RRP"', () => {
  for (const path of ['src/components/PriceVsRrp.tsx', 'src/pages/FormularyPricing.tsx', 'src/pages/create-order/OrderSummaryRail.tsx', 'src/training/workspaceTour.ts']) {
    const visible = read(path).split('\n').filter(line => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(line)).join('\n');
    assert.doesNotMatch(visible, /['`>"]\s*RRP\b|RRP\\u00a0|’s RRP|RRP \{money/, path);
  }
  assert.match(read('src/components/PriceVsRrp.tsx'), /`Suggested\\u00a0\$\{suggested\}\\u00a0·`/);
});
