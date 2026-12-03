import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { OrganisationRecord } from '../../repositories/ports/organisation.port.js';
import {
  assertCanOffboard,
  assertCanReinstate,
  assertOffboarded,
  branchPurgeDueAt,
  exitActionFor,
  exitStage,
  isScrubbedSnapshot,
  recordsDeletionDueAt,
  scrubOrderSnapshot,
} from './offboarding.js';

const branch = (overrides: Partial<OrganisationRecord> = {}) => ({
  id: '9b6e2f0c-6a6a-4c1f-9f55-6b8f6c1a2d3e',
  name: 'Primary Branch',
  status: 'LIVE',
  archivedAt: null,
  gphcNumber: '1123456',
  classification: 'STANDARD',
  ...overrides,
}) as OrganisationRecord;

const OFFBOARDED_AT = '2026-12-03T10:00:00.000Z';
const offboarded = (overrides: Partial<OrganisationRecord> = {}) => branch({ status: 'OFFBOARDED', offboardedAt: OFFBOARDED_AT, ...overrides });

describe('who can be offboarded', () => {
  it('lets a real branch at any working stage go', () => {
    for (const status of ['ONBOARDING', 'INTAKE_LIVE', 'LIVE', 'PAUSED'] as const) assertCanOffboard(branch({ status }));
  });

  it('refuses a second offboarding, rejected, held, test and training branches', () => {
    assert.throws(() => assertCanOffboard(offboarded()), { code: 'ALREADY_OFFBOARDED' });
    assert.throws(() => assertCanOffboard(branch({ archivedAt: '2026-11-01T00:00:00Z' })), { code: 'OFFBOARD_NOT_ALLOWED' });
    assert.throws(() => assertCanOffboard(branch({ status: 'ON_HOLD' })), { code: 'OFFBOARD_NOT_ALLOWED' });
    assert.throws(() => assertCanOffboard(branch({ classification: 'TRAINING' })), { code: 'OFFBOARD_NOT_ALLOWED' });
    assert.throws(() => assertCanOffboard(branch({ id: '70913a30-71c3-4a41-952e-d532927af58c' })), { code: 'OFFBOARD_NOT_ALLOWED' });
  });

  it('reinstates only until the records are scrubbed', () => {
    assertCanReinstate(offboarded());
    assert.throws(() => assertCanReinstate(branch()), { code: 'NOT_OFFBOARDED' });
    assert.throws(() => assertCanReinstate(offboarded({ recordsDeletedAt: '2027-02-01T04:15:00Z' })), { code: 'RECORDS_DELETED' });
  });

  it('makes an exit export only for an offboarded branch whose records are still there', () => {
    assertOffboarded(offboarded());
    assert.throws(() => assertOffboarded(branch()), { code: 'NOT_OFFBOARDED' });
    assert.throws(() => assertOffboarded(offboarded({ recordsDeletedAt: '2027-02-01T04:15:00Z' })), { code: 'RECORDS_DELETED' });
  });
});

describe('the exit timetable', () => {
  it('is 60 days to the scrub and six calendar years to the purge', () => {
    assert.equal(recordsDeletionDueAt(OFFBOARDED_AT).toISOString(), '2027-02-01T10:00:00.000Z');
    assert.equal(branchPurgeDueAt(OFFBOARDED_AT).toISOString(), '2032-12-03T10:00:00.000Z');
  });

  it('shows admin where the branch is', () => {
    const before = new Date('2027-01-15T00:00:00Z');
    const after = new Date('2027-02-02T00:00:00Z');
    assert.deepEqual(exitStage(branch()), { stage: 'active' });
    assert.equal(exitStage(offboarded(), before).stage, 'awaiting_export');
    assert.equal(exitStage(offboarded({ exitExportPath: 'exit-exports/x.zip' }), before).stage, 'awaiting_deletion');
    assert.equal(exitStage(offboarded(), after).stage, 'deletion_blocked');
    const deleted = exitStage(offboarded({ recordsDeletedAt: '2027-02-02T04:15:00Z' }), after);
    assert.equal(deleted.stage, 'records_deleted');
    assert.equal(deleted.stage === 'records_deleted' && deleted.purgeDueAt, '2032-12-03T10:00:00.000Z');
  });

  it('tells the nightly job to scrub only after 60 days and only with an export', () => {
    const day59 = new Date('2027-01-31T10:00:00Z');
    const day60 = new Date('2027-02-01T10:00:00Z');
    assert.equal(exitActionFor(branch({ status: 'LIVE' }), day60), 'none');
    assert.equal(exitActionFor(offboarded({ exitExportPath: 'x.zip' }), day59), 'none');
    assert.equal(exitActionFor(offboarded({ exitExportPath: 'x.zip' }), day60), 'scrub_records');
    assert.equal(exitActionFor(offboarded(), day60), 'blocked_no_export');
  });

  it('purges six years on, and never twice-scrubs a branch in between', () => {
    const scrubbed = offboarded({ recordsDeletedAt: '2027-02-01T04:15:00Z' });
    assert.equal(exitActionFor(scrubbed, new Date('2030-01-01T00:00:00Z')), 'none');
    assert.equal(exitActionFor(scrubbed, new Date('2032-12-03T10:00:00Z')), 'purge_branch');
    const purged = offboarded({ recordsDeletedAt: '2027-02-01T04:15:00Z', exitPurgedAt: '2032-12-04T04:15:00Z' });
    assert.equal(exitActionFor(purged, new Date('2040-01-01T00:00:00Z')), 'none');
    assert.deepEqual(exitStage(purged), { stage: 'branch_purged', recordsDeletedAt: '2027-02-01T04:15:00Z', purgedAt: '2032-12-04T04:15:00Z' });
  });
});

describe('scrubbing an order snapshot', () => {
  it('keeps the money and its outcome and drops everything about the patient and prescriptions', () => {
    const snapshot = {
      prescriptions: [{ patientName: 'Jane Smith', dob: '1980-01-01', serialNumber: 'SN1', prescriber: { name: 'Dr Who' } }],
      curaleafResponse: { patient: 'Jane Smith' },
      refund: { amountPence: 500 },
      cancellation: { reason: 'Out of stock' },
      paymentQuote: { totalPence: 12000 },
      paymentAllocation: { medicinePence: 11000 },
      redoneByOrderId: 'order-2',
    };
    const scrubbed = scrubOrderSnapshot(snapshot);
    assert.deepEqual(scrubbed, {
      scrubbed: true,
      refund: { amountPence: 500 },
      cancellation: { reason: 'Out of stock' },
      redoneByOrderId: 'order-2',
      paymentAllocation: { medicinePence: 11000 },
      paymentQuote: { totalPence: 12000 },
    });
    assert.doesNotMatch(JSON.stringify(scrubbed), /Jane|SN1|1980|Dr Who/);
    assert.equal(isScrubbedSnapshot(scrubbed), true);
    assert.equal(isScrubbedSnapshot(snapshot), false);
    assert.deepEqual(scrubOrderSnapshot(null), { scrubbed: true });
  });
});
