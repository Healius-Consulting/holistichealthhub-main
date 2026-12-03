import { HttpError } from '../common/errors.js';
import type { OrganisationRecord } from '../../repositories/ports/organisation.port.js';
import { isPlatformTestOrganisation } from './training-directory.js';

/**
 * Exit (Partner Terms 6.3, Release C). Offboarding closes the branch at once; 60 days
 * later its patient records are scrubbed in place; six years later its audit trail,
 * signed documents and onboarding papers go and its staff are anonymised.
 *
 * Scrubbed in place, not deleted: Patient and Order rows are referenced (on delete
 * cascade) by payments, refunds and referral fees, which HHH keeps. So the rows stay
 * as anonymous shells with their amounts and dates (decided 3 Dec 2026). For the same
 * reason the six-year purge keeps the branch row and its staff rows (Order.createdBy
 * is a required staff link): HHH keeps its finance records (decided 3 Dec 2026).
 */

export const EXIT_RECORDS_DAYS = 60;
export const EXIT_PURGE_YEARS = 6;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What a scrubbed date of birth becomes: the column cannot be empty. */
export const SCRUBBED_DOB = '1900-01-01';

type ExitSubject = Pick<OrganisationRecord, 'id' | 'name' | 'status' | 'gphcNumber' | 'classification' | 'archivedAt'>
  & Partial<Pick<OrganisationRecord, 'offboardedAt' | 'exitExportPath' | 'exitExportCreatedAt' | 'recordsDeletedAt' | 'exitPurgedAt'>>;

export function assertCanOffboard(organisation: ExitSubject) {
  if (organisation.status === 'OFFBOARDED') {
    throw new HttpError(409, 'This pharmacy has already been offboarded.', 'ALREADY_OFFBOARDED');
  }
  if (organisation.archivedAt) {
    throw new HttpError(409, 'A rejected pharmacy has no records to offboard.', 'OFFBOARD_NOT_ALLOWED');
  }
  if (isPlatformTestOrganisation(organisation) || organisation.classification !== 'STANDARD') {
    throw new HttpError(409, 'Test, training and allocation pharmacies cannot be offboarded.', 'OFFBOARD_NOT_ALLOWED');
  }
  if (organisation.status === 'ON_HOLD') {
    throw new HttpError(409, 'This pharmacy\'s onboarding is on hold. Lift or reject the request instead.', 'OFFBOARD_NOT_ALLOWED');
  }
}

/** Reinstating is possible until the records are scrubbed. It returns the branch suspended. */
export function assertCanReinstate(organisation: ExitSubject) {
  if (organisation.status !== 'OFFBOARDED') {
    throw new HttpError(409, 'This pharmacy is not offboarded.', 'NOT_OFFBOARDED');
  }
  if (organisation.recordsDeletedAt) {
    throw new HttpError(409, 'This pharmacy\'s patient records have been deleted, so it cannot be reinstated.', 'RECORDS_DELETED');
  }
}

export function assertOffboarded(organisation: ExitSubject) {
  if (organisation.status !== 'OFFBOARDED' || !organisation.offboardedAt) {
    throw new HttpError(409, 'Offboard this pharmacy before generating its exit export.', 'NOT_OFFBOARDED');
  }
  if (organisation.recordsDeletedAt) {
    throw new HttpError(409, 'This pharmacy\'s patient records have already been deleted.', 'RECORDS_DELETED');
  }
}

export function recordsDeletionDueAt(offboardedAt: string) {
  return new Date(Date.parse(offboardedAt) + EXIT_RECORDS_DAYS * DAY_MS);
}

export function branchPurgeDueAt(offboardedAt: string) {
  const due = new Date(offboardedAt);
  due.setUTCFullYear(due.getUTCFullYear() + EXIT_PURGE_YEARS);
  return due;
}

export type ExitStage =
  | { stage: 'active' }
  /** Offboarded; the export is still to be made. */
  | { stage: 'awaiting_export'; recordsDueAt: string }
  | { stage: 'awaiting_deletion'; recordsDueAt: string }
  /** The 60 days are up but there is no export, so the scrub is waiting (and alerting). */
  | { stage: 'deletion_blocked'; recordsDueAt: string }
  | { stage: 'records_deleted'; recordsDeletedAt: string; purgeDueAt: string }
  /** Six years on: only HHH's anonymous finance records are left. */
  | { stage: 'branch_purged'; recordsDeletedAt: string; purgedAt: string };

export function exitStage(organisation: ExitSubject, now = new Date()): ExitStage {
  if (organisation.status !== 'OFFBOARDED' || !organisation.offboardedAt) return { stage: 'active' };
  if (organisation.recordsDeletedAt && organisation.exitPurgedAt) {
    return { stage: 'branch_purged', recordsDeletedAt: organisation.recordsDeletedAt, purgedAt: organisation.exitPurgedAt };
  }
  if (organisation.recordsDeletedAt) {
    return { stage: 'records_deleted', recordsDeletedAt: organisation.recordsDeletedAt, purgeDueAt: branchPurgeDueAt(organisation.offboardedAt).toISOString() };
  }
  const recordsDueAt = recordsDeletionDueAt(organisation.offboardedAt).toISOString();
  if (!organisation.exitExportPath) {
    return Date.parse(recordsDueAt) <= now.getTime() ? { stage: 'deletion_blocked', recordsDueAt } : { stage: 'awaiting_export', recordsDueAt };
  }
  return { stage: 'awaiting_deletion', recordsDueAt };
}

/** The nightly job's decision for one branch. */
export type ExitAction = 'none' | 'scrub_records' | 'blocked_no_export' | 'purge_branch';

export function exitActionFor(organisation: ExitSubject, now = new Date()): ExitAction {
  if (organisation.status !== 'OFFBOARDED' || !organisation.offboardedAt || organisation.exitPurgedAt) return 'none';
  if (organisation.recordsDeletedAt) {
    return branchPurgeDueAt(organisation.offboardedAt).getTime() <= now.getTime() ? 'purge_branch' : 'none';
  }
  if (recordsDeletionDueAt(organisation.offboardedAt).getTime() > now.getTime()) return 'none';
  return organisation.exitExportPath ? 'scrub_records' : 'blocked_no_export';
}

/**
 * What an order's snapshot keeps once scrubbed: the money and its outcome, which
 * Finance reads. The prescriptions (patient name, date of birth, serial number,
 * prescriber), Curaleaf's payloads and everything else go.
 */
const SNAPSHOT_KEEP = ['refund', 'cancellation', 'resolution', 'redoneByOrderId', 'paymentAllocation', 'paymentQuote'] as const;

export function scrubOrderSnapshot(snapshot: unknown): Record<string, unknown> {
  const source = snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) ? snapshot as Record<string, unknown> : {};
  const kept: Record<string, unknown> = { scrubbed: true };
  for (const key of SNAPSHOT_KEEP) {
    if (source[key] !== undefined) kept[key] = source[key];
  }
  return kept;
}

export function isScrubbedSnapshot(snapshot: unknown) {
  return Boolean(snapshot && typeof snapshot === 'object' && (snapshot as Record<string, unknown>).scrubbed === true);
}
