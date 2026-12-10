import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { pharmsmartUnmatchedPreview, pharmsmartWhy } from '../src/components/admin/pharmsmartUnmatchedRows.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('admin Pharmacies shows PharmSmart sign-ins HHH could not match, above the list', () => {
  const portal = read('src/pages/AdminPortal.tsx');
  const filters = portal.indexOf('aria-label="Filter pharmacies"');
  const panel = portal.indexOf('<PharmsmartUnmatched', filters);
  assert.ok(filters > 0 && panel > filters && panel < portal.indexOf('order-crm-workspace', filters));
});

test('linking asks first, in the house confirm pattern, and calls the admin link endpoint', () => {
  const panel = read('src/components/admin/PharmsmartUnmatched.tsx');
  assert.match(panel, /title: 'Are you sure\?'/);
  assert.match(panel, /confirmLabel: 'Continue',\s*closeLabel: 'Close'/);
  assert.match(panel, /linkPharmsmartEntry\(\{ pharmacyKey: entry\.pharmacyKey, organisationId: branch\.id \}\)/);
  assert.match(panel, /if \(!entries\.length\) return null;/, 'hidden when nothing is waiting');
  assert.match(read('src/shared/api.ts'), /'\/v1\/portal\/admin\/pharmsmart\/link'/);
});

test('suggestion wording and the preview sample', () => {
  assert.deepEqual(['ods', 'name_and_postcode', 'name'].map(why => pharmsmartWhy(why as 'ods')), ['same ODS code', 'same name and postcode', 'same pharmacy name']);
  assert.equal(pharmsmartUnmatchedPreview([])[0]?.gphcNumber, '1038501old');
});
