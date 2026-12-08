import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { retiredPharmsmartEmail, selectPharmsmartResetTargets, type ResetStaffRow } from './pharmsmart-sso-reset.js';

const branch = '70913a30-71c3-4a41-952e-d532927af58c';

function staff(uid: string, overrides: Partial<ResetStaffRow> = {}): ResetStaffRow {
  return { uid, organisationId: branch, email: `${uid}@pharmacy.test`, role: 'PHARMACY_STAFF', status: 'ACTIVE', pharmsmartUserKey: null, ...overrides };
}

describe('PharmSmart SSO reset selection', () => {
  it('takes only accounts PharmSmart SSO made or adopted, and leaves invited email accounts alone', () => {
    const { targets, skipped } = selectPharmsmartResetTargets([
      { uid: 'sso-1', email: 'amina@pharmacy.test', customClaims: { pharmsmartSso: true, role: 'PHARMACY_STAFF', organisationId: branch } },
      { uid: 'invited-1', email: 'owner@pharmacy.test', customClaims: { role: 'PHARMACY_STAFF', organisationId: branch } },
      { uid: 'no-claims', email: 'x@pharmacy.test', customClaims: undefined },
    ], [staff('sso-1'), staff('invited-1')]);
    assert.deepEqual(targets, [{ uid: 'sso-1', email: 'amina@pharmacy.test', organisationId: branch, action: 'retire' }]);
    assert.deepEqual(skipped, []);
  });

  it('never touches HHH admin, or an account already keyed under the new payload', () => {
    const { targets, skipped } = selectPharmsmartResetTargets([
      { uid: 'admin-1', email: 'admin@hhh.test', customClaims: { pharmsmartSso: true, role: 'HHH_ADMIN' } },
      { uid: 'keyed-1', email: 'new@pharmacy.test', customClaims: { pharmsmartSso: true, role: 'PHARMACY_STAFF' } },
    ], [staff('admin-1', { role: 'HHH_ADMIN', organisationId: null }), staff('keyed-1', { pharmsmartUserKey: 'person-key' })]);
    assert.deepEqual(targets, []);
    assert.deepEqual(skipped, [{ uid: 'admin-1', reason: 'HHH_ADMIN' }, { uid: 'keyed-1', reason: 'ALREADY_KEYED' }]);
  });

  it('deletes only the login when there is no staff row, and a rerun keeps the real email', () => {
    const { targets } = selectPharmsmartResetTargets([
      { uid: 'orphan', email: 'orphan@pharmacy.test', customClaims: { pharmsmartSso: true, organisationId: branch } },
      { uid: 'half-done', email: null, customClaims: { pharmsmartSso: true } },
    ], [staff('half-done', { email: retiredPharmsmartEmail('half-done'), status: 'REMOVED' })]);
    assert.deepEqual(targets, [
      { uid: 'orphan', email: 'orphan@pharmacy.test', organisationId: branch, action: 'login-only' },
      { uid: 'half-done', email: null, organisationId: branch, action: 'retire' },
    ]);
  });

  it('gives each retired row a unique placeholder that frees the real address', () => {
    assert.equal(retiredPharmsmartEmail('AbC-123_x'), 'retired-abc123x@pharmsmart-reset.invalid');
    assert.notEqual(retiredPharmsmartEmail('a1'), retiredPharmsmartEmail('a2'));
  });
});
