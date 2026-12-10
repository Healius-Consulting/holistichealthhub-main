import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('Settings in demo mode never builds the eligibility link from a blank token', () => {
  const settings = readFileSync(new URL('../src/pages/PharmacySettings.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(settings, /sandboxPortal\s*\?\s*Promise\.resolve\(\{ url: eligibilityUrl/);
  assert.match(settings, /if \(sandboxPortal && organisation\.referralToken\) return \{ url: eligibilityUrl\(organisation\.referralToken\) \};/);
  assert.match(settings, /return getReferralLink\(\);/);
});
