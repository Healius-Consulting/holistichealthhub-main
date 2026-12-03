import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { ReferralLinkService } from '../../application/referrals/referral-link.service.js';
import { pharmacyRequestActions } from '../../application/pharmacy-onboarding/request-actions.js';
import { sqlClickupHooks } from '../../application/clickup/clickup-hooks.js';
import { sqlOnboardingEmails } from '../../application/pharmacy-onboarding/onboarding-emails.service.js';
import { readOnboardingContent } from '../../application/pharmacy-onboarding/onboarding-content.js';
import { safeDownloadName } from '../../application/pharmacy-onboarding/licence-file.js';
import { HttpError } from '../../domain/common/errors.js';
import { compactGphcNumber, publicOnboardingStatus, type PharmacyOnboardingRequestRecord } from '../../domain/pharmacy-onboarding/request.js';
import type { PartnerTermsAcceptanceRecord } from '../../domain/pharmacy-onboarding/terms.js';
import { StorageProvider } from '../../providers/storage/storage.provider.js';
import { SqlIdentityRepository } from '../../repositories/sql/identity.sql.js';
import { SqlPlatformContentRepository } from '../../repositories/sql/worldpay-application.sql.js';
import { ONBOARDING_HOLD_REASONS } from '../../domain/pharmacy-onboarding/content.js';
import { SqlOrganisationRepository } from '../../repositories/sql/organisation.sql.js';
import { SqlPharmacyOnboardingRepository } from '../../repositories/sql/pharmacy-onboarding.sql.js';
import { requireCsrf } from '../../security/csrf.js';
import { assertPlatformScope, assertTenantScope, type RequestContext } from '../../security/request-context.js';
import { acceptBranchPartnerTerms, branchOnboardingView } from '../../application/pharmacy-onboarding/branch-onboarding.js';
import { acceptanceTerms, partnerTermsState } from '../../application/pharmacy-onboarding/partner-terms.service.js';
import { afterTermsSigned } from '../../application/pharmacy-onboarding/partner-terms-signing.js';
import { SqlPartnerTermsRepository } from '../../repositories/sql/partner-terms.sql.js';
import { SqlNotificationRepository } from '../../repositories/sql/notification.sql.js';
import { branchPartnerTermsAcceptanceSchema } from '../../domain/pharmacy-onboarding/terms.js';
import { ipHash } from '../../security/session-utils.js';
import { requireStaff } from '../../security/require-staff.js';
import { rememberTermsSigned } from '../../security/terms-gate.js';
import { gateSigningState } from './partner-terms.router.js';
import { uuidParam } from './uuid-param.js';

const idSchema = uuidParam;
/** The branch's own copies of what it signed with the Curaleaf form. */
const documentKindSchema = z.enum(['curaleaf-account', 'cbpm-declaration']);
/** One of the fixed reasons; the pharmacy sees that reason's wording. */
const holdSchema = z.object({ reason: z.enum(ONBOARDING_HOLD_REASONS) });

/** What admin sees of a Partner Terms acceptance. The IP hash stays in the database. */
function termsView(row: PartnerTermsAcceptanceRecord) {
  return {
    termsVersion: row.termsVersion,
    signerName: row.signerName,
    signerRole: row.signerRole,
    signerRoleOther: row.signerRoleOther,
    signerEmail: row.signerEmail,
    signerGphcNumber: row.signerGphcNumber,
    registeredCompanyName: row.registeredCompanyName,
    acceptedAt: row.acceptedAt,
    source: row.source,
    nameMatchesPharmsmart: row.nameMatchesPharmsmart,
  };
}

