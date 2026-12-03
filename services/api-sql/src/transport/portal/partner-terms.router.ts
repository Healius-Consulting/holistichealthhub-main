import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { sqlClickupHooks, type ClickupHooks } from '../../application/clickup/clickup-hooks.js';
import { branchAcceptances, type BranchOnboardingRepo } from '../../application/pharmacy-onboarding/branch-onboarding.js';
import {
  claimGateHold,
  currentField,
  isLiveDocument,
  owesSignature,
  PARTNER_TERMS_SETTINGS_KEY,
  partnerTermsState,
  readPartnerTermsSettings,
  releaseGateHold,
  type PartnerTermsSettings,
  type PartnerTermsState,
} from '../../application/pharmacy-onboarding/partner-terms.service.js';
import { signedCopyFilename } from '../../application/pharmacy-onboarding/partner-terms-signing.js';
import { HttpError } from '../../domain/common/errors.js';
import { asUuid, sameUuid, uuidKey } from '../../domain/common/uuid.js';
import {
  documentKindLabel,
  heldByOther,
  MAX_PARTNER_TERMS_PDF_BYTES,
  openedInOrder,
  PARTNER_TERMS_DOCUMENT_KINDS,
  PROMPTED_BRANCH_STATUSES,
  type PartnerTermsDocumentRecord,
} from '../../domain/pharmacy-onboarding/partner-terms.js';
import { StorageProvider } from '../../providers/storage/storage.provider.js';
import type { PartnerTermsRepository } from '../../repositories/ports/partner-terms.port.js';
import type { PlatformContentRepository } from '../../repositories/ports/worldpay-application.port.js';
import type { OrganisationRecord } from '../../repositories/ports/organisation.port.js';
import type { PartnerTermsAcceptanceRecord } from '../../domain/pharmacy-onboarding/terms.js';
import { SqlIdentityRepository } from '../../repositories/sql/identity.sql.js';
import { SqlOrganisationRepository } from '../../repositories/sql/organisation.sql.js';
import { SqlPartnerTermsRepository } from '../../repositories/sql/partner-terms.sql.js';
import { SqlPharmacyOnboardingRepository } from '../../repositories/sql/pharmacy-onboarding.sql.js';
import { SqlPlatformContentRepository } from '../../repositories/sql/worldpay-application.sql.js';
import { requireCsrf } from '../../security/csrf.js';
import { assertPlatformScope, assertTenantScope, type PlatformScope, type RequestContext, type TenantScope } from '../../security/request-context.js';
import { requireStaff } from '../../security/require-staff.js';
import { uuidParam } from './uuid-param.js';

type Scope = TenantScope | PlatformScope;

export interface PartnerTermsRouterDeps {
  content: PlatformContentRepository;
  terms: PartnerTermsRepository;
  storage: { saveObject(path: string, bytes: Buffer, contentType: string): Promise<unknown>; downloadFile(path: string): Promise<{ bytes: Buffer }> };
  organisations: { listOrganisations(): Promise<OrganisationRecord[]>; findOrganisationById(id: string): Promise<OrganisationRecord | null> };
  acceptances: Pick<BranchOnboardingRepo, 'findByOrganisationId' | 'findTermsAcceptances' | 'findTermsAcceptancesForOrganisation'> & {
    listTermsAcceptances(limit?: number): Promise<PartnerTermsAcceptanceRecord[]>;
  };
  clickup: Pick<ClickupHooks, 'termsVersionPublished'>;
  /** The signed-in user's display name, for "[name] has these open at the moment". */
  staffName?(uid: string): Promise<string | null>;
  audit(entry: { scope: Scope; organisationId: string | null; event: string; recordType: string; recordId: string; details: Record<string, unknown> }): Promise<void>;
  now?: () => Date;
}

