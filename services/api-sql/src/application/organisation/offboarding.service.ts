import JSZip from 'jszip';
import {
  assertCanOffboard,
  assertCanReinstate,
  assertOffboarded,
  exitActionFor,
  isScrubbedSnapshot,
  recordsDeletionDueAt,
  scrubOrderSnapshot,
} from '../../domain/organisation/offboarding.js';
import { exitCsvFiles, exitFileName, exitReadme } from '../../domain/organisation/exit-export.js';
import { HttpError } from '../../domain/common/errors.js';
import type { ExitRepository, OffboardedBranch } from '../../repositories/ports/exit.port.js';
import type { AppendAuditInput } from '../../repositories/ports/identity.port.js';
import type { OrganisationRecord } from '../../repositories/ports/organisation.port.js';
import type { ClickupHooks } from '../clickup/clickup-hooks.js';

/**
 * Exit (Partner Terms 6.3, Release C).
 *  - Offboard: the branch closes at once (no sign-in, no intake, out of the finder).
 *  - Exit export: a ZIP of its records and prescription copies for admin to send it.
 *  - Nightly: 60 days on, its patient records are scrubbed in place, once the export
 *    exists (without one the scrub waits and alerts); six years on, its audit trail and
 *    papers go and its staff are anonymised. HHH's finance records stay.
 */

export type ExitStorage = {
  saveObject(storagePath: string, bytes: Buffer, contentType: string): Promise<void>;
  downloadFile(storagePath: string): Promise<{ bytes: Buffer; contentType: string | null }>;
  deleteFile(storagePath: string): Promise<void>;
  generateDownloadUrl(storagePath: string, expiresInSeconds?: number, attachmentName?: string): Promise<string>;
};

export type OffboardingDeps = {
  repo: ExitRepository;
  storage: ExitStorage;
  audit(entry: AppendAuditInput): Promise<void>;
  clickup: Pick<ClickupHooks, 'offboarded' | 'reinstated'>;
  now?: () => Date;
};

export type Actor = { uid: string; role: 'HHH_ADMIN'; requestId: string; sessionHashPrefix: string };

type Branch = Pick<OrganisationRecord, 'id' | 'name' | 'status' | 'gphcNumber' | 'classification' | 'archivedAt'>
  & Partial<Pick<OrganisationRecord, 'offboardedAt' | 'exitExportPath' | 'exitExportCreatedAt' | 'recordsDeletedAt'>>;

const actorAudit = (actor: Actor) => ({
  actorUid: actor.uid,
  actorRole: actor.role,
  requestId: actor.requestId,
  sessionHashPrefix: actor.sessionHashPrefix,
  surface: 'admin',
});

/** Storage errors for a file that is already gone are success here. */
async function deleteQuietly(storage: ExitStorage, path: string | null | undefined) {
  if (!path) return;
  try {
    await storage.deleteFile(path);
  } catch (error) {
    const code = (error as { code?: number | string })?.code;
    if (code === 404 || code === '404') return;
    throw error;
  }
}

export async function offboardBranch(deps: OffboardingDeps, organisation: Branch, actor: Actor, reason: string | null) {
  assertCanOffboard(organisation);
  const now = deps.now?.() ?? new Date();
  const recordsDueAt = recordsDeletionDueAt(now.toISOString());
  await deps.repo.offboard({
    organisationId: organisation.id,
    uid: actor.uid,
    reason,
    retentionUntil: recordsDueAt.toISOString().slice(0, 10),
  });
  await deps.audit({
    ...actorAudit(actor),
    organisationId: organisation.id,
    event: 'organisation.offboarded',
    recordType: 'Organisation',
    recordId: organisation.id,
    details: { previousStatus: organisation.status, recordsDueAt: recordsDueAt.toISOString(), ...(reason ? { reason } : {}) },
  });
  await deps.clickup.offboarded({ organisation, offboardedAt: now.toISOString(), recordsDueAt: recordsDueAt.toISOString() });
  return { offboardedAt: now.toISOString(), recordsDueAt: recordsDueAt.toISOString() };
}

