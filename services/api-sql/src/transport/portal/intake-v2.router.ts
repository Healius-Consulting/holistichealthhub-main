import { randomUUID } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { HttpError } from '../../domain/common/errors.js';
import { asUuid, sameUuid } from '../../domain/common/uuid.js';
import type { PlatformSubmissionRecord } from '../../repositories/ports/intake.port.js';
import { SqlIdentityRepository } from '../../repositories/sql/identity.sql.js';
import { SqlIntakeRepository } from '../../repositories/sql/intake.sql.js';
import { SqlNotificationRepository } from '../../repositories/sql/notification.sql.js';
import { SqlOrganisationRepository } from '../../repositories/sql/organisation.sql.js';
import { dispatchEmailEvent } from '../../application/notifications/email-dispatch.js';
import { pharmacyEmailContext } from '../../application/notifications/email-outbox.js';
import { canActivateReferredPatient, canReceiveReferral, pharmacyIntakeDirectoryAccess } from '../../domain/organisation/access.js';
import { closureVariantForReason } from '../../application/notifications/email-catalog.js';
import { queuePatientEnquiryClosureEmail } from '../../application/notifications/patient-enquiry-closure-email.js';
import { queuePharmacyEnquiryEmail } from '../../application/notifications/pharmacy-enquiry-email.js';
import { requireCsrf } from '../../security/csrf.js';
import { assertPlatformScope } from '../../security/request-context.js';
import { requireStaff } from '../../security/require-staff.js';
import { isDedicatedSqlIntake, isOpenSqlIntake, sqlIntakeCaseReference, toAdminIntakeDetail, toAdminIntakeQueueItem } from './intake-contracts.js';
import { buildDuplicateIndex, type DuplicateRecordMatch } from '../../domain/eligibility/duplicates.js';
import { SqlPatientRepository } from '../../repositories/sql/patient.sql.js';
import { portalSourceType } from './intake-source.js';
import { changedPatientFields, normalisePatientDetails, patientDetailsInputSchema } from '../../application/patient-details/patient-details.js';
import { conditionEditDiff, conditionEditFailureMessage, validateConditionEdit } from '../../domain/eligibility/condition-edit.js';
import { formConditionRecords } from '../../domain/eligibility/form-conditions.js';
import { sha256 } from '../../security/session-utils.js';
import { FOLLOW_UP_NEEDS_CONTACT, assertPlausibleTimes, contactInputSchema } from '../../domain/patient-contact/contact-log.js';
import { recordPatientContact } from '../../application/patient-contact/contact-log.service.js';
import { SqlContactLogRepository } from '../../repositories/sql/contact-log.sql.js';

export { canReceiveReferral };

const caseIdSchema = z.string().regex(/^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);
export const queueQuerySchema = z.object({
  cursor: z.string().max(500).optional(),
  // Optional. The admin queue used to default to 50 and the portal never asked
  // for the next page, so applications after the oldest 50 never appeared.
  limit: z.coerce.number().int().min(1).max(20_000).optional(),
  __hhh_surface: z.literal('admin').optional(),
}).strict();

const assignmentReasonSchema = z.enum([
  'patient_preference',
  'capacity',
  'delivery_or_collection',
  'geographic_coverage',
  'service_compatibility',
  'administrative_correction',
]);
const pendingAssignmentSchema = z.object({
  destinationOrganisationId: caseIdSchema,
  reasonCode: assignmentReasonSchema,
  note: z.string().trim().max(1500).nullable().default(null),
  expectedVersion: z.number().int().nonnegative(),
  /**
   * How the patient agreed to move to another pharmacy. Terms 5.2 promises nothing is
   * shared with another pharmacy unless they agree, so a transfer away from a pharmacy
   * the patient chose cannot proceed without recording that agreement.
   */
  // 'not_applicable' is a deliberate, audited answer — distinct from the field being absent.
  patientAgreementChannel: z.enum(['phone', 'email', 'sms', 'in_person', 'not_applicable']).nullable().default(null),
}).strict();
const followUpStatusSchema = z.enum(['not_started', 'due', 'attempted', 'in_progress', 'completed', 'unable_to_contact']);
const reviewRequestSchema = z.object({
  note: z.string().trim().max(2000).optional(),
}).strict();

const followUpSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  followUpStatus: followUpStatusSchema,
  // Brief v5 / Partner Terms 5.3: the call or email behind the change, logged with it.
  contact: contactInputSchema.optional(),
}).strict();
const declineReasonSchema = z.enum([
  'ELIGIBILITY_NOT_MET',
  'PSYCHIATRIC_EXCLUSION',
  'CLINICAL_UNSUITABILITY',
  'INCOMPLETE_INFORMATION',
  'NO_RESPONSE',
  'OTHER',
]);

/**
 * A decline must record why. The reason is never quoted to the patient — it decides
 * which of PT-00's wordings they get, and it is the only structured account of the
 * decision in the record.
 */
const onboardingSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  decision: z.enum(['approved', 'declined']),
  notes: z.string().trim().max(1500).nullable(),
  reason: declineReasonSchema.optional(),
  /** Admin-only. Sends PT-01B and does not earn the £50 initial fee. */
  existingClinicAccount: z.boolean().optional(),
}).strict().refine(
  input => input.decision !== 'declined' || Boolean(input.reason),
  { path: ['reason'], message: 'Choose a reason for declining this application.' },
);

const withdrawSchema = z.object({
  expectedVersion: z.number().int().nonnegative(),
  notes: z.string().trim().max(1500).nullable(),
}).strict();

function page(records: PlatformSubmissionRecord[], request: Request, duplicatesFor: (record: PlatformSubmissionRecord) => DuplicateRecordMatch[]) {
  const { cursor, limit } = queueQuerySchema.parse(request.query);
  const projected = records.map(record => toAdminIntakeQueueItem(record, duplicatesFor(record)));
  let offset = 0;
  if (cursor) {
    try {
      const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { id?: unknown };
      if (typeof decoded.id !== 'string') throw new Error('Missing cursor record.');
      const position = projected.findIndex(record => record.id === decoded.id);
      if (position < 0) throw new Error('Unknown cursor record.');
      offset = position + 1;
    } catch {
      throw new HttpError(400, 'The queue cursor is invalid.', 'INVALID_CURSOR');
    }
  }
  const recordsPage = limit == null ? projected.slice(offset) : projected.slice(offset, offset + limit);
  const hasMore = limit != null && offset + recordsPage.length < projected.length;
  return {
    records: recordsPage,
    nextCursor: hasMore && recordsPage.length
      ? Buffer.from(JSON.stringify({ id: recordsPage.at(-1)!.id })).toString('base64url')
      : null,
  };
}

function assertPending(record: PlatformSubmissionRecord) {
  if (record.pharmacyAccessStatus !== 'WITHHELD' || record.outcomeStatus !== 'OPEN') {
    throw new HttpError(409, 'This application has already left the review queue.', 'INTAKE_NOT_PENDING');
  }
}

