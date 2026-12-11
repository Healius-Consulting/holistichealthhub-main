import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import JSZip from 'jszip';
import type { ExitRepository, OffboardedBranch } from '../../repositories/ports/exit.port.js';
import type { AppendAuditInput } from '../../repositories/ports/identity.port.js';
import type { OrganisationRecord } from '../../repositories/ports/organisation.port.js';
import { SAMPLE_EXIT_DATA } from '../../testing/exit-fixtures.js';
import {
  applyExitRetention,
  buildExitExport,
  exitExportLink,
  offboardBranch,
  reinstateBranch,
  type Actor,
  type ExitRetentionDeps,
  type ExitStorage,
  type OffboardingDeps,
} from './offboarding.service.js';

const NOW = new Date('2026-12-03T10:00:00.000Z');
const actor: Actor = { uid: 'admin-1', role: 'HHH_ADMIN', requestId: 'req-1', sessionHashPrefix: 'abc' };

const branch = (overrides: Partial<OrganisationRecord> = {}) => ({
  id: 'org-1',
  name: 'Primary Branch',
  status: 'LIVE',
  archivedAt: null,
  gphcNumber: '1123456',
  classification: 'STANDARD',
  ...overrides,
}) as OrganisationRecord;

const offboarded = (overrides: Partial<OffboardedBranch> = {}): OffboardedBranch => ({
  id: 'org-1',
  name: 'Primary Branch',
  gphcNumber: '1123456',
  status: 'OFFBOARDED',
  classification: 'STANDARD',
  archivedAt: null,
  offboardedAt: '2026-10-01T10:00:00.000Z',
  exitExportPath: 'exit-exports/org-1/old.zip',
  exitExportCreatedAt: '2026-10-02T10:00:00.000Z',
  recordsDeletedAt: null,
  exitPurgedAt: null,
  ...overrides,
});

function harness(options: { branches?: OffboardedBranch[]; missing?: string[]; failScrub?: string; secrets?: string[]; failSecret?: string } = {}) {
  const calls: string[] = [];
  const audits: AppendAuditInput[] = [];
  const saved = new Map<string, Buffer>();
  const deleted: string[] = [];
  const clickup: string[] = [];
  const authDeleted: string[][] = [];
  const repo: ExitRepository = {
    async offboard(input) { calls.push(`offboard:${input.organisationId}:${input.retentionUntil}:${input.reason}`); },
    async reinstate(id) { calls.push(`reinstate:${id}`); },
    async setExitExport(id, path) { calls.push(`setExitExport:${id}:${path}`); },
    async loadExitData() { return SAMPLE_EXIT_DATA; },
    async listOffboarded() { return options.branches ?? []; },
    async scrubTargets(id) {
      return {
        patientIds: ['p-1'],
        submissionIds: ['s-1'],
        filePaths: [`prescriptions/${id}/f-1`],
        orders: [{ id: 'o-1', quoteSnapshot: { prescriptions: [{ patientName: 'Jane' }], paymentQuote: { totalPence: 1 } } }, { id: 'o-2', quoteSnapshot: { scrubbed: true } }],
        secretResourceNames: options.secrets ?? [],
      };
    },
    async scrubOrderSnapshot(orderId, snapshot) { calls.push(`scrubSnapshot:${orderId}:${JSON.stringify(snapshot)}`); },
    async scrubBranch(input) {
      if (options.failScrub === input.organisationId) throw new Error('Data Connect down');
      calls.push(`scrubBranch:${input.organisationId}:${input.patientIds.join(',')}:${input.submissionIds.join(',')}`);
      return { patients: 1 };
    },
    async anonymiseStaff(uid) { calls.push(`anonymise:${uid}`); },
    async purgeTargets(org) { return { staffUids: ['staff-1', 'staff-2'], requestIds: ['req-9'], filePaths: [`pharmacy-onboarding/${org.id}/form.pdf`], secretResourceNames: options.secrets ?? [] }; },
    async purgeBranch(input) { calls.push(`purgeBranch:${input.organisationId}:${input.staffUids.join(',')}`); return { organisation: 1 }; },
  };
  const storage: ExitStorage = {
    async saveObject(path, bytes) { saved.set(path, bytes); },
    async downloadFile(path) {
      if (options.missing?.includes(path)) throw Object.assign(new Error('No such object'), { code: 404 });
      return { bytes: Buffer.from(`copy of ${path}`), contentType: 'application/pdf' };
    },
    async deleteFile(path) { deleted.push(path); },
    async generateDownloadUrl(path, seconds, name) { return `https://signed.example/${path}?ttl=${seconds}&name=${name}`; },
  };
  const deps: OffboardingDeps & ExitRetentionDeps = {
    repo,
    storage,
    audit: async entry => { audits.push(entry); },
    clickup: {
      offboarded: async input => { clickup.push(`offboarded:${input.organisation.id}:${input.recordsDueAt}`); },
      reinstated: async input => { clickup.push(`reinstated:${input.organisation.id}`); },
    },
    deleteAuthUsers: async uids => { authDeleted.push(uids); },
    deleteSecret: async name => {
      if (name === options.failSecret) throw Object.assign(new Error('Secret Manager unavailable'), { code: 14 });
      calls.push(`deleteSecret:${name}`);
    },
    now: () => NOW,
  };
  return { deps, calls, audits, saved, deleted, clickup, authDeleted };
}