export async function reinstateBranch(deps: OffboardingDeps, organisation: Branch, actor: Actor) {
  assertCanReinstate(organisation);
  // The export holds patient data and the branch is staying: it goes now.
  await deleteQuietly(deps.storage, organisation.exitExportPath);
  await deps.repo.reinstate(organisation.id);
  const now = deps.now?.() ?? new Date();
  await deps.audit({
    ...actorAudit(actor),
    organisationId: organisation.id,
    event: 'organisation.offboarding_reversed',
    recordType: 'Organisation',
    recordId: organisation.id,
    details: { status: 'PAUSED' },
  });
  await deps.clickup.reinstated({ organisation, reinstatedAt: now.toISOString() });
}

export async function buildExitExport(deps: OffboardingDeps, organisation: Branch, actor: Actor) {
  assertOffboarded(organisation);
  const now = deps.now?.() ?? new Date();
  const data = await deps.repo.loadExitData(organisation.id);
  const zip = new JSZip();
  const csvFiles = exitCsvFiles(data);
  for (const file of csvFiles) zip.file(file.name, `﻿${file.csv}`);

  let missingCopies = 0;
  for (const file of data.files) {
    try {
      const { bytes } = await deps.storage.downloadFile(file.storagePath);
      zip.file(exitFileName(file), bytes);
    } catch {
      missingCopies += 1;
    }
  }
  const counts = Object.fromEntries(csvFiles.map(file => [file.name, Math.max(0, file.csv.split('\r\n').length - 2)]));
  zip.file('README.txt', exitReadme({
    pharmacyName: organisation.name,
    gphcNumber: organisation.gphcNumber,
    generatedAt: now,
    recordsDueAt: recordsDeletionDueAt(organisation.offboardedAt!).toISOString(),
    counts,
    missingCopies,
  }));
  const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const path = `exit-exports/${organisation.id}/exit-export-${now.toISOString().replace(/[:.]/g, '-')}.zip`;
  await deps.storage.saveObject(path, bytes, 'application/zip');
  await deps.repo.setExitExport(organisation.id, path);
  // Only the newest export is kept.
  if (organisation.exitExportPath && organisation.exitExportPath !== path) {
    await deleteQuietly(deps.storage, organisation.exitExportPath).catch(() => undefined);
  }
  await deps.audit({
    ...actorAudit(actor),
    organisationId: organisation.id,
    event: 'organisation.exit_export_created',
    recordType: 'Organisation',
    recordId: organisation.id,
    details: { ...counts, prescriptionCopies: data.files.length - missingCopies, missingCopies, bytes: bytes.length },
  });
  return { path, createdAt: now.toISOString(), counts, copies: data.files.length - missingCopies, missingCopies };
}

export async function exitExportLink(deps: OffboardingDeps, organisation: Branch, actor: Actor) {
  if (!organisation.exitExportPath) throw new HttpError(404, 'There is no exit export for this pharmacy yet.', 'NOT_FOUND');
  const slug = organisation.name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'pharmacy';
  const day = (organisation.exitExportCreatedAt ?? new Date().toISOString()).slice(0, 10);
  const url = await deps.storage.generateDownloadUrl(organisation.exitExportPath, 300, `HHH-exit-export-${slug}-${day}.zip`);
  await deps.audit({
    ...actorAudit(actor),
    organisationId: organisation.id,
    event: 'organisation.exit_export_downloaded',
    recordType: 'Organisation',
    recordId: organisation.id,
  });
  return url;
}

// ---- Nightly -----------------------------------------------------------------------

export type ExitRetentionDeps = Omit<OffboardingDeps, 'clickup'> & {
  /** Firebase Auth accounts of the branch's staff, at the six-year purge. */
  deleteAuthUsers(uids: string[]): Promise<void>;
  /** One Curaleaf or Worldpay secret in Secret Manager. Already gone is success; other failures throw. */
  deleteSecret(resourceName: string): Promise<void>;
};

/**
 * The branch's stored API keys go before the rows that point at them: if Secret
 * Manager fails, the pointers survive and tomorrow's run tries again.
 */
async function deleteSecrets(deps: ExitRetentionDeps, names: string[]) {
  for (const name of names) await deps.deleteSecret(name);
}

export type ExitRetentionRun = {
  examined: number;
  scrubbed: string[];
  purged: string[];
  blocked: string[];
  failed: Array<{ id: string; reason: string }>;
};