export function createPortalIntakeV2Router(): Router {
  const router = Router();
  const intakeRepo = new SqlIntakeRepository();
  const organisationRepo = new SqlOrganisationRepository();
  const identityRepo = new SqlIdentityRepository();
  const notificationRepo = new SqlNotificationRepository();
  const patientRepo = new SqlPatientRepository();
  const contactLogRepo = new SqlContactLogRepository();

  // Every patient and application, indexed once per request, so each queue
  // record can be tagged with the other records that look like the same person.
  async function duplicateIndex(submissions?: PlatformSubmissionRecord[]) {
    const [patients, allSubmissions, organisations] = await Promise.all([
      patientRepo.listPlatformPatients(),
      submissions ?? intakeRepo.listPlatformSubmissions(),
      organisationRepo.listOrganisations(),
    ]);
    return buildDuplicateIndex(patients, allSubmissions, new Map(organisations.map(organisation => [organisation.id, organisation.name])));
  }

  const queue = (source: 'general' | 'pharmacy') => async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertPlatformScope(req.context!);
      const allSubmissions = await intakeRepo.listPlatformSubmissions(20_001);
      const duplicatesFor = await duplicateIndex(allSubmissions);
      const submissions = allSubmissions
        .filter(isOpenSqlIntake)
        .filter(record => source === 'general' ? !isDedicatedSqlIntake(record.sourceType) : isDedicatedSqlIntake(record.sourceType))
        .sort((left, right) => left.submittedAt.localeCompare(right.submittedAt));
      await identityRepo.appendAudit({
        actorUid: scope.uid,
        actorRole: scope.role,
        event: 'eligibility.admin_queue_viewed',
        requestId: scope.requestId,
        sessionHashPrefix: scope.sessionHash.slice(0, 12),
        surface: 'admin',
        details: { source, resultCount: submissions.length },
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(page(submissions, req, duplicatesFor));
    } catch (error) {
      next(error);
    }
  };

  /**
   * Declined applications and the review requests against them. Terms 4.5 promises a
   * real pharmacist reconsiders a decline, so the automatic outcome has to surface
   * somewhere a pharmacist actually looks rather than only in the audit log.
   */
  router.get('/portal/admin/intake/declined', requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertPlatformScope(req.context!);
      const declined = await intakeRepo.listDeclinedSubmissions();
      await identityRepo.appendAudit({
        actorUid: scope.uid,
        actorRole: scope.role,
        event: 'eligibility.declined_queue_viewed',
        requestId: scope.requestId,
        sessionHashPrefix: scope.sessionHash.slice(0, 12),
        surface: 'admin',
        details: {
          resultCount: declined.length,
          reviewRequestCount: declined.filter(record => record.reviewRequestedAt).length,
        },
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(declined.map(record => ({
        id: record.id,
        caseReference: sqlIntakeCaseReference(record.id, record.submittedAt),
        patientDisplayName: `${record.firstName} ${record.surname}`.trim(),
        dob: record.dob,
        email: record.email,
        mobile: record.mobile,
        postcode: record.postcode,
        submittedAt: record.submittedAt,
        sourceType: portalSourceType(record.sourceType) ?? 'legacy_pharmacy_qr',
        assignedOrganisationId: record.assignedOrganisationId,
        declineRule: record.declineRule,
        declinedAt: record.declinedAt,
        reviewRequestedAt: record.reviewRequestedAt,
        reviewRequestedNote: record.reviewRequestedNote,
      })));
    } catch (error) {
      next(error);
    }
  });

  /**
   * Recorded by hand when a review request arrives at info@. The mailbox is not wired
   * to the platform, so a human marks the record and the queue then shows it first.
   */
  /*
   * HHH correcting what the patient typed on an enquiry still in the queue: same
   * rules as the public form and the patient edit. The duplicate check is not a
   * block here; a match is shown on the record so the admin can decide.
   */
  router.patch('/portal/admin/intake/:caseId/details', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertPlatformScope(req.context!);
      const caseId = caseIdSchema.parse(req.params.caseId);
      const input = patientDetailsInputSchema.parse(req.body);
      const record = await intakeRepo.findSubmissionById(caseId) as PlatformSubmissionRecord | null;
      if (!record) throw new HttpError(404, 'The requested record was not found.', 'NOT_FOUND');
      assertPending(record);
      const details = normalisePatientDetails(input);
      const changed = changedPatientFields(record, details);
      if (changed.length) {
        await intakeRepo.updateSubmissionDetails({ id: record.id, ...details, emailHash: sha256(details.email) });
        await identityRepo.appendAudit({
          actorUid: scope.uid,
          actorRole: scope.role,
          event: 'eligibility.details_updated',
          recordType: 'EligibilitySubmission',
          recordId: record.id,
          requestId: scope.requestId,
          sessionHashPrefix: scope.sessionHash.slice(0, 12),
          surface: 'admin',
          // Which fields, never their values.
          details: { fields: changed },
        });
      }
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ id: record.id, ...details, changed });
    } catch (error) {
      next(error);
    }
  });

  /* HHH correcting the conditions on an enquiry still in the queue. Same validation as the patient edit. */
  router.patch('/portal/admin/intake/:caseId/conditions', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertPlatformScope(req.context!);
      const caseId = caseIdSchema.parse(req.params.caseId);
      const body = z.object({ conditionCodes: z.array(z.string().trim().min(1).max(120)).min(1).max(200), primaryConditionCode: z.string().trim().min(1).max(120) }).strict().parse(req.body);
      const record = await intakeRepo.findSubmissionById(caseId) as PlatformSubmissionRecord | null;
      if (!record) throw new HttpError(404, 'The requested record was not found.', 'NOT_FOUND');
      assertPending(record);
      const validation = validateConditionEdit({ conditionCodes: body.conditionCodes, primaryConditionCode: body.primaryConditionCode });
      if (!validation.ok) throw new HttpError(400, conditionEditFailureMessage(validation.failure), 'INVALID_CONDITIONS');
      const before = formConditionRecords({ conditionCodes: record.conditionCodes, primaryConditionCode: record.primaryConditionCode });
      const diff = conditionEditDiff(before, validation.records);
      await intakeRepo.rewriteSubmissionConditions(record.id, validation.records);
      await identityRepo.appendAudit({
        actorUid: scope.uid,
        actorRole: scope.role,
        event: 'eligibility.conditions_updated',
        recordType: 'EligibilitySubmission',
        recordId: record.id,
        requestId: scope.requestId,
        sessionHashPrefix: scope.sessionHash.slice(0, 12),
        surface: 'admin',
        details: { added: diff.added, removed: diff.removed, primaryBefore: diff.primaryBefore, primaryAfter: diff.primaryAfter },
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ id: record.id, conditionCodes: validation.conditionCodes, primaryConditionCode: validation.primaryConditionCode });
    } catch (error) {
      next(error);
    }
  });

  /* An HHH admin opened the enquiry: its "new" dot clears for every admin. */
  router.post('/portal/admin/intake/:caseId/opened', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      assertPlatformScope(req.context!);
      const caseId = caseIdSchema.parse(req.params.caseId);
      await intakeRepo.markHhhOpened(caseId);
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  router.post('/portal/admin/intake/:caseId/review-request', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertPlatformScope(req.context!);
      const caseId = String(req.params.caseId);
      const input = reviewRequestSchema.parse(req.body);
      const record = await intakeRepo.findSubmissionById(caseId) as PlatformSubmissionRecord | null;
      if (!record) throw new HttpError(404, 'Intake not found.', 'NOT_FOUND');
      if (record.outcomeStatus !== 'DECLINED') {
        throw new HttpError(409, 'Only a declined application can have a review request.', 'INTAKE_NOT_DECLINED');
      }
      await intakeRepo.markReviewRequested(caseId, input.note);
      await identityRepo.appendAudit({
        organisationId: record.assignedOrganisationId,
        actorUid: scope.uid,
        actorRole: scope.role,
        event: 'eligibility.review_requested',
        recordType: 'EligibilitySubmission',
        recordId: caseId,
        requestId: scope.requestId,
        sessionHashPrefix: scope.sessionHash.slice(0, 12),
        surface: 'admin',
        details: { notePresent: Boolean(input.note) },
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ id: caseId, reviewRequested: true });
    } catch (error) {
      next(error);
    }
  });

  router.get('/portal/admin/intake/general', requireStaff('admin'), queue('general'));
  router.get('/portal/admin/intake/pharmacy-referrals', requireStaff('admin'), queue('pharmacy'));

  router.get('/portal/admin/intake/:caseId', requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertPlatformScope(req.context!);
      const caseId = caseIdSchema.parse(req.params.caseId);
      const record = await intakeRepo.findSubmissionById(caseId) as PlatformSubmissionRecord | null;
      if (!record) throw new HttpError(404, 'The requested record was not found.', 'NOT_FOUND');
      const [conditions, organisations, duplicatesFor] = await Promise.all([
        intakeRepo.listSubmissionConditions(caseId),
        organisationRepo.listOrganisations(),
        duplicateIndex(),
      ]);
      const names = new Map(organisations.map(organisation => [organisation.id, organisation.name]));
      await identityRepo.appendAudit({
        organisationId: record.assignedOrganisationId,
        actorUid: scope.uid,
        actorRole: scope.role,
        event: 'eligibility.admin_detail_viewed',
        recordType: 'EligibilitySubmission',
        recordId: record.id,
        requestId: scope.requestId,
        sessionHashPrefix: scope.sessionHash.slice(0, 12),
        surface: 'admin',
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json(toAdminIntakeDetail(record, conditions, names, duplicatesFor(record)));
    } catch (error) {
      next(error);
    }
  });

  router.get('/portal/admin/intake/:caseId/assignment-candidates', requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      assertPlatformScope(req.context!);
      const caseId = caseIdSchema.parse(req.params.caseId);
      const query = z.string().trim().max(100).catch('').parse(req.query.q).toLowerCase();
      const record = await intakeRepo.findSubmissionById(caseId) as PlatformSubmissionRecord | null;
      if (!record) throw new HttpError(404, 'The requested record was not found.', 'NOT_FOUND');
      assertPending(record);
      const organisations = (await organisationRepo.listOrganisations())
        .filter(pharmacyIntakeDirectoryAccess)
        .filter(organisation => !query || `${organisation.name} ${organisation.gphcNumber} ${organisation.address}`.toLowerCase().includes(query))
        .map(organisation => ({
          id: organisation.id,
          name: organisation.name,
          gphcNumber: organisation.gphcNumber,
          address: organisation.address,
          intakeState: 'available',
          workspaceClassification: organisation.classification.toLowerCase(),
        }));
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ records: organisations });
    } catch (error) {
      next(error);
    }
  });

  router.post('/portal/admin/intake/:caseId/reassign', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertPlatformScope(req.context!);
      const caseId = asUuid(caseIdSchema.parse(req.params.caseId));
      const input = pendingAssignmentSchema.parse(req.body);
      const destinationOrganisationId = asUuid(input.destinationOrganisationId);
      const [record, destination] = await Promise.all([
        intakeRepo.findSubmissionById(caseId) as Promise<PlatformSubmissionRecord | null>,
        organisationRepo.findOrganisationById(destinationOrganisationId),
      ]);
      if (!record) throw new HttpError(404, 'The requested record was not found.', 'NOT_FOUND');
      assertPending(record);
      if (record.assignmentVersion !== input.expectedVersion) {
        throw new HttpError(409, 'This intake changed. Refresh before moving it.', 'VERSION_CONFLICT');
      }
      if (!pharmacyIntakeDirectoryAccess(destination)) {
        throw new HttpError(409, 'The selected pharmacy is not currently eligible to receive referrals.', 'DESTINATION_UNAVAILABLE');
      }
      if (sameUuid(record.assignedOrganisationId, destinationOrganisationId)) {
        throw new HttpError(409, 'This pharmacy is already the current pending destination.', 'DESTINATION_UNCHANGED');
      }
      // Allocating an unassigned application is HHH's to do; moving one away from the
      // pharmacy the patient applied to is not, without their agreement on the record.
      if (record.assignedOrganisationId && !input.patientAgreementChannel) {
        throw new HttpError(
          409,
          'Record how the patient agreed to move to another pharmacy before transferring this application.',
          'PATIENT_AGREEMENT_REQUIRED',
        );
      }
      const newVersion = record.assignmentVersion + 1;
      await intakeRepo.reassignPendingSubmission({
        id: caseId,
        newOrganisationId: destinationOrganisationId,
        expectedAssignmentVersion: record.assignmentVersion,
        newAssignmentVersion: newVersion,
        actorUid: scope.uid,
        reasonCode: input.reasonCode,
        note: input.note,
        patientAgreementChannel: input.patientAgreementChannel ?? null,
      });
      await identityRepo.appendAudit({
        organisationId: destinationOrganisationId,
        actorUid: scope.uid,
        actorRole: scope.role,
        event: 'eligibility.pending_destination_changed',
        recordType: 'EligibilitySubmission',
        recordId: caseId,
        requestId: scope.requestId,
        sessionHashPrefix: scope.sessionHash.slice(0, 12),
        surface: 'admin',
        details: {
          previousOrganisationId: record.assignedOrganisationId,
          newOrganisationId: destinationOrganisationId,
          reasonCode: input.reasonCode,
          notePresent: Boolean(input.note),
          sourceOrganisationId: record.sourceOrganisationId,
        },
      });
      await queuePharmacyEnquiryEmail({
        notificationRepo,
        identityRepo,
        organisationRepo,
        organisationId: destinationOrganisationId,
        submissionId: record.id,
        caseReference: sqlIntakeCaseReference(record.id, record.submittedAt),
        assignmentVersion: newVersion,
        event: 'assigned',
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ id: caseId, assignedOrganisationId: destinationOrganisationId, assignmentVersion: newVersion, pharmacyAccessStatus: 'withheld' });
    } catch (error) {
      next(error);
    }
  });

  router.patch('/portal/admin/intake/:caseId/follow-up', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertPlatformScope(req.context!);
      const caseId = caseIdSchema.parse(req.params.caseId);
      const input = followUpSchema.parse(req.body);
      const record = await intakeRepo.findSubmissionById(caseId) as PlatformSubmissionRecord | null;
      if (!record) throw new HttpError(404, 'The requested record was not found.', 'NOT_FOUND');
      assertPending(record);
      if (record.assignmentVersion !== input.expectedVersion) {
        throw new HttpError(409, 'This intake changed. Refresh before saving the review status.', 'VERSION_CONFLICT');
      }
      const nextStatus = input.followUpStatus.toUpperCase();
      const statusChanged = String(record.followUpStatus ?? '').toUpperCase() !== nextStatus;
      if (statusChanged && FOLLOW_UP_NEEDS_CONTACT.has(nextStatus) && !input.contact) {
        throw new HttpError(400, 'Record the call or email that led to this status.', 'CONTACT_REQUIRED');
      }
      const now = new Date();
      if (input.contact) {
        const problem = assertPlausibleTimes([input.contact.occurredAt], now);
        if (problem) throw new HttpError(400, problem, 'VALIDATION_FAILED');
      }
      const newVersion = record.assignmentVersion + 1;
      await intakeRepo.updateSubmissionFollowUp({
        id: caseId,
        expectedAssignmentVersion: record.assignmentVersion,
        newAssignmentVersion: newVersion,
        followUpStatus: input.followUpStatus.toUpperCase() as 'NOT_STARTED' | 'DUE' | 'ATTEMPTED' | 'IN_PROGRESS' | 'COMPLETED' | 'UNABLE_TO_CONTACT',
      });
      await identityRepo.appendAudit({
        actorUid: scope.uid,
        actorRole: scope.role,
        event: 'eligibility.hhh_review_status_changed',
        recordType: 'EligibilitySubmission',
        recordId: caseId,
        requestId: scope.requestId,
        sessionHashPrefix: scope.sessionHash.slice(0, 12),
        surface: 'admin',
        details: { followUpStatus: input.followUpStatus, ...(input.contact ? { contactOutcome: input.contact.outcome } : {}) },
      });
      let contact = null;
      if (input.contact) {
        const staff = await identityRepo.findStaffUser(scope.uid).catch(() => null);
        contact = await recordPatientContact(
          { repo: contactLogRepo },
          { id: caseId, assignedOrganisationId: record.assignedOrganisationId ?? null },
          { uid: scope.uid, name: staff?.displayName || scope.email || 'HHH staff' },
          input.contact,
          now,
        );
        await identityRepo.appendAudit({
          ...(contact.organisationId ? { organisationId: contact.organisationId } : {}),
          actorUid: scope.uid,
          actorRole: scope.role,
          event: 'patient_contact.logged',
          recordType: 'EligibilitySubmission',
          recordId: caseId,
          requestId: scope.requestId,
          sessionHashPrefix: scope.sessionHash.slice(0, 12),
          surface: 'admin',
          details: { channel: contact.channel, direction: contact.direction, outcome: contact.outcome },
        }).catch(() => undefined);
      }
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ id: caseId, followUpStatus: input.followUpStatus, assignmentVersion: newVersion, contact });
    } catch (error) {
      next(error);
    }
  });

  router.post('/portal/admin/intake/:caseId/programme-onboarding', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertPlatformScope(req.context!);
      const caseId = caseIdSchema.parse(req.params.caseId);
      const input = onboardingSchema.parse(req.body);
      const record = await intakeRepo.findSubmissionById(caseId) as PlatformSubmissionRecord | null;
      if (!record) throw new HttpError(404, 'The requested record was not found.', 'NOT_FOUND');
      assertPending(record);
      if (record.assignmentVersion !== input.expectedVersion) {
        throw new HttpError(409, 'This intake changed. Refresh before recording the decision.', 'VERSION_CONFLICT');
      }
      const newVersion = record.assignmentVersion + 1;
      if (input.decision === 'declined') {
        const reason = input.reason!;
        await intakeRepo.declineSubmission({
          id: caseId,
          expectedAssignmentVersion: record.assignmentVersion,
          newAssignmentVersion: newVersion,
          onboardingNote: input.notes,
          reason,
        });
        await identityRepo.appendAudit({
          organisationId: record.assignedOrganisationId,
          actorUid: scope.uid,
          actorRole: scope.role,
          event: 'eligibility.programme_onboarding_declined',
          recordType: 'EligibilitySubmission',
          recordId: caseId,
          requestId: scope.requestId,
          sessionHashPrefix: scope.sessionHash.slice(0, 12),
          surface: 'admin',
          details: { reason, notePresent: Boolean(input.notes) },
        });
        await queuePharmacyEnquiryEmail({
          notificationRepo,
          identityRepo,
          organisationRepo,
          organisationId: record.assignedOrganisationId,
          submissionId: record.id,
          caseReference: sqlIntakeCaseReference(record.id, record.submittedAt),
          assignmentVersion: newVersion,
          event: 'declined',
        });
        await queuePatientEnquiryClosureEmail({
          notificationRepo,
          identityRepo,
          organisationRepo,
          organisationId: record.assignedOrganisationId,
          submissionId: record.id,
          assignmentVersion: newVersion,
          email: record.email,
          firstName: record.firstName,
          variant: closureVariantForReason(reason),
        });
        res.setHeader('Cache-Control', 'no-store');
        res.status(200).json({ id: caseId, decision: 'declined', assignmentVersion: newVersion });
        return;
      }
      if (!record.assignedOrganisationId) {
        throw new HttpError(409, 'Choose and save a pharmacy before completing the referral.', 'DESTINATION_REQUIRED');
      }
      if (record.followUpStatus !== 'COMPLETED') {
        throw new HttpError(409, 'Complete the pharmacy review before referring this application.', 'FOLLOW_UP_REQUIRED');
      }
      if (!record.referralConsent || !record.dataSharingConsent) {
        throw new HttpError(409, 'Required referral and data-sharing consent is not recorded.', 'CONSENT_REQUIRED');
      }
      const destination = await organisationRepo.findOrganisationById(record.assignedOrganisationId);
      if (!canActivateReferredPatient(destination)) {
        throw new HttpError(409, 'The selected pharmacy cannot receive this referral.', 'DESTINATION_UNAVAILABLE');
      }
      const patientId = randomUUID();
      const existingClinicAccount = input.existingClinicAccount === true;
      await intakeRepo.activateSubmission({
        id: caseId,
        patientId,
        organisationId: record.assignedOrganisationId,
        expectedAssignmentVersion: record.assignmentVersion,
        newAssignmentVersion: newVersion,
        firstName: record.firstName,
        surname: record.surname,
        dob: record.dob,
        email: record.email,
        emailHash: record.emailHash,
        mobile: record.mobile,
        postcode: record.postcode,
        onboardingNote: input.notes,
        existingClinicAccount,
      });
      await intakeRepo.copySubmissionConditionsToPatient(patientId, caseId);
      await identityRepo.appendAudit({
        organisationId: record.assignedOrganisationId,
        actorUid: scope.uid,
        actorRole: scope.role,
        event: 'eligibility.referral_activated',
        recordType: 'EligibilitySubmission',
        recordId: caseId,
        requestId: scope.requestId,
        sessionHashPrefix: scope.sessionHash.slice(0, 12),
        surface: 'admin',
        details: { patientId, notePresent: Boolean(input.notes), sourceOrganisationId: record.sourceOrganisationId, existingClinicAccount },
      });
      const pharmacyContext = pharmacyEmailContext(destination);
      await dispatchEmailEvent('referral.activated', {
        notificationRepo,
        identityRepo,
        organisationRepo,
        organisationId: record.assignedOrganisationId,
        patientId,
        mails: {
          pharmacy_new_patient_referred: {
            skip: !canActivateReferredPatient(destination),
            payload: {
              // The raw row id was going out here, so the pharmacy was reading a
              // UUID. Every other surface shows the HHH-dated case reference.
              caseReference: sqlIntakeCaseReference(record.id, record.submittedAt),
              // The referred patient, so the pharmacy can identify and ring them
              // without opening the portal. No health information travels with it.
              firstName: record.firstName,
              surname: record.surname,
              dob: record.dob,
              mobile: record.mobile,
              email: record.email,
              ...pharmacyContext,
            },
            keyParts: ['pharmacy-referred', record.id, record.assignedOrganisationId],
          },
          patient_referred: !existingClinicAccount && record.email
            ? {
                to: { email: record.email, displayName: record.firstName || null },
                payload: {
                  firstName: record.firstName || 'there',
                  ...pharmacyContext,
                },
                keyParts: ['patient-referred', record.id, record.assignedOrganisationId],
              }
            : { skip: true },
          patient_existing_clinic: existingClinicAccount && record.email
            ? {
                to: { email: record.email, displayName: record.firstName || null },
                payload: {
                  firstName: record.firstName || 'there',
                  ...pharmacyContext,
                },
                keyParts: ['patient-existing-clinic', record.id, record.assignedOrganisationId],
              }
            : { skip: true },
        },
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ id: caseId, decision: 'approved', patientId, assignmentVersion: newVersion });
    } catch (error) {
      next(error);
    }
  });

  /**
   * The patient asked us to stop. Recorded by hand, because a withdrawal arrives by
   * phone or by email rather than through the platform. It is not a decline: nothing
   * was decided on the merits, so onboardingDecision stays PENDING. Retention counts
   * from this moment either way (Privacy 6).
   */
  router.post('/portal/admin/intake/:caseId/withdraw', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertPlatformScope(req.context!);
      const caseId = caseIdSchema.parse(req.params.caseId);
      const input = withdrawSchema.parse(req.body);
      const record = await intakeRepo.findSubmissionById(caseId) as PlatformSubmissionRecord | null;
      if (!record) throw new HttpError(404, 'The requested record was not found.', 'NOT_FOUND');
      assertPending(record);
      if (record.assignmentVersion !== input.expectedVersion) {
        throw new HttpError(409, 'This intake changed. Refresh before recording the withdrawal.', 'VERSION_CONFLICT');
      }
      const newVersion = record.assignmentVersion + 1;
      await intakeRepo.withdrawSubmission({
        id: caseId,
        expectedAssignmentVersion: record.assignmentVersion,
        newAssignmentVersion: newVersion,
        onboardingNote: input.notes,
      });
      await identityRepo.appendAudit({
        organisationId: record.assignedOrganisationId,
        actorUid: scope.uid,
        actorRole: scope.role,
        event: 'eligibility.withdrawn',
        recordType: 'EligibilitySubmission',
        recordId: caseId,
        requestId: scope.requestId,
        sessionHashPrefix: scope.sessionHash.slice(0, 12),
        surface: 'admin',
        details: { notePresent: Boolean(input.notes) },
      });
      await queuePatientEnquiryClosureEmail({
        notificationRepo,
        identityRepo,
        organisationRepo,
        organisationId: record.assignedOrganisationId,
        submissionId: record.id,
        assignmentVersion: newVersion,
        email: record.email,
        firstName: record.firstName,
        variant: 'withdrawn',
      });
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ id: caseId, outcomeStatus: 'withdrawn', assignmentVersion: newVersion });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
