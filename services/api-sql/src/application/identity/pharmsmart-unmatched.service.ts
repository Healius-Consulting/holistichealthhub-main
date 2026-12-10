import { HttpError } from '../../domain/common/errors.js';

/**
 * PharmSmart entries HHH could not match to a branch (10 Dec 2026).
 *
 * A first PharmSmart entry matches a branch by GPhC, then saves PharmSmart's pharmacy key on it.
 * When PharmSmart holds a different GPhC (Day Night Pharmacy: "1038501old" against 1108268),
 * the entry lands on the Welcome page and the key is never saved. HHH admin sees those entries
 * here, grouped by PharmSmart pharmacy key, and links the key to the right branch. From then on
 * the pharmacy gets in by its key, whatever GPhC PharmSmart sends.
 */

export type UnmatchedAuditRow = { occurredAt: string; details: unknown };
export type UnmatchedBranch = { id: string; name: string; tradingName?: string | null; gphcNumber: string; postcode: string | null; odsCode?: string | null };

export type PharmsmartUnmatchedEntry = {
  pharmacyKey: string;
  firstSeenAt: string;
  lastSeenAt: string;
  attempts: number;
  /** Distinct PharmSmart people who tried. */
  people: number;
  /** What PharmSmart sent for the pharmacy, from the newest entry that recorded it. */
  gphcNumber: string | null;
  odsCode: string | null;
  pharmacyName: string | null;
  postcode: string | null;
  /** A branch with no key that looks like this pharmacy, for admin to confirm. Never linked on its own. */
  suggestion: { organisationId: string; name: string; why: 'ods' | 'name_and_postcode' | 'name' } | null;
};

