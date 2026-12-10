import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { STAFF_JOB_ROLES, staffJobRole } from './job-role.js';

describe('staff job role', () => {
  it('is one of four labels, and anything else reads as Staff', () => {
    assert.deepEqual([...STAFF_JOB_ROLES], ['SUPERINTENDENT', 'PHARMACIST', 'MANAGER', 'STAFF']);
    assert.equal(staffJobRole(' pharmacist '), 'PHARMACIST');
    for (const value of [null, undefined, '', 'owner', 'HHH_ADMIN', 7]) assert.equal(staffJobRole(value), 'STAFF');
  });
});
