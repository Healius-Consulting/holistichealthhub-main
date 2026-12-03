import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { sqlClickupHooks } from '../../application/clickup/clickup-hooks.js';
import {
  buildExitExport,
  exitExportLink,
  offboardBranch,
  reinstateBranch,
  type Actor,
  type OffboardingDeps,
} from '../../application/organisation/offboarding.service.js';
import { HttpError } from '../../domain/common/errors.js';
import { exitStage } from '../../domain/organisation/offboarding.js';
import { StorageProvider } from '../../providers/storage/storage.provider.js';
import type { OrganisationRecord } from '../../repositories/ports/organisation.port.js';
import { SqlExitRepository } from '../../repositories/sql/exit.sql.js';
import { SqlIdentityRepository } from '../../repositories/sql/identity.sql.js';
import { SqlOrganisationRepository } from '../../repositories/sql/organisation.sql.js';
import { requireCsrf } from '../../security/csrf.js';
import { assertPlatformScope, type PlatformScope } from '../../security/request-context.js';
import { requireStaff } from '../../security/require-staff.js';
import { uuidParam } from './uuid-param.js';

/**
 * Release C (Partner Terms 6.3): a pharmacy leaving the platform. HHH admin only.
 *   GET  /portal/admin/organisations/:id/exit               where the exit stands
 *   POST /portal/admin/organisations/:id/offboard           close the branch now
 *   POST /portal/admin/organisations/:id/reinstate          undo, until the records go
 *   POST /portal/admin/organisations/:id/exit-export        make the exit ZIP
 *   GET  /portal/admin/organisations/:id/exit-export        a 5-minute link to it
 */

export type OffboardingRouterDeps = OffboardingDeps & {
  findOrganisation(id: string): Promise<OrganisationRecord | null>;
};

function sqlDeps(): OffboardingRouterDeps {
  const identityRepo = new SqlIdentityRepository();
  const organisationRepo = new SqlOrganisationRepository();
  return {
    repo: new SqlExitRepository(),
    storage: new StorageProvider(),
    audit: entry => identityRepo.appendAudit(entry),
    clickup: sqlClickupHooks(),
    findOrganisation: id => organisationRepo.findOrganisationById(id),
  };
}

const offboardSchema = z.object({
  /** The admin typed the pharmacy's name to confirm. */
  confirmName: z.string().trim().min(1).max(200),
  reason: z.string().trim().max(500).optional(),
}).strict();

function actorFor(scope: PlatformScope): Actor {
  return { uid: scope.uid, role: scope.role, requestId: scope.requestId, sessionHashPrefix: scope.sessionHash.slice(0, 12) };
}

export function exitView(organisation: OrganisationRecord, now = new Date()) {
  const stage = exitStage(organisation, now);
  return {
    status: organisation.status.toLowerCase(),
    ...stage,
    offboardedAt: organisation.offboardedAt ?? null,
    offboardReason: organisation.offboardReason ?? null,
    exitExport: organisation.exitExportPath ? { createdAt: organisation.exitExportCreatedAt ?? null } : null,
  };
}

const sameName = (left: string, right: string) => left.trim().replace(/\s+/g, ' ').toLowerCase() === right.trim().replace(/\s+/g, ' ').toLowerCase();

export function createOffboardingRouter(depsFor: () => OffboardingRouterDeps = (() => {
  let deps: OffboardingRouterDeps | null = null;
  return () => (deps ??= sqlDeps());
})()): Router {
  const router = Router();

  const load = async (req: Request) => {
    const scope = assertPlatformScope(req.context!);
    const deps = depsFor();
    const organisation = await deps.findOrganisation(uuidParam.parse(req.params.id));
    if (!organisation) throw new HttpError(404, 'Pharmacy record not found.', 'NOT_FOUND');
    return { scope, deps, organisation };
  };
  const reload = async (deps: OffboardingRouterDeps, id: string) => {
    const organisation = await deps.findOrganisation(id);
    if (!organisation) throw new HttpError(404, 'Pharmacy record not found.', 'NOT_FOUND');
    return exitView(organisation, deps.now?.() ?? new Date());
  };

  router.get('/portal/admin/organisations/:id/exit', requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { deps, organisation } = await load(req);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json(exitView(organisation, deps.now?.() ?? new Date()));
    } catch (error) {
      next(error);
    }
  });

  router.post('/portal/admin/organisations/:id/offboard', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scope, deps, organisation } = await load(req);
      const input = offboardSchema.parse(req.body ?? {});
      if (!sameName(input.confirmName, organisation.name)) {
        throw new HttpError(400, `Type the pharmacy's name, ${organisation.name}, to confirm.`, 'CONFIRMATION_MISMATCH');
      }
      await offboardBranch(deps, organisation, actorFor(scope), input.reason || null);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json(await reload(deps, organisation.id));
    } catch (error) {
      next(error);
    }
  });

  router.post('/portal/admin/organisations/:id/reinstate', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scope, deps, organisation } = await load(req);
      await reinstateBranch(deps, organisation, actorFor(scope));
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json(await reload(deps, organisation.id));
    } catch (error) {
      next(error);
    }
  });

  router.post('/portal/admin/organisations/:id/exit-export', requireCsrf, requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scope, deps, organisation } = await load(req);
      const made = await buildExitExport(deps, organisation, actorFor(scope));
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json({ ...(await reload(deps, organisation.id)), made: { counts: made.counts, copies: made.copies, missingCopies: made.missingCopies } });
    } catch (error) {
      next(error);
    }
  });

  router.get('/portal/admin/organisations/:id/exit-export', requireStaff('admin'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const { scope, deps, organisation } = await load(req);
      res.setHeader('Cache-Control', 'private, no-store');
      res.status(200).json({ url: await exitExportLink(deps, organisation, actorFor(scope)) });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