const text = (value: unknown, max = 160) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);
const squash = (value: string | null | undefined) => (value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

function readRow(row: UnmatchedAuditRow) {
  const details = (row.details && typeof row.details === 'object' ? row.details : {}) as Record<string, unknown>;
  if (details.reason !== 'WELCOME') return null;
  const pharmacyKey = text(details.pharmsmartPharmacyKey, 200);
  if (!pharmacyKey) return null;
  const sent = (details.sent && typeof details.sent === 'object' ? details.sent : null) as Record<string, unknown> | null;
  return {
    pharmacyKey,
    userKey: text(details.pharmsmartUserKey, 200),
    occurredAt: row.occurredAt,
    sent: sent ? { gphcNumber: text(sent.gphcNumber, 40), odsCode: text(sent.odsCode, 10), pharmacyName: text(sent.pharmacyName), postcode: text(sent.postcode, 12) } : null,
  };
}

function suggest(entry: Pick<PharmsmartUnmatchedEntry, 'odsCode' | 'pharmacyName' | 'postcode'>, branches: UnmatchedBranch[]): PharmsmartUnmatchedEntry['suggestion'] {
  const one = (found: UnmatchedBranch[], why: 'ods' | 'name_and_postcode' | 'name') => {
    const [only, extra] = found;
    return only && !extra ? { organisationId: only.id, name: only.name, why } : null;
  };
  const ods = squash(entry.odsCode);
  if (ods) {
    const byOds = one(branches.filter(branch => squash(branch.odsCode) === ods), 'ods');
    if (byOds) return byOds;
  }
  const name = squash(entry.pharmacyName);
  if (!name) return null;
  const named = branches.filter(branch => squash(branch.name) === name || squash(branch.tradingName) === name);
  const postcode = squash(entry.postcode);
  if (postcode) {
    const both = one(named.filter(branch => squash(branch.postcode) === postcode), 'name_and_postcode');
    if (both) return both;
  }
  return one(named, 'name');
}

/** Newest first; keys already on a branch are left out. Suggestions only use branches with no key. */
export function summariseUnmatched(rows: UnmatchedAuditRow[], branches: UnmatchedBranch[], linkedKeys: ReadonlyMap<string, string>): PharmsmartUnmatchedEntry[] {
  const linked = new Set(linkedKeys.values());
  const unkeyed = branches.filter(branch => !linkedKeys.has(branch.id.replace(/-/g, '').toLowerCase()));
  const groups = new Map<string, { entries: NonNullable<ReturnType<typeof readRow>>[] }>();
  for (const row of rows) {
    const entry = readRow(row);
    if (!entry || linked.has(entry.pharmacyKey)) continue;
    const group = groups.get(entry.pharmacyKey) ?? { entries: [] };
    group.entries.push(entry);
    groups.set(entry.pharmacyKey, group);
  }
  return [...groups.entries()].map(([pharmacyKey, { entries }]) => {
    const sorted = [...entries].sort((a, b) => b.occurredAt.localeCompare(a.occurredAt));
    const sent = sorted.find(entry => entry.sent)?.sent ?? null;
    const base = {
      pharmacyKey,
      firstSeenAt: sorted.at(-1)?.occurredAt ?? '',
      lastSeenAt: sorted[0]?.occurredAt ?? '',
      attempts: sorted.length,
      people: new Set(sorted.map(entry => entry.userKey).filter(Boolean)).size,
      gphcNumber: sent?.gphcNumber ?? null,
      odsCode: sent?.odsCode ?? null,
      pharmacyName: sent?.pharmacyName ?? null,
      postcode: sent?.postcode ?? null,
    };
    return { ...base, suggestion: suggest(base, unkeyed) };
  }).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
}

export type PharmsmartLinkActor = { uid: string; requestId: string; sessionHashPrefix: string; surface: string };

export class PharmsmartUnmatchedService {
  constructor(private readonly deps: {
    listRefusals(sinceIso: string): Promise<UnmatchedAuditRow[]>;
    listBranches(): Promise<UnmatchedBranch[]>;
    listLinkedKeys(): Promise<Map<string, string>>;
    linkKey(organisationId: string, pharmacyKey: string): Promise<boolean>;
    audit(entry: { organisationId: string; actorUid: string; actorRole: 'HHH_ADMIN'; event: string; recordType: string; recordId: string; requestId: string; sessionHashPrefix: string; surface: string; details: unknown }): Promise<void>;
    now?: () => Date;
  }) {}

  /** Entries from the last 90 days. */
  async list(): Promise<PharmsmartUnmatchedEntry[]> {
    const since = new Date((this.deps.now?.() ?? new Date()).getTime() - 90 * 86_400_000).toISOString();
    const [rows, branches, keys] = await Promise.all([this.deps.listRefusals(since), this.deps.listBranches(), this.deps.listLinkedKeys()]);
    return summariseUnmatched(rows, branches, keys);
  }

  /** Saves PharmSmart's pharmacy key on a branch that has none. A key never replaces another. */
  async link(input: { pharmacyKey: string; organisationId: string }, actor: PharmsmartLinkActor) {
    const organisationId = input.organisationId.replace(/-/g, '').toLowerCase();
    const entry = (await this.list()).find(candidate => candidate.pharmacyKey === input.pharmacyKey);
    if (!entry) throw new HttpError(404, 'That PharmSmart entry is no longer waiting. It may already be linked.', 'PHARMSMART_ENTRY_NOT_FOUND');
    const branch = (await this.deps.listBranches()).find(candidate => candidate.id.replace(/-/g, '').toLowerCase() === organisationId);
    if (!branch) throw new HttpError(404, 'Pharmacy account not found.', 'NOT_FOUND');
    const keys = await this.deps.listLinkedKeys();
    if (keys.has(organisationId)) throw new HttpError(409, `${branch.name} is already linked to a PharmSmart account.`, 'BRANCH_HAS_PHARMSMART_KEY');
    if (!(await this.deps.linkKey(branch.id, input.pharmacyKey))) {
      throw new HttpError(409, `${branch.name} is already linked to a PharmSmart account.`, 'BRANCH_HAS_PHARMSMART_KEY');
    }
    await this.deps.audit({
      organisationId: branch.id,
      actorUid: actor.uid,
      actorRole: 'HHH_ADMIN',
      event: 'organisation.pharmsmart_key_linked',
      recordType: 'Organisation',
      recordId: branch.id,
      requestId: actor.requestId,
      sessionHashPrefix: actor.sessionHashPrefix,
      surface: actor.surface,
      details: { pharmsmartPharmacyKey: input.pharmacyKey, via: 'admin', pharmsmartGphc: entry.gphcNumber, pharmsmartName: entry.pharmacyName, branchGphc: branch.gphcNumber },
    });
    return { organisationId: branch.id, name: branch.name };
  }
}