function sqlDeps(): PartnerTermsRouterDeps {
  const identityRepo = new SqlIdentityRepository();
  return {
    content: new SqlPlatformContentRepository(),
    terms: new SqlPartnerTermsRepository(),
    storage: new StorageProvider(),
    organisations: new SqlOrganisationRepository(),
    acceptances: new SqlPharmacyOnboardingRepository(),
    clickup: sqlClickupHooks(),
    staffName: async uid => (await identityRepo.findStaffUser(uid))?.displayName ?? null,
    audit: async ({ scope, organisationId, event, recordType, recordId, details }) => {
      await identityRepo.appendAudit({
        organisationId,
        actorUid: scope.uid,
        actorRole: scope.role,
        event,
        recordType,
        recordId,
        requestId: scope.requestId,
        sessionHashPrefix: scope.sessionHash.slice(0, 12),
        surface: scope.surface,
        details,
      });
    },
  };
}

const settingsBody = z.object({ enabled: z.boolean() });
const kindSchema = z.enum(PARTNER_TERMS_DOCUMENT_KINDS);
/** Admin uploads say which document; anything else (older admin builds) is the Partner Terms. */
const kindHeader = z.preprocess(value => (value === undefined || value === '' ? 'PARTNER_TERMS' : value), kindSchema);
const fileQuery = z.object({ kind: z.enum(['terms', 'privacy']).default('terms') });
const versionHeader = z.string().trim().min(1, 'Name the version, for example v1.0.').max(60);

function requestRawBody(req: Request) {
  const raw = (req as Request & { rawBody?: Buffer | Uint8Array }).rawBody;
  if (raw) return Buffer.from(raw);
  return Buffer.isBuffer(req.body) ? req.body : null;
}

