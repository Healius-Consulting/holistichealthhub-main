import { randomUUID } from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { partnerTermsState, type PartnerTermsStateDeps } from '../../application/pharmacy-onboarding/partner-terms.service.js';
import { HttpError } from '../../domain/common/errors.js';
import { sameUuid, uuidInput } from '../../domain/common/uuid.js';
import type { PartnerTermsRepository } from '../../repositories/ports/partner-terms.port.js';
import { StorageProvider } from '../../providers/storage/storage.provider.js';
import type { PharmacyOnboardingRequestRecord } from '../../domain/pharmacy-onboarding/request.js';
import type { PartnerTermsAcceptanceRecord } from '../../domain/pharmacy-onboarding/terms.js';
import { SqlPartnerTermsRepository } from '../../repositories/sql/partner-terms.sql.js';
import { SqlPharmacyOnboardingRepository } from '../../repositories/sql/pharmacy-onboarding.sql.js';
import { SqlPlatformContentRepository } from '../../repositories/sql/worldpay-application.sql.js';
import { publicPartnerTermsReadLimiter } from '../../security/public-limits.js';

export type PublicPartnerTermsDeps = PartnerTermsStateDeps & {
  repo: Pick<PartnerTermsRepository, 'findDocument' | 'insertOpen' | 'listOpens'>;
  requests: {
    findById(id: string): Promise<PharmacyOnboardingRequestRecord | null>;
    findTermsAcceptances(id: string): Promise<PartnerTermsAcceptanceRecord[]>;
  };
  storage: { downloadFile(path: string): Promise<{ bytes: Buffer }> };
};

function sqlDeps(): PublicPartnerTermsDeps {
  return {
    content: new SqlPlatformContentRepository(),
    repo: new SqlPartnerTermsRepository(),
    requests: new SqlPharmacyOnboardingRepository(),
    storage: new StorageProvider(),
  };
}

const requestQuery = z.object({ request: uuidInput, kind: z.enum(['terms', 'privacy']).default('terms') });

/**
 * Sign-up's view of the Partner Terms. There is no public Terms page: the file is only
 * served to a pharmacy mid sign-up, against its own pending onboarding request.
 *   GET /public/partner-terms                   whether sign-up must ask for them, and both versions
 *   GET /public/partner-terms/file?request=<id>&kind=terms|privacy
 *                                               the current Partner Terms or Privacy Notice PDF, for that
 *                                               pending request, logged as opened (Terms first)
 */
export function createPublicPartnerTermsRouter(depsFor: () => PublicPartnerTermsDeps = (() => {
  let deps: PublicPartnerTermsDeps | null = null;
  return () => (deps ??= sqlDeps());
})()): Router {
  const router = Router();

  router.get('/public/partner-terms', publicPartnerTermsReadLimiter, async (_req: Request, res: Response, next: NextFunction) => {
    try {
      const state = await partnerTermsState(depsFor());
      // Short cache: switching the Terms on reaches sign-up within a minute.
      res.setHeader('Cache-Control', 'public, max-age=60');
      res.status(200).json({
        required: state.on,
        version: state.on ? state.document!.version : null,
        privacyVersion: state.on ? state.privacy!.version : null,
      });
    } catch (error) {
      next(error);
    }
  });

  router.get('/public/partner-terms/file', publicPartnerTermsReadLimiter, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { request: requestId, kind } = requestQuery.parse(req.query);
      const deps = depsFor();
      const state = await partnerTermsState(deps);
      const request = await deps.requests.findById(requestId);
      // Only a pending request that still has to sign gets the file; everything else looks the same.
      const owes = state.on && request?.status === 'PENDING' && (await deps.requests.findTermsAcceptances(request.id)).length === 0;
      const document = kind === 'privacy' ? state.privacy : state.document;
      if (!owes || !request || !state.document || !document) throw new HttpError(404, 'The Partner Terms are not available here.', 'NOT_FOUND');
      if (kind === 'privacy') {
        const opens = await deps.repo.listOpens([state.document.id], { onboardingRequestId: request.id });
        if (!opens.some(open => sameUuid(open.documentId, state.document!.id))) {
          throw new HttpError(409, 'Open the Partner Terms first, then the Privacy Notice.', 'OPEN_TERMS_FIRST');
        }
      }
      await deps.repo.insertOpen({
        id: randomUUID(),
        documentId: document.id,
        kind: document.kind,
        organisationId: null,
        onboardingRequestId: request.id,
        uid: null,
        email: null,
        openedAt: new Date().toISOString(),
      });
      const file = await deps.storage.downloadFile(document.storagePath);
      const label = kind === 'privacy' ? 'Privacy-Notice' : 'Partner-Terms';
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${label}-${document.version.replace(/[^A-Za-z0-9._-]/g, '')}.pdf"`);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).send(file.bytes);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
