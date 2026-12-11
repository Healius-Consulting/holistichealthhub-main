import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { demoPatientCensus } from '../src/utils/patientCensus.ts';

const now = new Date('2026-11-18T12:00:00Z');
const patient = (id: string, overrides: Record<string, unknown> = {}) => ({
  id, organisationId: 'org-1', name: id, email: `${id}@example.test`, mobile: '', status: 'Referred', ...overrides,
}) as never;
const order = (patientId: string, date: string) => ({ patientId, organisationId: 'org-1', date: new Date(date), payment: { paidAt: null } }) as never;

test('demo Referred and Active counts come from the demo patients, as the Patients page groups them', () => {
  const census = demoPatientCensus([
    patient('a', { referredAt: '2026-11-03T10:00:00Z' }),
    patient('b', { referredAt: '2026-09-03T10:00:00Z' }),
    patient('c', { status: 'HHH approved' }),
    patient('d', { commercialStatus: 'Inactive' }),
    patient('e', { status: 'Referred' }),
  ], [order('e', '2026-11-10T10:00:00Z'), order('c', '2026-08-01T10:00:00Z')], now);
  // e has an order, so it is Active (as the Patients page shows it), not Referred.
  assert.deepEqual(census, { referredThisMonth: 1, referredAllTime: 2, activeThisMonth: 1, activeAllTime: 2 });
});

test('"this month" is the London month', () => {
  // 23:30 UTC on 31 March is 00:30 BST on 1 April in London: an April referral.
  const census = demoPatientCensus([patient('a', { referredAt: '2026-03-31T23:30:00Z' })], [], new Date('2026-04-02T12:00:00Z'));
  assert.equal(census.referredThisMonth, 1);
  assert.equal(demoPatientCensus([patient('a', { referredAt: '2026-03-31T23:30:00Z' })], [], new Date('2026-03-30T12:00:00Z')).referredThisMonth, 0);
});

test('the Overview pipeline tiles open Orders on the group they count', () => {
  const overview = readFileSync(new URL('../src/pages/PharmacyOverview.tsx', import.meta.url), 'utf8');
  for (const [count, filter] of [['awaitingPayment', 'awaiting-payment'], ['supplierFulfilment', 'awaiting-fulfilment'], ['readyForCollection', 'ready']]) {
    assert.match(overview, new RegExp(`filter: '${filter}', label: '[^']+', count: overview\\.summary\\.${count} \\}`), `${count} tile filters to ${filter}`);
  }
  assert.match(overview, /onClick=\{\(\) => onOpen\(stage\.filter\)\}/);
  assert.match(overview, /<PipelineStrip stages=\{pipelineStages\} onOpen=\{openOrders\} \/>/);
  assert.match(overview, /census=\{overview\.patientCensus\}/);
  // The demo Overview, census included, is worked out from the demo state itself.
  assert.match(overview, /buildSandboxOverview\(\{\s*organisation,\s*patients: state\.crm,\s*orders: state\.orders,/);
  const orders = readFileSync(new URL('../src/pages/Orders.tsx', import.meta.url), 'utf8');
  for (const filter of ['awaiting-payment', 'awaiting-fulfilment', 'ready']) assert.match(orders, new RegExp(`key: '${filter}'`), `Orders has a ${filter} filter`);
});

test('page sections rise in reading order, however many there are', () => {
  const css = readFileSync(new URL('../src/index.css', import.meta.url), 'utf8');
  const delays = [2, 3, 4, 5, 6].map(n => {
    const match = css.match(new RegExp(`\\.page-body > :nth-child\\(${n}\\)\\{ animation-delay: (\\d+)ms; \\}`));
    assert.ok(match, `section ${n} has a reveal delay`);
    return Number(match[1]);
  });
  delays.forEach((delay, index) => index && assert.ok(delay > delays[index - 1]!, `section ${index + 2} rises after section ${index + 1}`));
  const rest = css.match(/\.page-body > :nth-child\(n\+7\)\{ animation-delay: (\d+)ms; \}/);
  assert.ok(rest && Number(rest[1]) > delays[delays.length - 1]!, 'sections after the sixth rise last');
});
