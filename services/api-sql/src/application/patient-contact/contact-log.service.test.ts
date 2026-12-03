import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HttpError } from '../../domain/common/errors.js';
import type { PatientContactRecord, ScrAccessRecord } from '../../domain/patient-contact/contact-log.js';
import { patientLabels, recordPatientContact, recordScrCheck } from './contact-log.service.js';

const now = new Date('2026-12-03T12:00:00.000Z');
const staff = { uid: 'admin-1', name: 'Sam Admin' };
const intake = { id: 'case-1', assignedOrganisationId: 'org-1' };

function repo() {
  const scr: ScrAccessRecord[] = [];
  const contacts: PatientContactRecord[] = [];
  return {
    scr,
    contacts,
    insertScrAccess: async (record: ScrAccessRecord) => { scr.push(record); },
    insertContact: async (record: PatientContactRecord) => { contacts.push(record); },
  };
}

const failsWith = (code: string) => (error: unknown) => error instanceof HttpError && error.code === code;

describe('recordScrCheck', () => {
  const input = { outcome: 'VIEWED' as const, permissionGivenAt: '2026-12-03T11:00:00.000Z', accessedAt: '2026-12-03T11:05:00.000Z' };

  it('is refused until the enquiry is with a pharmacy', async () => {
    const store = repo();
    await assert.rejects(recordScrCheck({ repo: store, findOrganisation: async () => null }, { id: 'case-1', assignedOrganisationId: null }, staff, input, now), failsWith('NO_PHARMACY_ASSIGNED'));
    assert.equal(store.scr.length, 0);
  });

  it('is refused while the pharmacy has no ODS code', async () => {
    const store = repo();
    const findOrganisation = async () => ({ id: 'org-1', name: 'Primary Branch', odsCode: null });
    await assert.rejects(recordScrCheck({ repo: store, findOrganisation }, intake, staff, input, now), failsWith('ODS_CODE_MISSING'));
    assert.equal(store.scr.length, 0);
  });

  it('records the check under the ODS code the pharmacy has at the time', async () => {
    const store = repo();
    const findOrganisation = async () => ({ id: 'org-1', name: 'Primary Branch', odsCode: 'FA123' });
    const record = await recordScrCheck({ repo: store, findOrganisation }, intake, staff, input, now);
    assert.deepEqual(store.scr, [record]);
    assert.equal(record.odsCode, 'FA123');
    assert.equal(record.organisationId, 'org-1');
    assert.equal(record.accessedByName, 'Sam Admin');
    assert.equal(record.accessedAt, input.accessedAt);
  });

  it('keeps no times when the patient declined', async () => {
    const store = repo();
    const findOrganisation = async () => ({ id: 'org-1', name: 'Primary Branch', odsCode: 'FA123' });
    const record = await recordScrCheck({ repo: store, findOrganisation }, intake, staff, { outcome: 'PERMISSION_DECLINED' }, now);
    assert.equal(record.permissionGivenAt, null);
    assert.equal(record.accessedAt, null);
  });

  it('refuses a check dated in the future', async () => {
    const store = repo();
    const findOrganisation = async () => ({ id: 'org-1', name: 'Primary Branch', odsCode: 'FA123' });
    await assert.rejects(recordScrCheck({ repo: store, findOrganisation }, intake, staff, { ...input, accessedAt: '2026-12-04T09:00:00.000Z' }, now), failsWith('VALIDATION_FAILED'));
  });
});

describe('recordPatientContact', () => {
  it('logs the contact against the pharmacy the enquiry is with, or none', async () => {
    const store = repo();
    const withPharmacy = await recordPatientContact({ repo: store }, intake, staff, { channel: 'PHONE', direction: 'OUTBOUND', outcome: 'NO_ANSWER', note: '' }, now);
    const without = await recordPatientContact({ repo: store }, { id: 'case-2', assignedOrganisationId: null }, staff, { channel: 'EMAIL', direction: 'OUTBOUND', outcome: 'EMAIL_SENT', note: 'Sent booking link' }, now);
    assert.equal(withPharmacy.organisationId, 'org-1');
    assert.equal(withPharmacy.note, null);
    assert.equal(withPharmacy.occurredAt, now.toISOString());
    assert.equal(without.organisationId, null);
    assert.equal(without.note, 'Sent booking link');
    assert.equal(store.contacts.length, 2);
  });
});

describe('patientLabels', () => {
  it('looks each case up once and skips ones that are gone', async () => {
    const seen: string[] = [];
    const label = await patientLabels(['a', 'b', 'a'], async id => {
      seen.push(id);
      return id === 'a' ? { id, submittedAt: '2026-12-01T10:00:00.000Z', firstName: 'Avery', surname: 'Morgan', dob: '1990-01-01' } : null;
    }, id => `HHH-${id}`);
    assert.deepEqual(seen, ['a', 'b']);
    assert.deepEqual(label('a'), { caseReference: 'HHH-a', patientName: 'Avery Morgan', dob: '1990-01-01' });
    assert.equal(label('b'), null);
  });
});