describe('offboarding a branch', () => {
  it('closes it, keeps its copies until the scrub date, audits it and tells ClickUp', async () => {
    const h = harness();
    const result = await offboardBranch(h.deps, branch(), actor, 'Closing the branch');
    assert.equal(result.recordsDueAt, '2027-02-01T10:00:00.000Z');
    assert.deepEqual(h.calls, ['offboard:org-1:2027-02-01:Closing the branch']);
    assert.equal(h.audits[0]?.event, 'organisation.offboarded');
    assert.equal(h.audits[0]?.actorUid, 'admin-1');
    assert.deepEqual(h.clickup, ['offboarded:org-1:2027-02-01T10:00:00.000Z']);
  });

  it('refuses a test pharmacy before writing anything', async () => {
    const h = harness();
    await assert.rejects(() => offboardBranch(h.deps, branch({ classification: 'TRAINING' }), actor, null), { code: 'OFFBOARD_NOT_ALLOWED' });
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.audits, []);
  });

  it('reinstates a branch suspended, deleting its exit export', async () => {
    const h = harness();
    await reinstateBranch(h.deps, branch({ status: 'OFFBOARDED', offboardedAt: '2026-12-01T00:00:00Z', exitExportPath: 'exit-exports/org-1/a.zip' }), actor);
    assert.deepEqual(h.deleted, ['exit-exports/org-1/a.zip']);
    assert.deepEqual(h.calls, ['reinstate:org-1']);
    assert.equal(h.audits[0]?.event, 'organisation.offboarding_reversed');
    assert.deepEqual(h.clickup, ['reinstated:org-1']);
  });
});

