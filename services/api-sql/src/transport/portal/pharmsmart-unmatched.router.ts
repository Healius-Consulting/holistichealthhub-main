import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { PharmsmartUnmatchedService } from '../../application/identity/pharmsmart-unmatched.service.js';
import { SqlIdentityRepository } from '../../repositories/sql/identity.sql.js';
import { SqlOrganisationRepository } from '../../repositories/sql/organisation.sql.js';
import { requireCsrf } from '../../security/csrf.js';
import { assertPlatformScope } from '../../security/request-context.js';
import { requireStaff } from '../../security/require-staff.js';

/**
 * PharmSmart entries HHH couldn't match to a branch, for HHH admin to link (10 Dec 2026).
 *   GET  /portal/admin/pharmsmart/unmatched   entries from the last 90 days, grouped by pharmacy key
 *   POST /portal/admin/pharmsmart/link        { pharmacyKey, organisationId } saves the key on that branch
 */
function sqlService() {
  const identity = new SqlIdentityRepository();
  const organisations = new SqlOrganisationRepository();
  return new PharmsmartUnmatchedService({
    listRefusals: since => identity.listUnattachedAuditByEvent('auth.pharmsmart_sso_refused', since),
    listBranches: async () => (await organisations.listOrganisations()).map(branch => ({
      id: branch.id, name: branch.name, tradingName: branch.tradingName, gphcNumber: branch.gphcNumber, postcode: branch.postcode, odsCode: branch.odsCode ?? null,
    })),
    listLinkedKeys: () => organisations.listPharmsmartPharmacyKeys(),
    linkKey: (organisationId, key) => organisations.linkPharmsmartPharmacyKey(organisationId, key),
    audit: entry => identity.appendAudit(entry),
  });
}

const linkSchema = z.object({
  pharmacyKey: z.string().trim().min(1).max(200),
  organisationId: z.string().trim().regex(/^[0-9a-f-]{32,36}$/i),
}).strict();

export function createPharmsmartUnmatchedRouter(serviceFor: () => PharmsmartUnmatchedService = (() => {
  let service: PharmsmartUnmatchedService | null = null;
  return () => (service ??= sqlService());
})()): Router {
  const router = Router();

  router.get('/portal/admin/pharmsmart/unmatched', requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      assertPlatformScope(req.context!);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json({ entries: await serviceFor().list() });
    } catch (error) {
      next(error);
    }
  });

  router.post('/portal/admin/pharmsmart/link', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertPlatformScope(req.context!);
      const input = linkSchema.parse(req.body);
      const linked = await serviceFor().link(input, {
        uid: scope.uid,
        requestId: scope.requestId,
        sessionHashPrefix: scope.sessionHash.slice(0, 12),
        surface: scope.surface,
      });
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json(linked);
    } catch (error) {
      next(error);
    }
  });

  return router;
}
