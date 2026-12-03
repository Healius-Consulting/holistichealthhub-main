import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const publicSource = readFileSync(join(here, 'pharmacy-onboarding.router.ts'), 'utf8');
const portalSource = readFileSync(join(here, '../portal/pharmacy-onboarding.router.ts'), 'utf8');

test('submitting the onboarding form creates a request, never an organisation, and emails nobody', () => {
  const handler = publicSource.match(/router\.post\('\/public\/pharmacy-onboarding-requests',[\s\S]*?router\.post\('\/public\/pharmacy-onboarding-terms'/)?.[0];
  assert.ok(handler, 'submission handler is present');
  assert.match(handler, /submitPharmacyOnboardingRequest/);
  assert.doesNotMatch(handler, /queue\w*\(/);
  assert.doesNotMatch(handler, /notificationRepo/);
  for (const forbidden of [/activatePharmacyOnboardingRequest/, /createOrganisation/, /ensureEligibilityLink/, /organisation\.created/]) {
    assert.doesNotMatch(publicSource, forbidden);
  }
});

test('the Partner Terms route accepts against the request with a hashed IP', () => {
  const handler = publicSource.match(/router\.post\('\/public\/pharmacy-onboarding-terms',[\s\S]*?router\.get\('\/public\/pharmacy-onboarding-company/)?.[0];
  assert.ok(handler, 'terms handler is present');
  assert.match(handler, /partnerTermsAcceptanceSchema\.parse/);
  assert.match(handler, /acceptPartnerTerms/);
  assert.match(handler, /ipHash\(req\)/);
});

test('admin decides a request with activate, hold and unhold; the request decline route is gone', () => {
  assert.match(portalSource, /'\/portal\/admin\/pharmacy-onboarding-requests\/:id\/activate'/);
  assert.match(portalSource, /'\/portal\/admin\/pharmacy-onboarding-requests\/:id\/hold'/);
  assert.match(portalSource, /'\/portal\/admin\/pharmacy-onboarding-requests\/:id\/unhold'/);
  assert.doesNotMatch(portalSource, /pharmacy-onboarding-requests\/:id\/decline/);
  for (const route of ['activate', 'hold', 'unhold']) {
    const line = portalSource.split('\n').find(text => text.includes(`/:id/${route}',`));
    assert.ok(line?.includes("requireCsrf, requireStaff('admin')"), `${route} is admin-only and CSRF-protected`);
  }
});

test('the CBPM declaration is served publicly, read-only, from the server\'s own copy', () => {
  const handler = publicSource.match(/router\.get\('\/public\/pharmacy-onboarding\/cbpm-declaration',[\s\S]*?\n  \}\);/)?.[0];
  assert.ok(handler, 'declaration route is present');
  assert.match(handler, /res\.json\(CBPM_DECLARATION\)/);
  assert.match(publicSource, /from '\.\.\/\.\.\/domain\/pharmacy-onboarding\/cbpm-declaration\.js'/);
});

test('a branch reads only its own Curaleaf form and CBPM declaration; admin can open the declaration', () => {
  for (const route of ["'/portal/pharmacy/onboarding/documents'", "'/portal/pharmacy/onboarding/documents/:kind/file'"]) {
    const line = portalSource.split('\n').find(text => text.includes(`router.get(${route},`));
    assert.ok(line?.includes("requireStaff('pharmacy')"), `${route} is for pharmacy staff`);
  }
  const fileHandler = portalSource.match(/router\.get\('\/portal\/pharmacy\/onboarding\/documents\/:kind\/file',[\s\S]*?\n  \}\);/)?.[0];
  assert.ok(fileHandler);
  assert.match(fileHandler, /branchFor\(req\.context!\)/);
  assert.match(fileHandler, /findByOrganisationId\(organisation\.id\)/);
  assert.doesNotMatch(fileHandler, /req\.params\.id|findById\(/, 'never by a request id the browser chooses');
  const admin = portalSource.split('\n').find(text => text.includes("'/portal/admin/pharmacy-onboarding-requests/:id/cbpm-declaration'"));
  assert.ok(admin?.includes("requireStaff('admin')"));
});
