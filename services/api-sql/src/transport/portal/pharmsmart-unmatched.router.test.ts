import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, 'pharmsmart-unmatched.router.ts'), 'utf8');
const app = readFileSync(join(here, '../../bootstrap/app.ts'), 'utf8');

test('unmatched PharmSmart entries are HHH admin only; linking needs CSRF; nothing is cached', () => {
  assert.match(source, /router\.get\('\/portal\/admin\/pharmsmart\/unmatched', requireStaff\('admin'\)[\s\S]{0,200}assertPlatformScope/);
  assert.match(source, /router\.post\('\/portal\/admin\/pharmsmart\/link', requireCsrf, requireStaff\('admin'\)[\s\S]{0,200}assertPlatformScope/);
  assert.match(source, /'Cache-Control', 'private, no-store'/);
  assert.match(app, /app\.use\('\/v1', createPharmsmartUnmatchedRouter\(\)\)/);
});
