import { randomUUID } from 'node:crypto';
import { HttpError } from '../../domain/common/errors.js';
import {
  assertPlausibleTimes,
  type ContactInput,
  type PatientContactRecord,
  type PatientLabel,
  type ScrAccessRecord,
  type ScrCheckInput,
} from '../../domain/patient-contact/contact-log.js';
import type { OrganisationRecord } from '../../repositories/ports/organisation.port.js';
import type { ContactLogRepository } from '../../repositories/ports/contact-log.port.js';

/**
 * Logging a Summary Care Record check (Partner Terms 2.3) and a patient contact (5.3)
 * against an intake case, for the pharmacy the case is with.
 */

export type ContactLogDeps = {
  repo: Pick<ContactLogRepository, 'insertScrAccess' | 'insertContact'>;
  findOrganisation(id: string): Promise<Pick<OrganisationRecord, 'id' | 'name' | 'odsCode'> | null>;
};

export type IntakeCase = { id: string; assignedOrganisationId: string | null };
export type Staff = { uid: string; name: string };

function refuseImplausible(times: Array<string | null | undefined>, now: Date) {
  const problem = assertPlausibleTimes(times, now);
  if (problem) throw new HttpError(400, problem, 'VALIDATION_FAILED');
}

export async function recordPatientContact(
  deps: Pick<ContactLogDeps, 'repo'>,
  intake: IntakeCase,
  staff: Staff,
  input: ContactInput,
  now = new Date(),
): Promise<PatientContactRecord> {
  refuseImplausible([input.occurredAt], now);
  const record: PatientContactRecord = {
    id: randomUUID(),
    organisationId: intake.assignedOrganisationId,
    eligibilitySubmissionId: intake.id,
    channel: input.channel,
    direction: input.direction,
    outcome: input.outcome,
    note: input.note.trim() || null,
    staffUid: staff.uid,
    staffName: staff.name,
    occurredAt: input.occurredAt ?? now.toISOString(),
    createdAt: now.toISOString(),
  };
  await deps.repo.insertContact(record);
  return record;
}

/** Refused until the case is with a pharmacy that has an ODS code: the check is made under that code. */
export async function recordScrCheck(
  deps: ContactLogDeps,
  intake: IntakeCase,
  staff: Staff,
  input: ScrCheckInput,
  now = new Date(),
): Promise<ScrAccessRecord> {
  if (!intake.assignedOrganisationId) {
    throw new HttpError(409, 'Assign this enquiry to a pharmacy first. The record is checked under that pharmacy\'s ODS code.', 'NO_PHARMACY_ASSIGNED');
  }
  const organisation = await deps.findOrganisation(intake.assignedOrganisationId);
  if (!organisation) throw new HttpError(404, 'The pharmacy for this enquiry was not found.', 'NOT_FOUND');
  const odsCode = organisation.odsCode?.trim();
  if (!odsCode) {
    throw new HttpError(409, `${organisation.name} has no ODS code yet. Add it in the pharmacy's details before recording a Summary Care Record check.`, 'ODS_CODE_MISSING');
  }
  refuseImplausible([input.permissionGivenAt, input.accessedAt], now);
  const declined = input.outcome === 'PERMISSION_DECLINED';
  const record: ScrAccessRecord = {
    id: randomUUID(),
    organisationId: organisation.id,
    eligibilitySubmissionId: intake.id,
    odsCode,
    accessedByUid: staff.uid,
    accessedByName: staff.name,
    permissionGivenAt: declined ? null : input.permissionGivenAt ?? null,
    accessedAt: declined ? null : input.accessedAt ?? null,
    outcome: input.outcome,
    createdAt: now.toISOString(),
  };
  await deps.repo.insertScrAccess(record);
  return record;
}

/** Case reference, name and date of birth for each case in an export, looked up once each. */
export async function patientLabels(
  ids: string[],
  find: (id: string) => Promise<{ id: string; submittedAt: string; firstName: string; surname: string; dob: string } | null>,
  caseReference: (id: string, submittedAt: string) => string,
): Promise<(id: string) => PatientLabel | null> {
  const labels = new Map<string, PatientLabel>();
  for (const id of [...new Set(ids)]) {
    const row = await find(id).catch(() => null);
    if (row) labels.set(id, { caseReference: caseReference(row.id, row.submittedAt), patientName: `${row.firstName} ${row.surname}`.trim(), dob: row.dob });
  }
  return id => labels.get(id) ?? null;
}
