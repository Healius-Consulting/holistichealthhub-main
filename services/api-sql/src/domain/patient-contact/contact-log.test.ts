import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  assertPlausibleTimes,
  contactInputSchema,
  csvCell,
  normaliseOdsCode,
  ODS_CODE_PATTERN,
  patientContactCsv,
  scrAccessCsv,
  scrCheckInputSchema,
  type PatientContactRecord,
  type ScrAccessRecord,
} from './contact-log.js';

describe('patient contact input (Partner Terms 5.3)', () => {
  it('takes a call with a short note, outbound by default', () => {
    const parsed = contactInputSchema.parse({ channel: 'PHONE', outcome: 'NO_ANSWER', note: '  Will try again tomorrow ' });
    assert.equal(parsed.direction, 'OUTBOUND');
    assert.equal(parsed.note, 'Will try again tomorrow');
  });

  it('keeps the note to 500 characters', () => {
    assert.doesNotThrow(() => contactInputSchema.parse({ channel: 'EMAIL', outcome: 'EMAIL_SENT', note: 'x'.repeat(500) }));
    assert.throws(() => contactInputSchema.parse({ channel: 'EMAIL', outcome: 'EMAIL_SENT', note: 'x'.repeat(501) }));
  });

  it('refuses an outcome that does not fit the channel', () => {
    assert.throws(() => contactInputSchema.parse({ channel: 'EMAIL', outcome: 'VOICEMAIL' }));
    assert.throws(() => contactInputSchema.parse({ channel: 'PHONE', outcome: 'REPLY_RECEIVED' }));
  });

  it('refuses unknown fields and channels (automatic emails are not logged here)', () => {
    assert.throws(() => contactInputSchema.parse({ channel: 'SMS', outcome: 'REACHED' }));
    assert.throws(() => contactInputSchema.parse({ channel: 'PHONE', outcome: 'REACHED', clinicalNotes: 'x' }));
  });
});

describe('Summary Care Record check input (Partner Terms 2.3)', () => {
  const permission = '2026-12-03T10:00:00.000Z';
  const accessed = '2026-12-03T10:05:00.000Z';

  it('needs both times for a check that went ahead', () => {
    assert.doesNotThrow(() => scrCheckInputSchema.parse({ outcome: 'VIEWED', permissionGivenAt: permission, accessedAt: accessed }));
    assert.throws(() => scrCheckInputSchema.parse({ outcome: 'VIEWED', permissionGivenAt: permission }));
    assert.throws(() => scrCheckInputSchema.parse({ outcome: 'NO_RECORD_FOUND', accessedAt: accessed }));
  });

  it('refuses a check before permission was given', () => {
    assert.throws(() => scrCheckInputSchema.parse({ outcome: 'VIEWED', permissionGivenAt: accessed, accessedAt: permission }));
  });

  it('refuses an access time when the patient declined', () => {
    assert.doesNotThrow(() => scrCheckInputSchema.parse({ outcome: 'PERMISSION_DECLINED' }));
    assert.throws(() => scrCheckInputSchema.parse({ outcome: 'PERMISSION_DECLINED', accessedAt: accessed }));
  });

  it('refuses times in the future, with a minute for clocks', () => {
    const now = new Date('2026-12-03T12:00:00.000Z');
    assert.equal(assertPlausibleTimes(['2026-12-03T12:00:30.000Z', null, undefined], now), null);
    assert.match(assertPlausibleTimes(['2026-12-03T12:05:00.000Z'], now) ?? '', /future/);
  });
});

describe('ODS code', () => {
  it('is stored without spaces, in capitals', () => {
    assert.equal(normaliseOdsCode(' fa 123 '), 'FA123');
    assert.ok(ODS_CODE_PATTERN.test('FA123'));
    assert.ok(!ODS_CODE_PATTERN.test('FA-123'));
    assert.ok(!ODS_CODE_PATTERN.test('F1'));
  });
});

describe('log exports', () => {
  const label = () => ({ caseReference: 'HHH-2026-ABC', patientName: 'Avery Morgan', dob: '1990-01-01' });

  it('never lets a cell run as a spreadsheet formula', () => {
    assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`);
    assert.equal(csvCell('+44 7700'), `'+44 7700`);
    assert.equal(csvCell('plain'), 'plain');
    assert.equal(csvCell('a, b'), '"a, b"');
  });

  it('lists SCR checks in UK time with the ODS code and patient', () => {
    const record: ScrAccessRecord = {
      id: '1', organisationId: 'org', eligibilitySubmissionId: 'case', odsCode: 'FA123', accessedByUid: 'u', accessedByName: 'Sam Admin',
      permissionGivenAt: '2026-07-01T09:00:00.000Z', accessedAt: '2026-07-01T09:10:00.000Z', outcome: 'VIEWED', createdAt: '2026-07-01T09:11:00.000Z',
    };
    const [header, row] = scrAccessCsv([record], label).trim().split('\r\n');
    assert.match(header ?? '', /^Checked at \(UK time\),Permission given at/);
    // 09:10 UTC is 10:10 in London in July.
    assert.match(row ?? '', /^"01\/07\/2026, 10:10","01\/07\/2026, 10:00",Record viewed,FA123,Sam Admin,HHH-2026-ABC,Avery Morgan,1990-01-01$/);
  });

  it('lists contacts with channel, direction and note', () => {
    const record: PatientContactRecord = {
      id: '1', organisationId: null, eligibilitySubmissionId: 'case', channel: 'PHONE', direction: 'INBOUND', outcome: 'REACHED',
      note: 'Booked, "call back"', staffUid: 'u', staffName: 'Sam Admin', occurredAt: '2026-12-03T09:00:00.000Z', createdAt: '2026-12-03T09:01:00.000Z',
    };
    const row = patientContactCsv([record], () => null).trim().split('\r\n')[1];
    assert.equal(row, '"03/12/2026, 09:00",Phone,From patient,Spoke to the patient,"Booked, ""call back""",Sam Admin,,,');
  });
});
