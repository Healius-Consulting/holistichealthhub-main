import { Router, type NextFunction, type Request, type Response } from 'express';
import { patientLabels, recordPatientContact, recordScrCheck, type ContactLogDeps } from '../../application/patient-contact/contact-log.service.js';
import { HttpError } from '../../domain/common/errors.js';
import {
  contactInputSchema,
  patientContactCsv,
  scrAccessCsv,
  scrCheckInputSchema,
} from '../../domain/patient-contact/contact-log.js';
import type { ContactLogRepository } from '../../repositories/ports/contact-log.port.js';
import type { PlatformSubmissionRecord } from '../../repositories/ports/intake.port.js';
import type { OrganisationRecord } from '../../repositories/ports/organisation.port.js';
import { SqlContactLogRepository } from '../../repositories/sql/contact-log.sql.js';
import { SqlIdentityRepository } from '../../repositories/sql/identity.sql.js';
import { SqlIntakeRepository } from '../../repositories/sql/intake.sql.js';
import { SqlOrganisationRepository } from '../../repositories/sql/organisation.sql.js';
import { requireCsrf } from '../../security/csrf.js';
import { assertPlatformScope, type PlatformScope } from '../../security/request-context.js';
import { requireStaff } from '../../security/require-staff.js';
import { sqlIntakeCaseReference } from './intake-contracts.js';
import { uuidParam } from './uuid-param.js';

/**
 * Release B (brief v5): the logs the Partner Terms promise a pharmacy on request.
 *   GET  /portal/admin/intake/:caseId/contact-log             the case's pharmacy (and ODS code), SCR checks and contacts
 *   POST /portal/admin/intake/:caseId/contacts                log a call or email (5.3)
 *   POST /portal/admin/intake/:caseId/scr-checks              log a Summary Care Record check (2.3)
 *   GET  /portal/admin/organisations/:id/scr-access.csv       the pharmacy's SCR access log
 *   GET  /portal/admin/organisations/:id/patient-contacts.csv the pharmacy's contact log
 * HHH admin only. Admin sends an export to the pharmacy on request; nothing here is
 * shown in the pharmacy portal.
 */

export type ContactLogRouterDeps = {
  repo: ContactLogRepository;
  findSubmission(id: string): Promise<Pick<PlatformSubmissionRecord, 'id' | 'assignedOrganisationId' | 'submittedAt' | 'firstName' | 'surname' | 'dob'> | null>;
  findOrganisation(id: string): Promise<Pick<OrganisationRecord, 'id' | 'name' | 'odsCode'> | null>;
  staffName(uid: string): Promise<string | null>;
  audit(entry: { scope: PlatformScope; organisationId: string | null; event: string; recordType: string; recordId: string; details?: Record<string, unknown> }): Promise<void>;
  now?: () => Date;
};

function sqlDeps(): ContactLogRouterDeps {
  const intakeRepo = new SqlIntakeRepository();
  const organisationRepo = new SqlOrganisationRepository();
  const identityRepo = new SqlIdentityRepository();
  return {
    repo: new SqlContactLogRepository(),
    findSubmission: async id => await intakeRepo.findSubmissionById(id) as PlatformSubmissionRecord | null,
    findOrganisation: id => organisationRepo.findOrganisationById(id),
    staffName: async uid => (await identityRepo.findStaffUser(uid))?.displayName ?? null,
    audit: ({ scope, organisationId, event, recordType, recordId, details }) => identityRepo.appendAudit({
      ...(organisationId ? { organisationId } : {}),
      actorUid: scope.uid,
      actorRole: scope.role,
      event,
      recordType,
      recordId,
      requestId: scope.requestId,
      sessionHashPrefix: scope.sessionHash.slice(0, 12),
      surface: scope.surface,
      details: details ?? {},
    }),
  };
}