function toView(
  record: PharmacyOnboardingRequestRecord,
  worldpaySubmittedAt: string | null = null,
  terms: PartnerTermsAcceptanceRecord[] = [],
) {
  return {
    id: record.id,
    status: publicOnboardingStatus(record.status),
    pharmacistName: record.pharmacistName,
    pharmacyName: record.pharmacyName,
    registeredCompanyName: record.registeredCompanyName,
    invoiceAddress: record.invoiceAddress,
    deliveryAddress: record.deliveryAddress,
    gphcNumber: record.gphcNumber,
    pharmacyEmail: record.pharmacyEmail,
    accountsEmail: record.accountsEmail,
    pharmacyPhone: record.pharmacyPhone,
    accountsPhone: record.accountsPhone,
    faxNumber: record.faxNumber,
    signatureName: record.signatureName,
    signedOn: record.signedOn,
    licenceFilename: record.licenceFilename,
    /** The CBPM declaration (ROK0337); all null on requests from before December 2026. */
    signerPosition: record.signerPosition ?? null,
    cbpmDeclaredAt: record.cbpmDeclaredAt ?? null,
    cbpmDeclarationRevision: record.cbpmDeclarationRevision ?? null,
    organisationId: record.organisationId,
    holdReason: record.holdReason,
    heldAt: record.heldAt,
    decidedAt: record.decidedAt,
    createdAt: record.createdAt,
    /** Only the date: the Worldpay form itself is emailed and never stored. */
    worldpaySubmittedAt,
    /** Newest first. Empty until the pharmacy accepts the Partner Terms. */
    termsAcceptances: terms.map(termsView),
  };
}

/** Latest Worldpay note per GPhC, matched the same compact way the form stores it. */
function worldpayDates(notes: Array<{ gphcNumber: string; submittedAt: string }>) {
  const latest = new Map<string, string>();
  for (const note of notes) {
    const key = compactGphcNumber(note.gphcNumber) ?? note.gphcNumber;
    const current = latest.get(key);
    if (!current || note.submittedAt > current) latest.set(key, note.submittedAt);
  }
  return (gphcNumber: string) => latest.get(compactGphcNumber(gphcNumber) ?? gphcNumber) ?? null;
}

