import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { STAFF_JOB_ROLES, STAFF_JOB_ROLE_LABELS, staffJobRole, staffJobRoleLabel } from '../src/auth/jobRole.ts';

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('four job roles, matching the API, and anything else reads as Staff', () => {
  assert.deepEqual([...STAFF_JOB_ROLES], ['SUPERINTENDENT', 'PHARMACIST', 'MANAGER', 'STAFF']);
  assert.deepEqual(Object.values(STAFF_JOB_ROLE_LABELS), ['Superintendent', 'Pharmacist', 'Manager', 'Staff']);
  assert.match(read('services/api-sql/src/domain/identity/job-role.ts'), /\['SUPERINTENDENT', 'PHARMACIST', 'MANAGER', 'STAFF'\]/);
  assert.equal(staffJobRole('manager'), 'MANAGER');
  assert.equal(staffJobRoleLabel(undefined), 'Staff');
  assert.equal(staffJobRoleLabel('owner'), 'Staff');
});

test('the role is picked at PharmSmart setup, changed in Settings, and shown by the name', () => {
  assert.match(read('src/auth/AuthScreens.tsx'), /Your role<div className="staff-login-input"><select/);
  assert.match(read('src/auth/AuthScreens.tsx'), /completePharmsmartSetup\(\{ email: email\.trim\(\), firstName: firstName\.trim\(\), lastName: lastName\.trim\(\), jobRole \}\)/);
  assert.match(read('src/pages/PharmacySettings.tsx'), /<h4 id="settings-card-profile">Your Profile<\/h4>/);
  assert.match(read('src/components/Navigation.tsx'), /staffJobRoleLabel\(authState\.staff\?\.jobRole\)/);
  assert.match(read('src/pages/AdminPortal.tsx'), /staffJobRoleLabel\(account\.jobRole\)/);
});