export function createContactLogRouter(depsFor: () => ContactLogRouterDeps = (() => {
  let deps: ContactLogRouterDeps | null = null;
  return () => (deps ??= sqlDeps());
})()): Router {
  const router = Router();
  const now = (deps: ContactLogRouterDeps) => deps.now?.() ?? new Date();

  const caseFor = async (req: Request) => {
    const scope = assertPlatformScope(req.context!);
    const deps = depsFor();
    const intake = await deps.findSubmission(uuidParam.parse(req.params.caseId));
    if (!intake) throw new HttpError(404, 'The requested record was not found.', 'NOT_FOUND');
    return { scope, deps, intake };
  };

  const staffFor = async (deps: ContactLogRouterDeps, scope: PlatformScope) => ({
    uid: scope.uid,
    name: (await deps.staffName(scope.uid).catch(() => null)) || scope.email || 'HHH staff',
  });

  router.get('/portal/admin/intake/:caseId/contact-log', requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { deps, intake } = await caseFor(req);
      const [organisation, scrChecks, contacts] = await Promise.all([
        intake.assignedOrganisationId ? deps.findOrganisation(intake.assignedOrganisationId) : null,
        deps.repo.listScrAccessForSubmission(intake.id),
        deps.repo.listContactsForSubmission(intake.id),
      ]);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json({
        organisation: organisation ? { id: organisation.id, name: organisation.name, odsCode: organisation.odsCode ?? null } : null,
        scrChecks,
        contacts,
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/portal/admin/intake/:caseId/contacts', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scope, deps, intake } = await caseFor(req);
      const input = contactInputSchema.parse(req.body);
      const contact = await recordPatientContact(deps, intake, await staffFor(deps, scope), input, now(deps));
      await deps.audit({ scope, organisationId: contact.organisationId, event: 'patient_contact.logged', recordType: 'EligibilitySubmission', recordId: intake.id, details: { channel: contact.channel, direction: contact.direction, outcome: contact.outcome } }).catch(() => undefined);
      res.status(201).json({ contact });
    } catch (error) {
      next(error);
    }
  });

  router.post('/portal/admin/intake/:caseId/scr-checks', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scope, deps, intake } = await caseFor(req);
      const input = scrCheckInputSchema.parse(req.body);
      const check = await recordScrCheck(deps as ContactLogDeps, intake, await staffFor(deps, scope), input, now(deps));
      await deps.audit({ scope, organisationId: check.organisationId, event: 'scr_access.logged', recordType: 'EligibilitySubmission', recordId: intake.id, details: { outcome: check.outcome, odsCode: check.odsCode } }).catch(() => undefined);
      res.status(201).json({ check });
    } catch (error) {
      next(error);
    }
  });

  const exportRoute = (kind: 'scr' | 'contacts') => async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertPlatformScope(req.context!);
      const deps = depsFor();
      const organisation = await deps.findOrganisation(uuidParam.parse(req.params.id));
      if (!organisation) throw new HttpError(404, 'Pharmacy record not found.', 'NOT_FOUND');
      const records = kind === 'scr'
        ? await deps.repo.listScrAccessForOrganisation(organisation.id)
        : await deps.repo.listContactsForOrganisation(organisation.id);
      const label = await patientLabels(records.map(record => record.eligibilitySubmissionId), deps.findSubmission, sqlIntakeCaseReference);
      const csv = kind === 'scr'
        ? scrAccessCsv(records as Awaited<ReturnType<ContactLogRepository['listScrAccessForOrganisation']>>, label)
        : patientContactCsv(records as Awaited<ReturnType<ContactLogRepository['listContactsForOrganisation']>>, label);
      await deps.audit({
        scope,
        organisationId: organisation.id,
        event: kind === 'scr' ? 'scr_access.exported' : 'patient_contact.exported',
        recordType: 'Organisation',
        recordId: organisation.id,
        details: { rows: records.length },
      }).catch(() => undefined);
      const day = now(deps).toISOString().slice(0, 10);
      const slug = organisation.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'pharmacy';
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${kind === 'scr' ? 'SCR-access-log' : 'Patient-contact-log'}-${slug}-${day}.csv"`);
      // A byte-order mark so Excel reads the names as UTF-8.
      res.status(200).send(`﻿${csv}`);
    } catch (error) {
      next(error);
    }
  };

  router.get('/portal/admin/organisations/:id/scr-access.csv', requireStaff('admin'), exportRoute('scr'));
  router.get('/portal/admin/organisations/:id/patient-contacts.csv', requireStaff('admin'), exportRoute('contacts'));

  return router;
}
