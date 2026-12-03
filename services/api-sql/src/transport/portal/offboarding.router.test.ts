import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { OrganisationRecord } from '../../repositories/ports/organisation.port.js';
import { exitView } from './offboarding.router.js';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, 'offboarding.router.ts'), 'utf8');
const app = readFileSync(join(here, '../../bootstrap/app.ts'), 'utf8');
const functions = readFileSync(join(here, '../../functions.ts'), 'utf8');

function handler(method: string, path: string) {
  const start = source.indexOf(`router.${method}('${path}',`);
  assert.ok(start >= 0, `${method.toUpperCase()} ${path} exists`);
  const next = source.indexOf('router.', start + 10);
  return source.slice(start, next < 0 ? undefined : next);
}

test('offboarding is HHH admin only, with CSRF on every change', () => {
  assert.doesNotMatch(source, /requireStaff\('pharmacy'\)|assertTenantScope/);
  for (const path of ['/portal/admin/organisations/:id/exit', '/portal/admin/organisations/:id/exit-export']) {
    assert.match(handler('get', path), /requireStaff\('admin'\)/);
  }
  for (const path of ['/portal/admin/organisations/:id/offboard', '/portal/admin/organisations/:id/reinstate', '/portal/admin/organisations/:id/exit-export']) {
    assert.match(handler('post', path), /requireCsrf, requireStaff\('admin'\)/);
  }
  assert.match(app, /app\.use\('\/v1', createOffboardingRouter\(\)\)/);
});

test('offboarding needs the pharmacy name typed back, and nothing is cached', () => {
  assert.match(handler('post', '/portal/admin/organisations/:id/offboard'), /CONFIRMATION_MISMATCH/);
  for (const [method, path] of [
    ['post', '/portal/admin/organisations/:id/offboard'],
    ['post', '/portal/admin/organisations/:id/reinstate'],
    ['post', '/portal/admin/organisations/:id/exit-export'],
    ['get', '/portal/admin/organisations/:id/exit-export'],
  ] as const) {
    assert.match(handler(method, path), /'Cache-Control', 'private, no-store'/, `${method} ${path}`);
  }
});

test('the nightly exit job runs in London', () => {
  const start = functions.indexOf('export const applyExitRetentionLondon');
  assert.ok(start >= 0);
  const block = functions.slice(start, start + 800);
  assert.match(block, /region: 'europe-west2'/);
  assert.match(block, /timeZone: 'Europe\/London'/);
});

test('the exit view never carries the export path, only whether there is one', () => {
  const view = exitView({
    id: 'org-1',
    name: 'Primary Branch',
    status: 'OFFBOARDED',
    archivedAt: null,
    gphcNumber: '1123456',
    classification: 'STANDARD',
    offboardedAt: '2026-12-03T10:00:00.000Z',
    offboardReason: 'Closing',
    exitExportPath: 'exit-exports/org-1/a.zip',
    exitExportCreatedAt: '2026-12-04T10:00:00.000Z',
  } as OrganisationRecord, new Date('2026-12-05T00:00:00Z'));
  assert.deepEqual(view, {
    status: 'offboarded',
    stage: 'awaiting_deletion',
    recordsDueAt: '2027-02-01T10:00:00.000Z',
    offboardedAt: '2026-12-03T10:00:00.000Z',
    offboardReason: 'Closing',
    exitExport: { createdAt: '2026-12-04T10:00:00.000Z' },
  });
  assert.doesNotMatch(JSON.stringify(view), /exit-exports\//);
});