export function createPortalPharmacyOnboardingRouter(): Router {
  const router = Router();
  const repo = new SqlPharmacyOnboardingRepository();
  const organisationRepo = new SqlOrganisationRepository();
  const identityRepo = new SqlIdentityRepository();
  const contentRepo = new SqlPlatformContentRepository();
  const emails = sqlOnboardingEmails();
  const storage = new StorageProvider();
  const termsRepo = new SqlPartnerTermsRepository();
  const notificationRepo = new SqlNotificationRepository();
  const termsState = () => partnerTermsState({ content: contentRepo, repo: termsRepo });
  const referralLinks = new ReferralLinkService(organisationRepo);

  router.get('/portal/admin/pharmacy-onboarding-requests', requireStaff('admin'), async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const [records, notes, acceptances] = await Promise.all([repo.list(), repo.listWorldpaySubmissions(), repo.listTermsAcceptances()]);
      const worldpayFor = worldpayDates(notes);
      const termsFor = (requestId: string) => acceptances.filter(row => row.onboardingRequestId === requestId);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json({
        records: records.map(record => toView(record, worldpayFor(record.gphcNumber), termsFor(record.id))),
        // Pharmacies already on the platform can send the Worldpay form too.
        worldpaySubmissions: notes.map(note => ({ gphcNumber: note.gphcNumber, submittedAt: note.submittedAt })),
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/portal/admin/pharmacy-onboarding-requests/:id/filled-form', requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      await sendFile(repo, storage, idSchema.parse(req.params.id), 'form', res);
    } catch (error) {
      next(error);
    }
  });

  router.get('/portal/admin/pharmacy-onboarding-requests/:id/cbpm-declaration', requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      await sendFile(repo, storage, idSchema.parse(req.params.id), 'cbpm-declaration', res);
    } catch (error) {
      next(error);
    }
  });

  router.get('/portal/admin/pharmacy-onboarding-requests/:id/licence', requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      await sendFile(repo, storage, idSchema.parse(req.params.id), 'licence', res);
    } catch (error) {
      next(error);
    }
  });

  const actionsFor = (context: RequestContext) => {
    const scope = assertPlatformScope(context);
    return {
      scope,
      actions: pharmacyRequestActions({
        repo,
        organisations: organisationRepo,
        referralLinks,
        revokeSessions: (organisationId, revokedAt) => identityRepo.revokeOrganisationSessions(organisationId, revokedAt, 'onboarding_on_hold'),
        emails,
        clickup: sqlClickupHooks(),
        audit: input => identityRepo.appendAudit({
          ...input,
          actorUid: scope.uid,
          actorRole: scope.role,
          requestId: scope.requestId,
          sessionHashPrefix: scope.sessionHash.slice(0, 12),
          surface: scope.surface,
        }),
      }),
    };
  };

  // POST /v1/portal/admin/pharmacy-onboarding-requests/:id/activate - pending only; creates the pharmacy and emails it
  router.post('/portal/admin/pharmacy-onboarding-requests/:id/activate', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scope, actions } = actionsFor(req.context!);
      const id = idSchema.parse(req.params.id);
      const result = await actions.activate({ id, actorUid: scope.uid });
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json({
        request: result.request ? toView(result.request, null, await repo.findTermsAcceptances(result.requestId)) : { id: result.requestId, status: 'activated', organisationId: result.organisation.id },
        organisation: result.organisation,
      });
    } catch (error) {
      next(error);
    }
  });

  // POST /v1/portal/admin/pharmacy-onboarding-requests/:id/hold - pending, or activated and not live; sets or changes the reason and emails it
  router.post('/portal/admin/pharmacy-onboarding-requests/:id/hold', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scope, actions } = actionsFor(req.context!);
      const id = idSchema.parse(req.params.id);
      const { reason } = holdSchema.parse(req.body);
      const held = await actions.hold({ id, reason, actorUid: scope.uid });
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json({ request: toView(held, null, await repo.findTermsAcceptances(held.id)) });
    } catch (error) {
      next(error);
    }
  });

  // POST /v1/portal/admin/pharmacy-onboarding-requests/:id/unhold - on hold only; back to pending or activated (branch to awaiting Curaleaf), no email
  router.post('/portal/admin/pharmacy-onboarding-requests/:id/unhold', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { actions } = actionsFor(req.context!);
      const id = idSchema.parse(req.params.id);
      const unheld = await actions.unhold({ id });
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json({ request: toView(unheld, null, await repo.findTermsAcceptances(unheld.id)) });
    } catch (error) {
      next(error);
    }
  });

  // The pharmacy's own Onboarding page (activated branches only: the portal exists from Activate).
  const branchFor = async (context: RequestContext) => {
    const scope = assertTenantScope(context);
    const organisation = await organisationRepo.findOrganisationById(scope.organisationId);
    if (!organisation) throw new HttpError(404, 'Pharmacy record not found.', 'NOT_FOUND');
    return { scope, organisation };
  };

  // GET /v1/portal/pharmacy/onboarding - where this branch is: Awaiting Curaleaf, Terms, Worldpay
  // Open at the Partner Terms gate: it gives the registered company name for the declaration.
  router.get('/portal/pharmacy/onboarding', requireStaff('pharmacy', { duringTermsGate: true }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { organisation } = await branchFor(req.context!);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json(await branchOnboardingView(repo, organisation, await termsState()));
    } catch (error) {
      next(error);
    }
  });

  // GET /v1/portal/pharmacy/onboarding/documents - the branch's Curaleaf account form and CBPM declaration
  router.get('/portal/pharmacy/onboarding/documents', requireStaff('pharmacy'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { organisation } = await branchFor(req.context!);
      const record = await repo.findByOrganisationId(organisation.id);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json({ documents: record ? branchDocuments(record) : [] });
    } catch (error) {
      next(error);
    }
  });

  // GET /v1/portal/pharmacy/onboarding/documents/:kind/file - one of them, for this branch only
  router.get('/portal/pharmacy/onboarding/documents/:kind/file', requireStaff('pharmacy'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const kind = documentKindSchema.parse(req.params.kind);
      const { organisation } = await branchFor(req.context!);
      const record = await repo.findByOrganisationId(organisation.id);
      if (!record) throw new HttpError(404, 'This pharmacy has no Curaleaf account form on Holistic Health Hub.', 'NOT_FOUND');
      await sendRequestFile(storage, record, kind === 'curaleaf-account' ? 'form' : 'cbpm-declaration', res);
    } catch (error) {
      next(error);
    }
  });

  // POST /v1/portal/pharmacy/onboarding/terms - the branch signs the current Partner Terms version (login prompt or Onboarding page)
  router.post('/portal/pharmacy/onboarding/terms', requireCsrf, requireStaff('pharmacy', { duringTermsGate: true }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scope, organisation } = await branchFor(req.context!);
      const input = branchPartnerTermsAcceptanceSchema.parse(req.body);
      const now = new Date();
      const gate = await gateSigningState({ content: contentRepo, terms: termsRepo }, organisation.id, scope, now);
      const { acceptance, created } = await acceptBranchPartnerTerms(
        { repo, terms: acceptanceTerms(await termsState()) },
        organisation,
        input,
        { ipHash: ipHash(req), now, signerUid: scope.uid, opened: gate.opened, heldBy: gate.heldBy },
      );
      if (acceptance.documentId && acceptance.privacyDocumentId) {
        rememberTermsSigned(organisation.id, acceptance.documentId, acceptance.privacyDocumentId);
      }
      if (created) {
        await identityRepo.appendAudit({
          organisationId: organisation.id,
          actorUid: scope.uid,
          actorRole: scope.role,
          event: 'partner_terms.accepted',
          recordType: 'PartnerTermsAcceptance',
          recordId: acceptance.id,
          requestId: scope.requestId,
          sessionHashPrefix: scope.sessionHash.slice(0, 12),
          surface: scope.surface,
          details: {
            termsVersion: acceptance.termsVersion,
            documentId: acceptance.documentId ?? null,
            privacyVersion: acceptance.privacyVersion ?? null,
            privacyDocumentId: acceptance.privacyDocumentId ?? null,
          },
        });
        await afterTermsSigned({ storage, terms: termsRepo, acceptances: repo, notifications: notificationRepo }, acceptance, {
          organisationId: organisation.id,
          onboardingRequestId: acceptance.onboardingRequestId,
          pharmacyName: organisation.name,
          gphcNumber: organisation.gphcNumber || null,
          pharmacyEmail: organisation.pharmacyEmail || organisation.mainContactEmail || null,
        });
        await sqlClickupHooks().termsAccepted({
          gphcNumber: organisation.gphcNumber,
          organisationId: organisation.id,
          onboardingRequestId: acceptance.onboardingRequestId,
          acceptedAt: acceptance.acceptedAt,
          version: acceptance.termsVersion,
          signerName: acceptance.signerName,
        });
      }
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(201).json({ acceptedAt: acceptance.acceptedAt, termsVersion: acceptance.termsVersion });
    } catch (error) {
      next(error);
    }
  });

  return router;
}

