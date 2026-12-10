import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, 'pharmsmart-changes.router.ts'), 'utf8');
const app = readFileSync(join(here, '../../bootstrap/app.ts'), 'utf8');

function block(marker: string) {
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `${marker} exists`);
  const next = source.indexOf('router.', start + marker.length);
  return source.slice(start, next < 0 ? undefined : next);
}

test('pharmacy routes are staff of the branch only, with CSRF on every decision', () => {
  assert.match(block("router.get('/portal/organisation/pharmsmart-changes',"), /requireStaff\('pharmacy'\)[\s\S]*assertTenantScope/);
  assert.match(block("router.post('/portal/organisation/pharmsmart-changes/accept-all',"), /requireCsrf, requireStaff\('pharmacy'\)[\s\S]*assertTenantScope/);
  const decide = source.slice(source.indexOf("'/portal/organisation/pharmsmart-changes/:changeId/accept'"));
  assert.match(decide.slice(0, 600), /router\.post\(path, requireCsrf, requireStaff\('pharmacy'\)/);
  // The branch comes from the session, never from the URL or body.
  assert.doesNotMatch(source.slice(0, source.indexOf('HHH admin ──')), /req\.params\.id|req\.body/);
});

test('admin routes are HHH admin only, with CSRF on every decision and undo', () => {
  assert.match(block("router.get('/portal/admin/organisations/:id/pharmsmart-changes',"), /requireStaff\('admin'\)/);
  assert.match(block("router.post('/portal/admin/organisations/:id/pharmsmart-changes/accept-all',"), /requireCsrf, requireStaff\('admin'\)/);
  assert.match(block("router.post('/portal/admin/organisations/:id/pharmsmart-changes/:changeId/reverse',"), /requireCsrf, requireStaff\('admin'\)/);
  const decide = source.slice(source.indexOf("'/portal/admin/organisations/:id/pharmsmart-changes/:changeId/accept'"));
  assert.match(decide.slice(0, 600), /router\.post\(path, requireCsrf, requireStaff\('admin'\)/);
  assert.match(source, /const adminOrganisation = \(req: Request\) => \{\s*const scope = assertPlatformScope/);
});

test('nothing is cached and the router is mounted', () => {
  assert.match(source, /'Cache-Control', 'private, no-store'/);
  assert.match(app, /app\.use\('\/v1', createPharmsmartChangesRouter\(\)\)/);
});