describe('the exit export', () => {
  it('zips the CSVs, the copies and a README, keeps only the newest and audits it', async () => {
    const h = harness();
    const org = branch({ status: 'OFFBOARDED', offboardedAt: '2026-12-01T00:00:00.000Z', exitExportPath: 'exit-exports/org-1/old.zip' });
    const made = await buildExitExport(h.deps, org, actor);
    assert.equal(made.path, 'exit-exports/org-1/exit-export-2026-12-03T10-00-00-000Z.zip');
    assert.equal(made.copies, 1);
    assert.equal(made.missingCopies, 0);
    const zip = await JSZip.loadAsync(h.saved.get(made.path)!);
    const names = Object.keys(zip.files).sort();
    assert.ok(names.includes('patients.csv'));
    assert.ok(names.includes('README.txt'));
    assert.ok(names.includes('prescription-copies/f-1.pdf'));
    const patients = await zip.file('patients.csv')!.async('string');
    assert.equal(patients.charCodeAt(0), 0xfeff, 'CSV starts with a BOM so Excel reads it as UTF-8');
    assert.match(patients, /Jane/);
    assert.deepEqual(h.calls, [`setExitExport:org-1:${made.path}`]);
    assert.deepEqual(h.deleted, ['exit-exports/org-1/old.zip']);
    assert.equal(h.audits.at(-1)?.event, 'organisation.exit_export_created');
  });

  it('still makes the export when a copy is gone from storage, and says so', async () => {
    const h = harness({ missing: ['prescriptions/f-1'] });
    const made = await buildExitExport(h.deps, branch({ status: 'OFFBOARDED', offboardedAt: '2026-12-01T00:00:00.000Z' }), actor);
    assert.equal(made.missingCopies, 1);
    const zip = await JSZip.loadAsync(h.saved.get(made.path)!);
    assert.match(await zip.file('README.txt')!.async('string'), /could not be read from storage/);
  });

  it('is refused for a branch that is not offboarded', async () => {
    const h = harness();
    await assert.rejects(() => buildExitExport(h.deps, branch(), actor), { code: 'NOT_OFFBOARDED' });
  });

  it('downloads through a five-minute link with a readable name, audited', async () => {
    const h = harness();
    const url = await exitExportLink(h.deps, branch({ name: "St. John's Pharmacy", exitExportPath: 'exit-exports/org-1/a.zip', exitExportCreatedAt: '2026-12-03T10:00:00Z' }), actor);
    assert.equal(url, 'https://signed.example/exit-exports/org-1/a.zip?ttl=300&name=HHH-exit-export-St-John-s-Pharmacy-2026-12-03.zip');
    assert.equal(h.audits[0]?.event, 'organisation.exit_export_downloaded');
    await assert.rejects(() => exitExportLink(h.deps, branch(), actor), { code: 'NOT_FOUND' });
  });
});

