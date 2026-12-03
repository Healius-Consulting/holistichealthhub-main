import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, 'contact-log.router.ts'), 'utf8');
const intakeV2 = readFileSync(join(here, 'intake-v2.router.ts'), 'utf8');
const app = readFileSync(join(here, '../../bootstrap/app.ts'), 'utf8');

function handler(text: string, method: string, path: string) {
  const start = text.indexOf(`router.${method}('${path}',`);
  assert.ok(start >= 0, `${method.toUpperCase()} ${path} exists`);
  const next = text.indexOf('router.', start + 10);
  return text.slice(start, next < 0 ? undefined : next);
}

test('the SCR and contact logs are HHH admin only, and nothing reaches the pharmacy portal', () => {
  assert.doesNotMatch(source, /requireStaff\('pharmacy'\)|assertTenantScope/);
  for (const path of ['/portal/admin/intake/:caseId/contact-log', '/portal/admin/organisations/:id/scr-access.csv', '/portal/admin/organisations/:id/patient-contacts.csv']) {
    assert.match(handler(source, 'get', path), /requireStaff\('admin'\)/);
  }
  for (const path of ['/portal/admin/intake/:caseId/contacts', '/portal/admin/intake/:caseId/scr-checks']) {
    assert.match(handler(source, 'post', path), /requireCsrf, requireStaff\('admin'\)/);
  }
  assert.match(app, /app\.use\('\/v1', createContactLogRouter\(\)\)/);
});

test('every write and every export is audited, and exports are not cached', () => {
  assert.match(handler(source, 'post', '/portal/admin/intake/:caseId/contacts'), /patient_contact\.logged/);
  assert.match(handler(source, 'post', '/portal/admin/intake/:caseId/scr-checks'), /scr_access\.logged/);
  assert.match(source, /scr_access\.exported/);
  assert.match(source, /patient_contact\.exported/);
  assert.match(source, /'Cache-Control', 'private, no-store'/);
  assert.match(source, /'Content-Type', 'text\/csv; charset=utf-8'/);
});

test('a follow-up status that means HHH tried to reach the patient needs the contact behind it', () => {
  const route = handler(intakeV2, 'patch', '/portal/admin/intake/:caseId/follow-up');
  assert.match(intakeV2, /contact: contactInputSchema\.optional\(\)/);
  assert.match(route, /FOLLOW_UP_NEEDS_CONTACT\.has\(nextStatus\) && !input\.contact/);
  assert.match(route, /'CONTACT_REQUIRED'/);
  // Checked before the status is written, logged after.
  assert.ok(route.indexOf('CONTACT_REQUIRED') < route.indexOf('updateSubmissionFollowUp'));
  assert.ok(route.indexOf('updateSubmissionFollowUp') < route.indexOf('recordPatientContact'));
});