function sendPdf(res: Response, bytes: Buffer, filename: string) {
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${filename.replace(/["\\\r\n]/g, '')}"`);
  res.status(200).send(bytes);
}

/** Every activated branch that can log in: the ones the login prompt asks. Test branches included. */
function promptedBranches(organisations: OrganisationRecord[]) {
  return organisations.filter(organisation => PROMPTED_BRANCH_STATUSES.has(organisation.status));
}

/**
 * Partner Terms and the Privacy Notice for pharmacy users, as uploaded, versioned PDFs
 * signed together at a login gate that cannot be skipped.
 * Admin:
 *   GET  /portal/admin/partner-terms                       switch, versions of both, per-pharmacy status for the current pair
 *   PUT  /portal/admin/partner-terms/documents             upload a draft (raw PDF; X-Filename, X-Version, X-Kind)
 *   POST /portal/admin/partner-terms/documents/:id/discard  set a draft aside so its version name can be reused
 *   GET  /portal/admin/partner-terms/documents/:id/file
 *   POST /portal/admin/partner-terms/documents/:id/publish
 *   POST /portal/admin/partner-terms/documents/:id/withdraw only while nobody has signed it
 *   PUT  /portal/admin/partner-terms/settings              { enabled } (needs both published)
 * Pharmacy (its own branch, from the session; all open while the branch owes a signature):
 *   GET  /portal/pharmacy/partner-terms/file?kind=terms|privacy  the current version, logged as opened by this user
 *   POST /portal/pharmacy/partner-terms/gate/hold          claim or refresh the gate for this session
 *   POST /portal/pharmacy/partner-terms/gate/release       let the next user in
 *   GET  /portal/pharmacy/partner-terms/history            versions this branch has signed
 *   GET  /portal/pharmacy/partner-terms/history/:id/file   a signed copy
 * Signing itself is POST /portal/pharmacy/onboarding/terms (pharmacy-onboarding.router.ts).
 */
export function createPortalPartnerTermsRouter(depsFor: (context: RequestContext) => PartnerTermsRouterDeps = (() => {
  let deps: PartnerTermsRouterDeps | null = null;
  return () => (deps ??= sqlDeps());
})()): Router {
  const router = Router();
  const now = (deps: PartnerTermsRouterDeps) => deps.now?.() ?? new Date();

  const adminView = async (deps: PartnerTermsRouterDeps) => {
    const [settings, documents] = await Promise.all([readPartnerTermsSettings(deps.content), deps.terms.listDocuments()]);
    const current = documents.find(document => document.kind === 'PARTNER_TERMS' && sameUuid(document.id, settings.currentDocumentId) && isLiveDocument(document)) ?? null;
    const currentPrivacy = documents.find(document => document.kind === 'PRIVACY_NOTICE' && sameUuid(document.id, settings.currentPrivacyDocumentId) && isLiveDocument(document)) ?? null;
    const acceptances = await deps.acceptances.listTermsAcceptances(2000);
    let pharmacies: Array<Record<string, unknown>> = [];
    if (current && currentPrivacy) {
      const [organisations, gates] = await Promise.all([
        deps.organisations.listOrganisations(),
        deps.terms.listGates(current.id, currentPrivacy.id),
      ]);
      const gateFor = new Map(gates.map(gate => [uuidKey(gate.organisationId), gate]));
      const signedFor = new Map(acceptances
        .filter(row => sameUuid(row.documentId, current.id) && sameUuid(row.privacyDocumentId, currentPrivacy.id) && row.organisationId)
        .map(row => [uuidKey(row.organisationId!), row]));
      const at = now(deps);
      pharmacies = promptedBranches(organisations).map(organisation => {
        const gate = gateFor.get(uuidKey(organisation.id)) ?? null;
        const signed = signedFor.get(uuidKey(organisation.id)) ?? null;
        const holding = gate && !signed && heldByOther(gate, '', at);
        return {
          organisationId: organisation.id,
          name: organisation.name,
          gphcNumber: organisation.gphcNumber,
          test: organisation.classification ? organisation.classification !== 'STANDARD' : /^TRAINING-/i.test(organisation.gphcNumber),
          status: signed ? 'signed' : holding ? 'open' : gate?.firstViewedAt ? 'viewed' : 'not_seen',
          signedAt: signed?.acceptedAt ?? null,
          signerName: signed?.signerName ?? null,
          termsVersion: signed?.termsVersion ?? null,
          privacyVersion: signed?.privacyVersion ?? null,
          firstViewedAt: gate?.firstViewedAt ?? null,
          holderName: holding ? gate!.holderName : null,
          reminderSentAt: gate?.reminderSentAt ?? null,
        };
      });
    }
    const signedDocuments = new Set(acceptances
      .flatMap(row => [row.documentId, row.privacyDocumentId])
      .filter((id): id is string => Boolean(id))
      .map(uuidKey));
    return {
      settings,
      currentDocumentId: current?.id ?? null,
      currentPrivacyDocumentId: currentPrivacy?.id ?? null,
      documents: documents.map(document => ({ ...document, storagePath: undefined, signed: signedDocuments.has(uuidKey(document.id)) })),
      pharmacies,
    };
  };

  const queuePublishedComments = async (deps: PartnerTermsRouterDeps, document: PartnerTermsDocumentRecord) => {
    const organisations = promptedBranches(await deps.organisations.listOrganisations());
    const version = document.kind === 'PRIVACY_NOTICE' ? `Privacy Notice ${document.version}` : document.version;
    for (const organisation of organisations) {
      await deps.clickup.termsVersionPublished({ organisation, version, documentId: document.id });
    }
  };

  // ---- Admin ---------------------------------------------------------------

  router.get('/portal/admin/partner-terms', requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      assertPlatformScope(req.context!);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json(await adminView(depsFor(req.context!)));
    } catch (error) {
      next(error);
    }
  });

  router.put(
    '/portal/admin/partner-terms/documents',
    requireCsrf,
    requireStaff('admin'),
    express.raw({ type: 'application/pdf', limit: MAX_PARTNER_TERMS_PDF_BYTES }),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const scope = assertPlatformScope(req.context!);
        const deps = depsFor(req.context!);
        const kind = kindHeader.parse(req.headers['x-kind']);
        const version = versionHeader.parse(decodeURIComponent(String(req.headers['x-version'] ?? '')));
        const bytes = requestRawBody(req);
        if (!bytes || bytes.length === 0) throw new HttpError(400, 'Choose a PDF to upload.', 'INVALID_INPUT');
        if (bytes.length > MAX_PARTNER_TERMS_PDF_BYTES) throw new HttpError(413, 'The PDF must be 10 MB or smaller.', 'FILE_TOO_LARGE');
        if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw new HttpError(400, 'That file is not a PDF.', 'INVALID_FILE');
        const existing = await deps.terms.listDocuments();
        if (existing.some(document => document.kind === kind && document.version.toLowerCase() === version.toLowerCase() && !document.withdrawnAt)) {
          throw new HttpError(409, `There is already a ${documentKindLabel(kind)} version called ${version}. Use a new name.`, 'VERSION_EXISTS');
        }
        const fallbackName = kind === 'PRIVACY_NOTICE' ? 'Privacy-Notice.pdf' : 'Partner-Terms.pdf';
        const rawName = String(req.headers['x-filename'] ?? fallbackName);
        const filename = decodeURIComponent(rawName).replace(/[^A-Za-z0-9 ._&'-]/g, '').slice(0, 120).replace(/\.pdf$/i, '') + '.pdf';
        const id = randomUUID();
        const uploadedAt = now(deps).toISOString();
        const folder = kind === 'PRIVACY_NOTICE' ? 'privacy-notice' : 'partner-terms';
        const storagePath = `${folder}/${uploadedAt.replace(/[^0-9]/g, '')}-${id}.pdf`;
        await deps.storage.saveObject(storagePath, bytes, 'application/pdf');
        await deps.terms.insertDocument({
          id, kind, version, storagePath, filename, sizeBytes: bytes.length, uploadedAt, uploadedByUid: scope.uid,
          publishedAt: null, publishedByUid: null, withdrawnAt: null, withdrawnByUid: null,
        });
        await deps.audit({ scope, organisationId: null, event: 'partner_terms.uploaded', recordType: 'PartnerTermsDocument', recordId: id, details: { kind, version } }).catch(() => undefined);
        res.setHeader('Cache-Control', 'private, no-store');
        res.status(201).json(await adminView(deps));
      } catch (error) {
        next(error);
      }
    },
  );

  router.get('/portal/admin/partner-terms/documents/:id/file', requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      assertPlatformScope(req.context!);
      const deps = depsFor(req.context!);
      const document = await deps.terms.findDocument(uuidParam.parse(req.params.id));
      if (!document) throw new HttpError(404, 'That version could not be found.', 'NOT_FOUND');
      const file = await deps.storage.downloadFile(document.storagePath);
      sendPdf(res, file.bytes, document.filename);
    } catch (error) {
      next(error);
    }
  });

  router.post('/portal/admin/partner-terms/documents/:id/publish', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertPlatformScope(req.context!);
      const deps = depsFor(req.context!);
      const document = await deps.terms.findDocument(uuidParam.parse(req.params.id));
      if (!document) throw new HttpError(404, 'That version could not be found.', 'NOT_FOUND');
      if (document.withdrawnAt) throw new HttpError(409, 'A withdrawn version cannot be published again. Upload it as a new version.', 'VERSION_WITHDRAWN');
      if (document.publishedAt) throw new HttpError(409, 'This version is already published.', 'ALREADY_PUBLISHED');
      const at = now(deps).toISOString();
      await deps.terms.publishDocument(document.id, at, scope.uid);
      const settings = await readPartnerTermsSettings(deps.content);
      const next: PartnerTermsSettings = { ...settings, [currentField(document.kind)]: asUuid(document.id) };
      await deps.content.write(PARTNER_TERMS_SETTINGS_KEY, next, scope.uid);
      await deps.audit({ scope, organisationId: null, event: 'partner_terms.published', recordType: 'PartnerTermsDocument', recordId: document.id, details: { kind: document.kind, version: document.version, enabled: next.enabled } }).catch(() => undefined);
      if (next.enabled) await queuePublishedComments(deps, document);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json(await adminView(deps));
    } catch (error) {
      next(error);
    }
  });

  // A draft Shay has reviewed and wants to replace: it is set aside (kept, marked
  // withdrawn) so the corrected file can be uploaded under the same version name.
  router.post('/portal/admin/partner-terms/documents/:id/discard', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertPlatformScope(req.context!);
      const deps = depsFor(req.context!);
      const document = await deps.terms.findDocument(uuidParam.parse(req.params.id));
      if (!document) throw new HttpError(404, 'That version could not be found.', 'NOT_FOUND');
      if (document.publishedAt || document.withdrawnAt) throw new HttpError(409, 'Only a draft can be discarded. Withdraw a published version instead.', 'NOT_A_DRAFT');
      await deps.terms.withdrawDocument(document.id, now(deps).toISOString(), scope.uid);
      await deps.audit({ scope, organisationId: null, event: 'partner_terms.draft_discarded', recordType: 'PartnerTermsDocument', recordId: document.id, details: { kind: document.kind, version: document.version } }).catch(() => undefined);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json(await adminView(deps));
    } catch (error) {
      next(error);
    }
  });

  router.post('/portal/admin/partner-terms/documents/:id/withdraw', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertPlatformScope(req.context!);
      const deps = depsFor(req.context!);
      const document = await deps.terms.findDocument(uuidParam.parse(req.params.id));
      if (!document) throw new HttpError(404, 'That version could not be found.', 'NOT_FOUND');
      if (!document.publishedAt || document.withdrawnAt) throw new HttpError(409, 'Only a published version can be withdrawn.', 'NOT_PUBLISHED');
      if (await deps.terms.hasAcceptances(document.id)) {
        throw new HttpError(409, 'A pharmacy has already signed this version, so it can no longer be withdrawn. Publish a corrected version instead.', 'VERSION_SIGNED');
      }
      const at = now(deps).toISOString();
      await deps.terms.withdrawDocument(document.id, at, scope.uid);
      const settings = await readPartnerTermsSettings(deps.content);
      const field = currentField(document.kind);
      if (sameUuid(settings[field], document.id)) {
        // Back to the latest published version of the same kind still standing, or none.
        const previous = (await deps.terms.listDocuments())
          .filter(row => row.kind === document.kind && !sameUuid(row.id, document.id) && isLiveDocument(row))
          .sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))[0] ?? null;
        await deps.content.write(PARTNER_TERMS_SETTINGS_KEY, { ...settings, [field]: previous ? asUuid(previous.id) : null }, scope.uid);
      }
      await deps.audit({ scope, organisationId: null, event: 'partner_terms.withdrawn', recordType: 'PartnerTermsDocument', recordId: document.id, details: { kind: document.kind, version: document.version } }).catch(() => undefined);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json(await adminView(deps));
    } catch (error) {
      next(error);
    }
  });

  router.put('/portal/admin/partner-terms/settings', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertPlatformScope(req.context!);
      const deps = depsFor(req.context!);
      const { enabled } = settingsBody.parse(req.body);
      const settings = await readPartnerTermsSettings(deps.content);
      const state = await partnerTermsState({ content: deps.content, repo: deps.terms });
      if (enabled && !state.document) {
        throw new HttpError(409, 'Publish a version of the Partner Terms before switching them on.', 'NO_PUBLISHED_VERSION');
      }
      if (enabled && !state.privacy) {
        throw new HttpError(409, 'Publish a version of the Privacy Notice before switching the Partner Terms on.', 'NO_PUBLISHED_VERSION');
      }
      await deps.content.write(PARTNER_TERMS_SETTINGS_KEY, { ...settings, enabled }, scope.uid);
      await deps.audit({ scope, organisationId: null, event: 'partner_terms.switched', recordType: 'PlatformContent', recordId: PARTNER_TERMS_SETTINGS_KEY, details: { enabled } }).catch(() => undefined);
      if (enabled && !settings.enabled && state.document) await queuePublishedComments(deps, state.document);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json(await adminView(deps));
    } catch (error) {
      next(error);
    }
  });

  // ---- Pharmacy ------------------------------------------------------------

  const branchFor = async (req: Request) => {
    const scope = assertTenantScope(req.context!);
    const deps = depsFor(req.context!);
    const organisation = await deps.organisations.findOrganisationById(scope.organisationId);
    if (!organisation) throw new HttpError(404, 'Pharmacy record not found.', 'NOT_FOUND');
    return { scope, deps, organisation };
  };

  /** The current pair, only while this branch still owes it a signature. */
  const owedPair = async (deps: PartnerTermsRouterDeps, organisation: OrganisationRecord): Promise<{ state: PartnerTermsState; terms: PartnerTermsDocumentRecord; privacy: PartnerTermsDocumentRecord } | null> => {
    const state = await partnerTermsState({ content: deps.content, repo: deps.terms });
    if (!state.document || !state.privacy) return null;
    const acceptances = await branchAcceptances(deps.acceptances, organisation);
    if (!owesSignature(state, organisation, acceptances)) return null;
    return { state, terms: state.document, privacy: state.privacy };
  };

  const pairKey = (organisationId: string, owed: { terms: PartnerTermsDocumentRecord; privacy: PartnerTermsDocumentRecord }) => ({
    organisationId,
    termsDocumentId: owed.terms.id,
    privacyDocumentId: owed.privacy.id,
  });

  // The file is served to read and sign (logged as opened by this user), and to re-read
  // after signing from the Onboarding page and the footer (not logged).
  router.get('/portal/pharmacy/partner-terms/file', requireStaff('pharmacy', { duringTermsGate: true }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scope, deps, organisation } = await branchFor(req);
      const { kind } = fileQuery.parse(req.query);
      const state = await partnerTermsState({ content: deps.content, repo: deps.terms });
      const document = kind === 'privacy' ? state.privacy : state.document;
      if (!state.on || !document) throw new HttpError(404, 'This document is not available at the moment.', 'NOT_FOUND');
      const owed = await owedPair(deps, organisation);
      if (owed) {
        const opens = await deps.terms.listOpens([owed.terms.id, owed.privacy.id], { uid: scope.uid });
        if (kind === 'privacy' && !opens.some(open => sameUuid(open.documentId, owed.terms.id))) {
          throw new HttpError(409, 'Open the Partner Terms first, then the Privacy Notice.', 'OPEN_TERMS_FIRST');
        }
        await deps.terms.insertOpen({
          id: randomUUID(),
          documentId: document.id,
          kind: document.kind,
          organisationId: organisation.id,
          onboardingRequestId: null,
          uid: scope.uid,
          email: scope.email,
          openedAt: now(deps).toISOString(),
        });
        await deps.audit({ scope, organisationId: organisation.id, event: 'partner_terms.opened', recordType: 'PartnerTermsDocument', recordId: document.id, details: { kind: document.kind, version: document.version } }).catch(() => undefined);
      }
      const label = document.kind === 'PRIVACY_NOTICE' ? 'Privacy-Notice' : 'Partner-Terms';
      sendPdf(res, (await deps.storage.downloadFile(document.storagePath)).bytes, `${label}-${document.version}.pdf`);
    } catch (error) {
      next(error);
    }
  });

  const gateStatus = async (deps: PartnerTermsRouterDeps, uid: string, owed: { terms: PartnerTermsDocumentRecord; privacy: PartnerTermsDocumentRecord }) => {
    const opens = await deps.terms.listOpens([owed.terms.id, owed.privacy.id], { uid });
    const ordered = openedInOrder(opens, owed.terms.id, owed.privacy.id);
    return {
      termsOpened: opens.some(open => sameUuid(open.documentId, owed.terms.id)),
      privacyOpened: Boolean(ordered),
    };
  };

  router.post('/portal/pharmacy/partner-terms/gate/hold', requireCsrf, requireStaff('pharmacy', { duringTermsGate: true }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scope, deps, organisation } = await branchFor(req);
      const owed = await owedPair(deps, organisation);
      res.setHeader('Cache-Control', 'private, no-store');
      if (!owed) {
        res.status(200).json({ owed: false });
        return;
      }
      const name = (await deps.staffName?.(scope.uid).catch(() => null)) || scope.email || 'A colleague';
      const result = await claimGateHold(deps.terms, pairKey(organisation.id, owed), { uid: scope.uid, email: scope.email, name, sessionHash: scope.sessionHash }, now(deps));
      if (result.newlyHeld) {
        await deps.audit({ scope, organisationId: organisation.id, event: 'partner_terms.viewed', recordType: 'PartnerTermsDocument', recordId: owed.terms.id, details: { version: owed.terms.version, privacyVersion: owed.privacy.version } }).catch(() => undefined);
      }
      res.status(200).json({
        owed: true,
        held: result.held,
        holderName: result.holderName,
        ...(result.held ? await gateStatus(deps, scope.uid, owed) : { termsOpened: false, privacyOpened: false }),
      });
    } catch (error) {
      next(error);
    }
  });

  router.post('/portal/pharmacy/partner-terms/gate/release', requireCsrf, requireStaff('pharmacy', { duringTermsGate: true }), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scope, deps, organisation } = await branchFor(req);
      const owed = await owedPair(deps, organisation);
      if (owed) await releaseGateHold(deps.terms, pairKey(organisation.id, owed), scope.sessionHash);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  router.get('/portal/pharmacy/partner-terms/history', requireStaff('pharmacy'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { deps, organisation } = await branchFor(req);
      const rows = (await branchAcceptances(deps.acceptances, organisation)).filter(row => row.documentId);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json({
        signed: rows.map(row => ({
          id: row.id,
          version: row.termsVersion,
          privacyVersion: row.privacyVersion ?? null,
          signerName: row.signerName,
          signedAt: row.acceptedAt,
          hasCopy: Boolean(row.signedCopyPath),
        })),
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/portal/pharmacy/partner-terms/history/:id/file', requireStaff('pharmacy'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { deps, organisation } = await branchFor(req);
      const id = uuidParam.parse(req.params.id);
      const row = (await branchAcceptances(deps.acceptances, organisation)).find(item => sameUuid(item.id, id));
      if (!row?.signedCopyPath) throw new HttpError(404, 'That signed copy could not be found.', 'NOT_FOUND');
      const file = await deps.storage.downloadFile(row.signedCopyPath);
      sendPdf(res, file.bytes, signedCopyFilename(row.termsVersion, organisation.name));
    } catch (error) {
      next(error);
    }
  });

  return router;
}

/** The current pair's opens by this user, in order, for signing (pharmacy-onboarding.router.ts). */
export async function gateSigningState(
  deps: { content: PartnerTermsRouterDeps['content']; terms: PartnerTermsRepository },
  organisationId: string,
  scope: { uid: string; sessionHash: string },
  now: Date,
) {
  const state = await partnerTermsState({ content: deps.content, repo: deps.terms });
  if (!state.document || !state.privacy) return { opened: null, heldBy: null };
  const [opens, gate] = await Promise.all([
    deps.terms.listOpens([state.document.id, state.privacy.id], { uid: scope.uid }),
    deps.terms.findGate(organisationId, state.document.id, state.privacy.id),
  ]);
  return {
    opened: openedInOrder(opens, state.document.id, state.privacy.id),
    heldBy: gate && heldByOther(gate, scope.sessionHash, now) ? gate.holderName || 'A colleague' : null,
  };
}

/** Releases this session's hold on log out (auth.router.ts). Never throws. */
export async function releaseHoldOnLogout(
  deps: { content: PartnerTermsRouterDeps['content']; terms: PartnerTermsRepository },
  organisationId: string,
  sessionHash: string,
) {
  try {
    const state = await partnerTermsState({ content: deps.content, repo: deps.terms });
    if (!state.document || !state.privacy) return;
    await releaseGateHold(deps.terms, { organisationId, termsDocumentId: state.document.id, privacyDocumentId: state.privacy.id }, sessionHash);
  } catch {
    // The hold lapses on its own after five minutes.
  }
}