describe('the nightly exit retention run', () => {
  it('scrubs a branch 60 days on: files first, then snapshots, then the rows', async () => {
    const h = harness({ branches: [offboarded()] });
    const run = await applyExitRetention(h.deps);
    assert.deepEqual(run.scrubbed, ['org-1']);
    assert.deepEqual(h.deleted, ['prescriptions/org-1/f-1', 'exit-exports/org-1/old.zip']);
    assert.equal(h.calls.length, 2, 'the already-scrubbed order is not written again');
    assert.match(h.calls[0]!, /^scrubSnapshot:o-1:\{"scrubbed":true,"paymentQuote":\{"totalPence":1\}\}$/);
    assert.equal(h.calls[1], 'scrubBranch:org-1:p-1:s-1');
    assert.equal(h.audits.at(-1)?.event, 'organisation.exit_records_deleted');
  });

  it('holds back a branch with no export and alerts, every night until there is one', async () => {
    const h = harness({ branches: [offboarded({ exitExportPath: null })] });
    const run = await applyExitRetention(h.deps);
    assert.deepEqual(run.blocked, ['org-1']);
    assert.deepEqual(run.scrubbed, []);
    assert.deepEqual(h.calls, []);
    assert.equal(h.audits[0]?.event, 'organisation.exit_records_deletion_blocked');
  });

  it('purges a branch six years on: staff anonymised first, Firebase accounts deleted, finance records kept', async () => {
    const h = harness({ branches: [offboarded({ offboardedAt: '2020-12-01T00:00:00.000Z', recordsDeletedAt: '2021-02-01T00:00:00Z', exitExportPath: null })] });
    const run = await applyExitRetention(h.deps);
    assert.deepEqual(run.purged, ['org-1']);
    assert.deepEqual(h.deleted, ['pharmacy-onboarding/org-1/form.pdf']);
    assert.deepEqual(h.calls, ['anonymise:staff-1', 'anonymise:staff-2', 'purgeBranch:org-1:staff-1,staff-2']);
    assert.deepEqual(h.authDeleted, [['staff-1', 'staff-2']]);
    const entry = h.audits.at(-1)!;
    assert.equal(entry.event, 'organisation.exit_branch_purged');
    assert.equal(entry.organisationId, 'org-1');
  });

  it('never purges a branch twice', async () => {
    const h = harness({ branches: [offboarded({ offboardedAt: '2020-12-01T00:00:00.000Z', recordsDeletedAt: '2021-02-01T00:00:00Z', exitPurgedAt: '2026-12-01T04:15:00Z', exitExportPath: null })] });
    const run = await applyExitRetention(h.deps);
    assert.deepEqual(run.purged, []);
    assert.deepEqual(h.calls, []);
  });

  it('leaves a branch inside its 60 days alone, and a dry run changes nothing', async () => {
    const h = harness({ branches: [offboarded({ offboardedAt: '2026-11-20T00:00:00Z' }), offboarded({ id: 'org-2' })] });
    const run = await applyExitRetention(h.deps, { dryRun: true });
    assert.equal(run.examined, 2);
    assert.deepEqual(run.scrubbed, ['org-2']);
    assert.deepEqual(h.calls, []);
    assert.deepEqual(h.deleted, []);
    assert.deepEqual(h.audits, []);
  });

  it('deletes the stored Curaleaf and Worldpay keys at the 60-day scrub, before the rows that point at them', async () => {
    const secrets = ['projects/p/secrets/hhh-curaleaf-org-1-europe-west2', 'projects/p/secrets/hhh-worldpay-org-1-europe-west2'];
    const h = harness({ branches: [offboarded()], secrets });
    const run = await applyExitRetention(h.deps);
    assert.deepEqual(run.scrubbed, ['org-1']);
    assert.deepEqual(h.calls.slice(0, 2), secrets.map(name => `deleteSecret:${name}`));
    assert.equal(h.calls.at(-1), 'scrubBranch:org-1:p-1:s-1');
    assert.equal((h.audits.at(-1)?.details as Record<string, unknown> | undefined)?.credentials, 2);
  });

  it('leaves the rows alone when a key cannot be deleted, so the next run tries again', async () => {
    const h = harness({ branches: [offboarded()], secrets: ['projects/p/secrets/hhh-curaleaf-org-1-europe-west2'], failSecret: 'projects/p/secrets/hhh-curaleaf-org-1-europe-west2' });
    const run = await applyExitRetention(h.deps);
    assert.deepEqual(run.scrubbed, []);
    assert.deepEqual(run.failed, [{ id: 'org-1', reason: 'Secret Manager unavailable' }]);
    assert.ok(!h.calls.some(call => call.startsWith('scrubBranch')), 'the pointers survive for the retry');
    assert.ok(!h.calls.some(call => call.startsWith('scrubSnapshot')));
  });

  it('deletes keys left on a branch scrubbed before keys were deleted, at the six-year purge', async () => {
    const secret = 'projects/p/secrets/hhh-curaleaf-org-1-europe-west2';
    const h = harness({ branches: [offboarded({ offboardedAt: '2020-12-01T00:00:00.000Z', recordsDeletedAt: '2021-02-01T00:00:00Z', exitExportPath: null })], secrets: [secret] });
    await applyExitRetention(h.deps);
    assert.deepEqual(h.calls, [`deleteSecret:${secret}`, 'anonymise:staff-1', 'anonymise:staff-2', 'purgeBranch:org-1:staff-1,staff-2']);
  });

  it('a dry run deletes no keys', async () => {
    const h = harness({ branches: [offboarded()], secrets: ['projects/p/secrets/hhh-curaleaf-org-1-europe-west2'] });
    await applyExitRetention(h.deps, { dryRun: true });
    assert.deepEqual(h.calls, []);
  });

  it('reports a failing branch and carries on with the rest', async () => {
    const h = harness({ branches: [offboarded({ id: 'org-bad' }), offboarded({ id: 'org-2' })], failScrub: 'org-bad' });
    const run = await applyExitRetention(h.deps);
    assert.deepEqual(run.failed, [{ id: 'org-bad', reason: 'Data Connect down' }]);
    assert.deepEqual(run.scrubbed, ['org-2']);
  });
});
