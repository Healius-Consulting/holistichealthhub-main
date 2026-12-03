import assert from 'node:assert/strict';
import test from 'node:test';
import {
  allowedHosts,
  parseCookieHeader,
  safeReturnTo,
  shouldTouchSession,
} from '../platform/vercel/page-gate-utils.ts';

const now = Date.parse('2026-08-14T10:00:00.000Z');
test('return targets accept only same-origin relative paths', () => {
  assert.equal(safeReturnTo('/orders?status=paid#queue'), '/orders?status=paid#queue');
  assert.equal(safeReturnTo('//evil.example/path'), '/');
  assert.equal(safeReturnTo('/%255c%255cevil.example/path'), '/');
  assert.equal(safeReturnTo('https://evil.example/path'), '/');
  assert.equal(safeReturnTo('/orders%250d%250aLocation:evil'), '/');
});

test('host allow-list is exact and includes only the current Vercel deployment hosts', () => {
  const hosts = allowedHosts({
    HHH_ALLOWED_HOSTS: 'pharmacy.example.test, pharmacy-staging.example.test',
    VERCEL_URL: 'deployment-123.vercel.app',
  });
  assert.equal(hosts.has('pharmacy.example.test'), true);
  assert.equal(hosts.has('deployment-123.vercel.app'), true);
  assert.equal(hosts.has('attacker.vercel.app'), false);
});

test('cookie parsing keeps host-only session values opaque', () => {
  assert.deepEqual(parseCookieHeader('__Host-hhh_session=abc%2E123; theme=dark'), {
    '__Host-hhh_session': 'abc.123',
    theme: 'dark',
  });
});

test('only successful activity after one minute should touch the idle deadline', () => {
  assert.equal(shouldTouchSession('2026-08-14T09:59:01.000Z', now), false);
  assert.equal(shouldTouchSession('2026-08-14T09:59:00.000Z', now), true);
  assert.equal(shouldTouchSession('invalid', now), false);
});
