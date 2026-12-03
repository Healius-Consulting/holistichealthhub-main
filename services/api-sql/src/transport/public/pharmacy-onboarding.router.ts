import { deleteDemoPharmacy, isDemoGphc } from '../../application/pharmacy-onboarding/demo-pharmacies.js';
import { openedInOrder } from '../../domain/pharmacy-onboarding/partner-terms.js';
import { SqlDemoPharmacyRepository } from '../../repositories/sql/demo-pharmacy.sql.js';
import { SqlPlatformContentRepository } from '../../repositories/sql/worldpay-application.sql.js';
import { Router, type Request, type Response, type NextFunction } from 'express';
import Busboy from 'busboy';
import { HttpError } from '../../domain/common/errors.js';
import {
  MAX_LICENCE_BYTES,
  pharmacyOnboardingFieldsSchema,
  publicOnboardingStatus,
} from '../../domain/pharmacy-onboarding/request.js';
import { pharmacyOnboardingDeferralSchema } from '../../domain/pharmacy-onboarding/deferral.js';
import { lookUpCompany } from '../../application/pharmacy-onboarding/companies-house.js';
import { publicCompanyLookupLimiter, publicCuraleafFormLimiter, publicPartnerTermsLimiter, publicPartnerTermsReadLimiter, publicPharmacyOnboardingDeferralLimiter } from '../../security/public-limits.js';
import { CBPM_DECLARATION } from '../../domain/pharmacy-onboarding/cbpm-declaration.js';
import { recordPharmacyOnboardingDeferral } from '../../application/pharmacy-onboarding/record-deferral.js';
import { SqlPharmacyOnboardingRepository } from '../../repositories/sql/pharmacy-onboarding.sql.js';
import { StorageProvider } from '../../providers/storage/storage.provider.js';
import { submitPharmacyOnboardingRequest } from '../../application/pharmacy-onboarding/submit-request.js';
import { sqlClickupHooks } from '../../application/clickup/clickup-hooks.js';
import { acceptPartnerTerms } from '../../application/pharmacy-onboarding/accept-terms.js';
import { pharmsmartTicketSecret } from '../../application/pharmacy-onboarding/onboarding-config.js';
import { acceptanceTerms, partnerTermsState } from '../../application/pharmacy-onboarding/partner-terms.service.js';
import { SqlPartnerTermsRepository } from '../../repositories/sql/partner-terms.sql.js';
import { SqlNotificationRepository } from '../../repositories/sql/notification.sql.js';
import { afterTermsSigned } from '../../application/pharmacy-onboarding/partner-terms-signing.js';
import { readOnboardingContent } from '../../application/pharmacy-onboarding/onboarding-content.js';
import { sqlOnboardingEmails } from '../../application/pharmacy-onboarding/onboarding-emails.service.js';
import { partnerTermsAcceptanceSchema } from '../../domain/pharmacy-onboarding/terms.js';
import { ipHash } from '../../security/session-utils.js';

type UploadedLicence = { filename: string; declaredType: string; bytes: Buffer };

/**
 * Cloud Functions reads the body before Express sees the stream, and leaves it on
 * `rawBody`. Piping the request hangs, so the submit button never finishes.
 */
function requestRawBody(req: Request) {
  const raw = (req as Request & { rawBody?: Buffer | Uint8Array }).rawBody;
  return raw ? Buffer.from(raw) : null;
}

function readMultipart(req: Request, contentType: string): Promise<{ fields: Record<string, string>; licence: UploadedLicence | null; tooLarge: boolean }> {
  return new Promise((resolve, reject) => {
    const busboy = Busboy({
      headers: { 'content-type': contentType },
      limits: { files: 1, fileSize: MAX_LICENCE_BYTES, fields: 20, fieldSize: 2_000 },
    });
    const fields: Record<string, string> = {};
    let licence: UploadedLicence | null = null;
    let tooLarge = false;
    busboy.on('field', (name, value) => { fields[name] = value; });
    busboy.on('file', (name, stream, info) => {
      if (name !== 'licence') {
        stream.resume();
        return;
      }
      const chunks: Buffer[] = [];
      stream.on('limit', () => { tooLarge = true; });
      stream.on('data', (chunk: Buffer) => chunks.push(chunk));
      stream.on('end', () => {
        licence = {
          filename: info.filename || 'controlled-drug-licence',
          declaredType: info.mimeType || 'application/octet-stream',
          bytes: Buffer.concat(chunks),
        };
      });
    });
    busboy.on('error', reject);
    busboy.on('finish', () => resolve({ fields, licence, tooLarge }));
    const raw = requestRawBody(req);
    if (raw) busboy.end(raw);
    else req.pipe(busboy);
  });
}

async function readSubmission(req: Request): Promise<{ fields: unknown; licence: UploadedLicence | null; tooLarge: boolean }> {
  const contentType = req.headers['content-type'] ?? '';
  if (contentType.includes('application/json')) {
    return { fields: req.body, licence: null, tooLarge: false };
  }
  if (contentType.includes('multipart/form-data')) return readMultipart(req, contentType);
  throw new HttpError(400, 'The form could not be read. Submit it again.', 'INVALID_INPUT');
}