/** What the branch's Documents list shows. Storage paths stay on the server. */
function branchDocuments(record: PharmacyOnboardingRequestRecord) {
  return [
    { kind: 'curaleaf-account' as const, title: 'Curaleaf account form', available: Boolean(record.filledFormStoragePath), signedOn: record.signedOn || null },
    {
      kind: 'cbpm-declaration' as const,
      title: 'CBPM declaration',
      available: Boolean(record.cbpmDeclarationPath),
      declaredAt: record.cbpmDeclaredAt ?? null,
      revision: record.cbpmDeclarationRevision ?? null,
    },
  ];
}

type RequestFileKind = 'form' | 'licence' | 'cbpm-declaration';

async function sendFile(
  repo: SqlPharmacyOnboardingRepository,
  storage: StorageProvider,
  id: string,
  kind: RequestFileKind,
  res: Response,
) {
  const record = await repo.findById(id);
  if (!record) throw new HttpError(404, 'Pharmacy request not found.', 'NOT_FOUND');
  await sendRequestFile(storage, record, kind, res);
}

async function sendRequestFile(storage: StorageProvider, record: PharmacyOnboardingRequestRecord, kind: RequestFileKind, res: Response) {
  const storagePath = kind === 'form' ? record.filledFormStoragePath
    : kind === 'cbpm-declaration' ? record.cbpmDeclarationPath ?? ''
    : record.licenceStoragePath;
  // A request from before the declaration (or without a licence) has nothing to show.
  if (!storagePath) throw new HttpError(404, kind === 'cbpm-declaration' ? 'This request has no CBPM declaration: it was made before one was needed.' : 'File not found.', 'NOT_FOUND');
  const contentType = kind === 'licence' ? record.licenceContentType : 'application/pdf';
  const filename = kind === 'form'
    ? safeDownloadName(`curaleaf-account-${record.gphcNumber}.pdf`, 'curaleaf-account.pdf')
    : kind === 'cbpm-declaration'
      ? safeDownloadName(`cbpm-declaration-${record.gphcNumber}.pdf`, 'cbpm-declaration.pdf')
      : safeDownloadName(record.licenceFilename, 'controlled-drug-licence');
  const file = await storage.downloadFile(storagePath);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  res.status(200).send(file.bytes);
}