export async function scrubExitedBranch(deps: ExitRetentionDeps, branch: OffboardedBranch) {
  const targets = await deps.repo.scrubTargets(branch.id);
  // Files first: if storage fails the rows are untouched and tomorrow's run tries again.
  for (const path of targets.filePaths) await deleteQuietly(deps.storage, path);
  await deleteQuietly(deps.storage, branch.exitExportPath);
  await deleteSecrets(deps, targets.secretResourceNames);
  for (const order of targets.orders) {
    if (!isScrubbedSnapshot(order.quoteSnapshot)) await deps.repo.scrubOrderSnapshot(order.id, scrubOrderSnapshot(order.quoteSnapshot));
  }
  const counts = await deps.repo.scrubBranch({ organisationId: branch.id, patientIds: targets.patientIds, submissionIds: targets.submissionIds });
  await deps.audit({
    organisationId: branch.id,
    event: 'organisation.exit_records_deleted',
    recordType: 'Organisation',
    recordId: branch.id,
    surface: 'system',
    details: { ...counts, files: targets.filePaths.length, orders: targets.orders.length, credentials: targets.secretResourceNames.length },
  });
  return counts;
}

export async function purgeExitedBranch(deps: ExitRetentionDeps, branch: OffboardedBranch) {
  const targets = await deps.repo.purgeTargets(branch);
  for (const path of targets.filePaths) await deleteQuietly(deps.storage, path);
  // Only a branch scrubbed before the scrub deleted its keys still has any here.
  await deleteSecrets(deps, targets.secretResourceNames);
  // Staff before the transaction that marks the branch purged: if this fails part-way,
  // tomorrow's run finds the branch unpurged and anonymises them all again.
  for (const uid of targets.staffUids) await deps.repo.anonymiseStaff(uid);
  if (targets.staffUids.length) await deps.deleteAuthUsers(targets.staffUids);
  const counts = await deps.repo.purgeBranch({ organisationId: branch.id, gphcNumber: branch.gphcNumber, staffUids: targets.staffUids, requestIds: targets.requestIds });
  // The branch's audit trail is gone; this entry, written after, records that it went.
  await deps.audit({
    organisationId: branch.id,
    event: 'organisation.exit_branch_purged',
    recordType: 'Organisation',
    recordId: branch.id,
    surface: 'system',
    details: { gphcNumber: branch.gphcNumber, name: branch.name, staff: targets.staffUids.length, files: targets.filePaths.length, credentials: targets.secretResourceNames.length, ...counts },
  });
  return counts;
}

/**
 * Deliberately reports rather than throws per branch, like the other retention runs:
 * one stuck branch must not hold up the rest. A branch past 60 days with no export is
 * logged as an error every night until admin makes one.
 */
export async function applyExitRetention(deps: ExitRetentionDeps, options: { dryRun?: boolean } = {}): Promise<ExitRetentionRun> {
  const now = deps.now?.() ?? new Date();
  const branches = await deps.repo.listOffboarded();
  const run: ExitRetentionRun = { examined: branches.length, scrubbed: [], purged: [], blocked: [], failed: [] };
  for (const branch of branches) {
    const action = exitActionFor(branch, now);
    try {
      if (action === 'blocked_no_export') {
        run.blocked.push(branch.id);
        console.error('Exit records deletion is waiting for the exit export', { organisationId: branch.id, offboardedAt: branch.offboardedAt });
        if (!options.dryRun) {
          await deps.audit({
            organisationId: branch.id,
            event: 'organisation.exit_records_deletion_blocked',
            recordType: 'Organisation',
            recordId: branch.id,
            surface: 'system',
            details: { reason: 'NO_EXIT_EXPORT', offboardedAt: branch.offboardedAt },
          }).catch(() => undefined);
        }
      } else if (action === 'scrub_records') {
        if (!options.dryRun) await scrubExitedBranch(deps, branch);
        run.scrubbed.push(branch.id);
      } else if (action === 'purge_branch') {
        if (!options.dryRun) await purgeExitedBranch(deps, branch);
        run.purged.push(branch.id);
      }
    } catch (error) {
      run.failed.push({ id: branch.id, reason: error instanceof Error ? error.message : 'unknown' });
    }
  }
  return run;
}