export function createPublicPharmacyOnboardingRouter(): Router {
  const router = Router();
  const repo = new SqlPharmacyOnboardingRepository();
  const storage = new StorageProvider();
  const emails = sqlOnboardingEmails();
  const content = new SqlPlatformContentRepository();
  const demoRepo = new SqlDemoPharmacyRepository();
  const termsRepo = new SqlPartnerTermsRepository();
  const termsState = () => partnerTermsState({ content, repo: termsRepo });

  router.post('/public/pharmacy-onboarding-requests', publicCuraleafFormLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const submission = await readSubmission(req);
      if (submission.tooLarge) {
        throw new HttpError(400, 'The controlled drug licence must be 4 MB or smaller.', 'LICENCE_TOO_LARGE');
      }
      const fields = pharmacyOnboardingFieldsSchema.parse(submission.fields);
      // A demo pharmacy starts again: its previous run is wiped first (not on a retry of this same form).
      if (await isDemoGphc(content, fields.gphcNumber) && !(await repo.findByIdempotencyKey(fields.idempotencyKey))) {
        await deleteDemoPharmacy({ repo: demoRepo, content, storage }, fields.gphcNumber)
          .catch(error => console.warn('Demo pharmacy reset skipped', error instanceof Error ? error.message : 'unknown'));
      }
      const record = await submitPharmacyOnboardingRequest(repo, storage, {
        fields,
        licence: submission.licence && submission.licence.bytes.length > 0 ? submission.licence : null,
      });
      // The form makes a request, not an account. While the Partner Terms are on, the
      // Curaleaf application waits for them (next route); while they are off, it goes now.
      if (record.status === 'PENDING') {
        await sqlClickupHooks().requestSubmitted(record);
        if (!(await termsState()).on) {
          const demo = await isDemoGphc(content, record.gphcNumber);
          await emails.applicationReceived({ request: record, demo })
            .catch(error => console.error('Pharmacy onboarding application emails failed', error instanceof Error ? error.message : 'unknown'));
        }
      }
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(201).json({ id: record.id, status: publicOnboardingStatus(record.status) });
    } catch (error) {
      next(error);
    }
  });

  // POST /v1/public/pharmacy-onboarding-terms - the Partner Terms, accepted against the request
  router.post('/public/pharmacy-onboarding-terms', publicPartnerTermsLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = partnerTermsAcceptanceSchema.parse(req.body);
      const terms = acceptanceTerms(await termsState());
      // Both documents must have been opened against this application, Terms first.
      const opened = terms
        ? openedInOrder(await termsRepo.listOpens([terms.documentId, terms.privacyDocumentId], { onboardingRequestId: input.onboardingRequestId }), terms.documentId, terms.privacyDocumentId)
        : null;
      const { acceptance, request } = await acceptPartnerTerms({
        repo,
        emails,
        terms,
        ticketSecret: pharmsmartTicketSecret(),
        isDemo: gphc => isDemoGphc(content, gphc),
      }, input, { ipHash: ipHash(req), opened });
      await afterTermsSigned({ storage, terms: termsRepo, acceptances: repo, notifications: new SqlNotificationRepository() }, acceptance, {
        organisationId: null,
        onboardingRequestId: request.id,
        pharmacyName: request.pharmacyName,
        gphcNumber: request.gphcNumber,
        pharmacyEmail: request.pharmacyEmail,
      });
      await sqlClickupHooks().termsAccepted({
        gphcNumber: request.gphcNumber,
        onboardingRequestId: request.id,
        acceptedAt: acceptance.acceptedAt,
        version: acceptance.termsVersion,
        signerName: acceptance.signerName,
      });
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(201).json({ acceptedAt: acceptance.acceptedAt, termsVersion: acceptance.termsVersion });
    } catch (error) {
      next(error);
    }
  });

  // GET /v1/public/pharmacy-onboarding-company/:number - Companies House details for the
  // Curaleaf and Worldpay forms. Public register data only; nothing is stored.
  router.get('/public/pharmacy-onboarding-company/:number', publicCompanyLookupLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const company = await lookUpCompany(String(req.params.number ?? ''));
      res.setHeader('Cache-Control', 'private, no-store');
      res.json(company);
    } catch (error) {
      next(error);
    }
  });

  // GET /v1/public/pharmacy-onboarding/cbpm-declaration - Curaleaf's CBPM declaration
  // (ROK0337), shown in full on the Curaleaf form's "Check and sign". The same wording for
  // everyone; the form keeps no copy of its own.
  router.get('/public/pharmacy-onboarding/cbpm-declaration', publicPartnerTermsReadLimiter, (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(CBPM_DECLARATION);
  });

  // POST /v1/public/pharmacy-onboarding-deferrals - a PharmSmart visitor chose "Not yet"
  router.post('/public/pharmacy-onboarding-deferrals', publicPharmacyOnboardingDeferralLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const input = pharmacyOnboardingDeferralSchema.parse(req.body);
      const result = await recordPharmacyOnboardingDeferral(repo, input);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(201).json({ id: result.id });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
