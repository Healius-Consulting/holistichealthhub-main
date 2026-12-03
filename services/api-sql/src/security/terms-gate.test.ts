import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { PartnerTermsState } from '../application/pharmacy-onboarding/partner-terms.service.js';
import { HttpError } from '../domain/common/errors.js';
import type { PartnerTermsDocumentRecord } from '../domain/pharmacy-onboarding/partner-terms.js';
import { assertTermsCleared, rememberTermsSigned, setTermsGateDepsForTests, termsOwed } from './terms-gate.js';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOC = '11111111-1111-4111-8111-111111111111';
const PRIVACY = '22222222-2222-4222-8222-222222222222';
const file = (id: string, kind: PartnerTermsDocumentRecord['kind']): PartnerTermsDocumentRecord => ({
  id, version: 'v1.0', kind, storagePath: `${id}.pdf`, filename: `${id}.pdf`, sizeBytes: 9, uploadedAt: '2026-11-19T09:00:00Z',
  uploadedByUid: 'admin', publishedAt: '2026-11-19T09:05:00Z', publishedByUid: 'admin', withdrawnAt: null, withdrawnByUid: null,
});
const ON: PartnerTermsState = {
  settings: { enabled: true, currentDocumentId: DOC, currentPrivacyDocumentId: PRIVACY },
  document: file(DOC, 'PARTNER_TERMS'),
  privacy: file(PRIVACY, 'PRIVACY_NOTICE'),
  on: true,
};
const OFF: PartnerTermsState = { ...ON, settings: { ...ON.settings, enabled: false }, on: false };

function install(state: PartnerTermsState | Error, signed: Array<{ documentId: string | null; privacyDocumentId: string | null }> = []) {
  const calls = { state: 0, acceptances: 0 };
  setTermsGateDepsForTests({
    state: async () => { calls.state += 1; if (state instanceof Error) throw state; return state; },
    acceptances: async () => { calls.acceptances += 1; return signed as never; },
  });
  return calls;
}

afterEach(() => setTermsGateDepsForTests(null));

describe('the Partner Terms gate on the server', () => {
  it('blocks an unsigned live branch with 403 TERMS_ACCEPTANCE_REQUIRED', async () => {
    install(ON);
    await assert.rejects(assertTermsCleared(ORG, 'LIVE'), (error: unknown) => error instanceof HttpError && error.statusCode === 403 && error.code === 'TERMS_ACCEPTANCE_REQUIRED');
  });

  it('lets everyone through while the Terms are off', async () => {
    const calls = install(OFF);
    await assertTermsCleared(ORG, 'LIVE');
    assert.equal(calls.acceptances, 0);
  });

  it('lets a branch through once it has signed the current pair, and remembers it', async () => {
    const calls = install(ON, [{ documentId: DOC, privacyDocumentId: PRIVACY }]);
    await assertTermsCleared(ORG, 'LIVE');
    await assertTermsCleared(ORG, 'LIVE');
    assert.equal(calls.acceptances, 1, 'the second request uses the remembered signature');
    assert.equal(calls.state, 1, 'the switch and versions are cached');
  });

  it('a Terms-only signature, or an older Privacy Notice, still blocks', async () => {
    install(ON, [{ documentId: DOC, privacyDocumentId: null }, { documentId: DOC, privacyDocumentId: 'older' }]);
    assert.equal(await termsOwed(ORG, 'LIVE'), true);
  });

  it('the signing instance lets the branch through at once', async () => {
    install(ON);
    rememberTermsSigned(ORG, DOC.replaceAll('-', ''), PRIVACY);
    await assertTermsCleared(ORG, 'LIVE');
  });

  it('does not remember a branch let through only for its status', async () => {
    const calls = install(ON);
    assert.equal(await termsOwed(ORG, 'PAUSED'), false);
    assert.equal(await termsOwed(ORG, 'LIVE'), true);
    assert.equal(calls.acceptances, 2);
  });

  it('fails closed with 503 when the check cannot be made', async () => {
    install(new Error('database down'));
    await assert.rejects(assertTermsCleared(ORG, 'LIVE'), (error: unknown) => error instanceof HttpError && error.statusCode === 503 && error.code === 'TERMS_CHECK_UNAVAILABLE');
  });

  it('only the session, sign-out, onboarding view, signing and gate routes opt out of the block', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'transport');
    const found: string[] = [];
    for (const folder of ['portal', 'public']) {
      for (const name of readdirSync(join(root, folder)).filter(entry => entry.endsWith('.ts') && !entry.endsWith('.test.ts'))) {
        const source = readFileSync(join(root, folder, name), 'utf8');
        for (const match of source.matchAll(/router\.(get|post|put|patch|delete)\(\s*'([^']+)',[^\n]*duringTermsGate: true/g)) {
          found.push(`${match[1]} ${match[2]}`);
        }
      }
    }
    assert.deepEqual(found.sort(), [
      'delete /auth/session',
      'get /auth/session',
      'get /portal/pharmacy/onboarding',
      'get /portal/pharmacy/partner-terms/file',
      'get /portal/session',
      'post /auth/activity',
      'post /portal/pharmacy/onboarding/terms',
      'post /portal/pharmacy/partner-terms/gate/hold',
      'post /portal/pharmacy/partner-terms/gate/release',
    ]);
  });

  it('requireStaff runs the check for pharmacy staff unless the route opts out', () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'require-staff.ts'), 'utf8');
    assert.match(source, /if \(!options\.duringTermsGate\) \{\s*await assertTermsCleared\(tenantScope\.organisationId/);
  });
});
