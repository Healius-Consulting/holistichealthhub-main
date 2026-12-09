import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { anonymisedStaffEmail } from './exit.sql.js';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, 'exit.sql.ts'), 'utf8');
const block = (name: string) => {
  const start = source.indexOf(`const ${name} = \``);
  assert.ok(start >= 0, name);
  return source.slice(start, source.indexOf('`;', start));
};

test('HHH keeps its finance records through the six-year purge', () => {
  const purge = block('PURGE_BRANCH_GQL');
  // Deleting any of these, or the staff and connections orders and operations need, cascades to the money.
  for (const table of ['organisation', 'staffUser', 'patient', 'order', 'orderLine', 'payment', 'refund', 'paymentAllocation', 'referralFeeEvent', 'dispenseEvent', 'integrationConnection']) {
    assert.doesNotMatch(purge, new RegExp(`\\b${table}_delete(Many)?\\(`), table);
  }
  assert.match(purge, /exitPurgedAt_expr: "request\.time"/);
  assert.match(purge, /auditByBranch: auditLog_deleteMany/);
  assert.match(purge, /termsByBranch: partnerTermsAcceptance_deleteMany/);
  assert.match(purge, /requests: pharmacyOnboardingRequest_deleteMany/);
  assert.match(purge, /secretResourceName: null/);
});

test('the 60-day scrub blanks patient rows in place and never deletes them', () => {
  const scrub = block('SCRUB_BRANCH_GQL');
  for (const table of ['patient', 'order', 'payment', 'refund', 'referralFeeEvent', 'organisation']) {
    assert.doesNotMatch(scrub, new RegExp(`\\b${table}_delete(Many)?\\(`), table);
  }
});

test('the 60-day scrub deletes the branch price list; prices charged stay on the order lines', () => {
  const scrub = block('SCRUB_BRANCH_GQL');
  assert.match(scrub, /prices: pharmacyPrice_deleteMany\(where: \{ organisationId: \{ eq: \$org \} \}\)/);
  assert.doesNotMatch(scrub, /\borderLine_(delete|update)(Many)?\(/);
});

test('an anonymised staff email is unique per person and cannot be delivered', () => {
  assert.equal(anonymisedStaffEmail('AbC_123-x'), 'removed-abc123-x@exit.invalid');
  assert.notEqual(anonymisedStaffEmail('uid-1'), anonymisedStaffEmail('uid-2'));
});
