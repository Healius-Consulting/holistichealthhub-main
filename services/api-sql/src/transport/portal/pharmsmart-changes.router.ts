import { Router, type NextFunction, type Request, type Response } from 'express';
import { PharmsmartChangesService, type PharmsmartChangeActor } from '../../application/organisation/pharmsmart-changes.service.js';
import { SqlDirectoryRepository } from '../../repositories/sql/directory.sql.js';
import { SqlIdentityRepository } from '../../repositories/sql/identity.sql.js';
import { SqlOrganisationRepository } from '../../repositories/sql/organisation.sql.js';
import { SqlPharmsmartChangesRepository } from '../../repositories/sql/pharmsmart-changes.sql.js';
import type { OrganisationRecord } from '../../repositories/ports/organisation.port.js';
import { requireCsrf } from '../../security/csrf.js';
import { assertPlatformScope, assertTenantScope, type PlatformScope, type TenantScope } from '../../security/request-context.js';
import { requireStaff } from '../../security/require-staff.js';
import { toPortalOrganisation } from './pharmacy-contracts.js';
import { uuidParam } from './uuid-param.js';

/**
 * What PharmSmart's SSO payload says about a branch, waiting for a decision (Dec 2026).
 * The branch's own staff and HHH admin both accept or reject; only admin undoes.
 *
 * Pharmacy (own branch only):
 *   GET  /portal/organisation/pharmsmart-changes                         pending changes
 *   POST /portal/organisation/pharmsmart-changes/accept-all
 *   POST /portal/organisation/pharmsmart-changes/:changeId/accept
 *   POST /portal/organisation/pharmsmart-changes/:changeId/reject
 *
 * HHH admin:
 *   GET  /portal/admin/organisations/:id/pharmsmart-changes              pending and recent decisions
 *   POST /portal/admin/organisations/:id/pharmsmart-changes/accept-all
 *   POST /portal/admin/organisations/:id/pharmsmart-changes/:changeId/accept
 *   POST /portal/admin/organisations/:id/pharmsmart-changes/:changeId/reject
 *   POST /portal/admin/organisations/:id/pharmsmart-changes/:changeId/reverse   undo an accept, reopen a reject
 */

export type PharmsmartChangesRouterDeps = {
  service: PharmsmartChangesService;
  findOrganisation(id: string): Promise<OrganisationRecord | null>;
};

function sqlDeps(): PharmsmartChangesRouterDeps {
  const identityRepo = new SqlIdentityRepository();
  const organisations = new SqlOrganisationRepository();
  return {
    service: new PharmsmartChangesService({
      changes: new SqlPharmsmartChangesRepository(),
      organisations,
      directory: new SqlDirectoryRepository(),
      audit: entry => identityRepo.appendAudit(entry),
    }),
    findOrganisation: id => organisations.findOrganisationById(id),
  };
}

function actorFor(scope: TenantScope): PharmsmartChangeActor;
function actorFor(scope: PlatformScope): PharmsmartChangeActor & { role: 'HHH_ADMIN' };
function actorFor(scope: TenantScope | PlatformScope): PharmsmartChangeActor {
  return {
    uid: scope.uid,
    role: scope.role,
    requestId: scope.requestId,
    sessionHashPrefix: scope.sessionHash.slice(0, 12),
    surface: scope.surface,
  };
}

const decisionFor = (path: string): 'accept' | 'reject' => (path.endsWith('/accept') ? 'accept' : 'reject');

export function createPharmsmartChangesRouter(depsFor: () => PharmsmartChangesRouterDeps = (() => {
  let deps: PharmsmartChangesRouterDeps | null = null;
  return () => (deps ??= sqlDeps());
})()): Router {
  const router = Router();
  const serviceFor = () => depsFor().service;
  /** The branch as the portal holds it, after a decision changed it. */
  const organisationView = async (organisationId: string) => {
    const organisation = await depsFor().findOrganisation(organisationId);
    return organisation ? toPortalOrganisation(organisation) : null;
  };

  const send = (res: Response, body: unknown) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).json(body);
  };

  /* ── Pharmacy ─────────────────────────────────────────────────────────── */

  router.get('/portal/organisation/pharmsmart-changes', requireStaff('pharmacy'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      send(res, { changes: await serviceFor().listPending(scope.organisationId) });
    } catch (error) {
      next(error);
    }
  });

  router.post('/portal/organisation/pharmsmart-changes/accept-all', requireCsrf, requireStaff('pharmacy'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const service = serviceFor();
      const result = await service.acceptAll(scope.organisationId, actorFor(scope));
      send(res, { ...result, changes: await service.listPending(scope.organisationId), organisation: await organisationView(scope.organisationId) });
    } catch (error) {
      next(error);
    }
  });

  for (const path of ['/portal/organisation/pharmsmart-changes/:changeId/accept', '/portal/organisation/pharmsmart-changes/:changeId/reject']) {
    router.post(path, requireCsrf, requireStaff('pharmacy'), async (req: Request, res: Response, next: NextFunction) => {
      try {
        const scope = assertTenantScope(req.context!);
        const service = serviceFor();
        const change = await service.decide(scope.organisationId, uuidParam.parse(req.params.changeId), decisionFor(path), actorFor(scope));
        send(res, { change, changes: await service.listPending(scope.organisationId), organisation: await organisationView(scope.organisationId) });
      } catch (error) {
        next(error);
      }
    });
  }

  /* ── HHH admin ────────────────────────────────────────────────────────── */

  const adminOrganisation = (req: Request) => {
    const scope = assertPlatformScope(req.context!);
    const organisationId = uuidParam.parse(req.params.id);
    return { scope, organisationId };
  };

  router.get('/portal/admin/organisations/:id/pharmsmart-changes', requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { organisationId } = adminOrganisation(req);
      send(res, await serviceFor().listForAdmin(organisationId));
    } catch (error) {
      next(error);
    }
  });

  router.post('/portal/admin/organisations/:id/pharmsmart-changes/accept-all', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scope, organisationId } = adminOrganisation(req);
      const service = serviceFor();
      const result = await service.acceptAll(organisationId, actorFor(scope));
      send(res, { ...result, ...(await service.listForAdmin(organisationId)), organisation: await organisationView(organisationId) });
    } catch (error) {
      next(error);
    }
  });

  for (const path of ['/portal/admin/organisations/:id/pharmsmart-changes/:changeId/accept', '/portal/admin/organisations/:id/pharmsmart-changes/:changeId/reject']) {
    router.post(path, requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
      try {
        const { scope, organisationId } = adminOrganisation(req);
        const service = serviceFor();
        const change = await service.decide(organisationId, uuidParam.parse(req.params.changeId), decisionFor(path), actorFor(scope));
        send(res, { change, ...(await service.listForAdmin(organisationId)), organisation: await organisationView(organisationId) });
      } catch (error) {
        next(error);
      }
    });
  }

  router.post('/portal/admin/organisations/:id/pharmsmart-changes/:changeId/reverse', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scope, organisationId } = adminOrganisation(req);
      const service = serviceFor();
      const change = await service.reverse(organisationId, uuidParam.parse(req.params.changeId), actorFor(scope));
      send(res, { change, ...(await service.listForAdmin(organisationId)), organisation: await organisationView(organisationId) });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
