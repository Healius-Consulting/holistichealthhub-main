import { HttpError } from '../../domain/common/errors.js';
import { formatOrganisationAddress } from '../../domain/geography/address.js';
import { normaliseGphcNumber } from '../../domain/identity/pharmsmart-sso.js';
import {
  branchValue,
  diffPharmsmartDetails,
  formatPharmsmartValue,
  samePharmsmartValue,
  trackedField,
  type PharmsmartAddress,
  type PharmsmartDetails,
  type PharmsmartFieldKey,
} from '../../domain/organisation/pharmsmart-details.js';
import type { DirectoryRepositoryPort } from '../../repositories/ports/directory.port.js';
import type { AppendAuditInput } from '../../repositories/ports/identity.port.js';
import type { OrganisationRecord, OrganisationRepositoryPort } from '../../repositories/ports/organisation.port.js';
import type { PharmsmartChangesRepositoryPort, PharmsmartDetailChangeRecord } from '../../repositories/ports/pharmsmart-changes.port.js';
import { buildOrganisationProfileUpdate, syncDirectoryProfileFromOrganisation } from './profile-sync.js';

export type PharmsmartChangeActor = {
  uid: string;
  role: 'HHH_ADMIN' | 'PHARMACY_STAFF';
  requestId?: string | null;
  sessionHashPrefix?: string | null;
  surface: 'pharmacy' | 'admin';
};

/** One change as both views show it. Values are one line; the address is joined. */
export type PharmsmartChangeView = {
  id: string;
  field: PharmsmartFieldKey;
  label: string;
  current: string;
  proposed: string;
  status: PharmsmartDetailChangeRecord['status'];
  /** False: only HHH admin decides (the GPhC). */
  pharmacyMayDecide: boolean;
  firstSeenAt: string;
  lastSeenAt: string;
  decidedAt: string | null;
  decidedBy: 'pharmacy' | 'hhh' | null;
  reversedAt: string | null;
};

export function toPharmsmartChangeView(change: PharmsmartDetailChangeRecord): PharmsmartChangeView {
  const field = trackedField(change.field);
  return {
    id: change.id,
    field: change.field,
    label: field?.label ?? change.field,
    current: formatPharmsmartValue(change.current),
    proposed: formatPharmsmartValue(change.proposed),
    status: change.status,
    pharmacyMayDecide: field?.pharmacyMayDecide ?? false,
    firstSeenAt: change.firstSeenAt,
    lastSeenAt: change.lastSeenAt,
    decidedAt: change.decidedAt,
    decidedBy: change.decidedByRole === 'HHH_ADMIN' ? 'hhh' : change.decidedByRole === 'PHARMACY_STAFF' ? 'pharmacy' : null,
    reversedAt: change.reversedAt,
  };
}

type Deps = {
  changes: PharmsmartChangesRepositoryPort;
  organisations: Pick<OrganisationRepositoryPort, 'findOrganisationById' | 'listOrganisations' | 'updateOrganisationProfile' | 'updateOrganisationOdsCode'>;
  directory: Pick<DirectoryRepositoryPort, 'upsertProfile'>;
  audit: (input: AppendAuditInput) => Promise<void>;
  /** The profile write an admin or pharmacy edit makes (geocodes a new postcode). Injected for tests. */
  buildProfileUpdate?: typeof buildOrganisationProfileUpdate;
};

/**
 * What PharmSmart's SSO payload says about a branch already on HHH (Dec 2026).
 * A field HHH has blank is filled at sign-in. A field that differs waits for the
 * branch's staff or HHH admin to accept or reject it. Nothing else changes a branch.
 */
export class PharmsmartChangesService {
  constructor(private readonly deps: Deps) {}

  private get buildProfileUpdate() {
    return this.deps.buildProfileUpdate ?? buildOrganisationProfileUpdate;
  }

  private async branch(organisationId: string) {
    const branch = await this.deps.organisations.findOrganisationById(organisationId);
    if (!branch) throw new HttpError(404, 'Pharmacy record not found.', 'NOT_FOUND');
    return branch;
  }

  /** Writes one tracked field onto the branch through the same path a profile edit uses. */
  private async applyValue(organisationId: string, field: PharmsmartFieldKey, value: unknown) {
    const branch = await this.branch(organisationId);
    if (field === 'odsCode') {
      await this.deps.organisations.updateOrganisationOdsCode(organisationId, typeof value === 'string' ? value : null);
      return;
    }
    if (field === 'gphcNumber') {
      const gphcNumber = String(value);
      const wanted = normaliseGphcNumber(gphcNumber);
      const taken = (await this.deps.organisations.listOrganisations())
        .some(other => other.id !== organisationId && normaliseGphcNumber(other.gphcNumber) === wanted);
      if (taken) throw new HttpError(409, 'This GPhC number already belongs to another pharmacy.', 'GPHC_ALREADY_ON_PLATFORM');
      await this.writeProfile(branch, { gphcNumber });
      return;
    }
    if (field === 'pharmacyName') {
      await this.writeProfile(branch, { name: String(value) });
      return;
    }
    const address = value as PharmsmartAddress;
    await this.writeProfile(branch, {
      addressLine1: address.addressLine1,
      locality: address.locality,
      postcode: address.postcode,
    }, address);
  }

  private async writeProfile(
    branch: OrganisationRecord,
    input: Parameters<typeof buildOrganisationProfileUpdate>[1],
    address?: PharmsmartAddress,
  ) {
    const profile = await this.buildProfileUpdate(branch, input);
    if (address) {
      // The profile builder keeps the old second line when none is given; PharmSmart's address replaces it.
      profile.addressLine2 = address.addressLine2;
      profile.address = formatOrganisationAddress({
        addressLine1: profile.addressLine1,
        addressLine2: profile.addressLine2,
        locality: profile.locality,
        county: profile.county,
        postcode: profile.postcode,
      }) || profile.address;
    }
    await this.deps.organisations.updateOrganisationProfile(branch.id, profile);
    await syncDirectoryProfileFromOrganisation(this.deps.directory, branch.id, profile);
  }

  /** Called on every PharmSmart sign-in to a branch on HHH. The caller keeps sign-in going if this throws. */
  async recordFromSso(organisationId: string, details: PharmsmartDetails, context: { requestId: string | null; ipHash: string | null }) {
    const branch = await this.branch(organisationId);
    const summary = { filled: [] as PharmsmartFieldKey[], proposed: [] as PharmsmartFieldKey[], superseded: [] as PharmsmartFieldKey[] };
    for (const action of diffPharmsmartDetails(branch, details)) {
      if (action.action === 'fill') {
        await this.applyValue(organisationId, action.field, action.proposed);
        summary.filled.push(action.field);
        await this.deps.audit({
          organisationId,
          event: 'organisation.pharmsmart_detail_filled',
          recordType: 'Organisation',
          recordId: organisationId,
          requestId: context.requestId,
          ipHash: context.ipHash,
          surface: 'pharmacy',
          details: { field: action.field, value: formatPharmsmartValue(action.proposed) },
        });
        continue;
      }
      if (action.action === 'same') {
        if (await this.deps.changes.supersedePending(organisationId, action.field) > 0) summary.superseded.push(action.field);
        continue;
      }
      const pending = await this.deps.changes.findLatest(organisationId, action.field, 'PENDING');
      if (pending) {
        await this.deps.changes.refreshPending(pending.id, { current: action.current, proposed: action.proposed });
        if (!samePharmsmartValue(action.field, pending.proposed, action.proposed)) summary.proposed.push(action.field);
        continue;
      }
      // A value HHH already turned down (rejected, or accepted then undone) is not asked again.
      const rejected = await this.deps.changes.findLatest(organisationId, action.field, 'REJECTED');
      const reversed = await this.deps.changes.findLatest(organisationId, action.field, 'REVERSED');
      if (samePharmsmartValue(action.field, rejected?.proposed, action.proposed)
        || samePharmsmartValue(action.field, reversed?.proposed, action.proposed)) {
        continue;
      }
      await this.deps.changes.insertPending({ organisationId, field: action.field, current: action.current, proposed: action.proposed });
      summary.proposed.push(action.field);
    }
    if (summary.proposed.length > 0) {
      await this.deps.audit({
        organisationId,
        event: 'organisation.pharmsmart_change_proposed',
        recordType: 'Organisation',
        recordId: organisationId,
        requestId: context.requestId,
        ipHash: context.ipHash,
        surface: 'pharmacy',
        details: { fields: summary.proposed },
      });
    }
    return summary;
  }

  async listPending(organisationId: string) {
    const changes = await this.deps.changes.listForOrganisation(organisationId, { status: 'PENDING', limit: 50 });
    return changes.map(toPharmsmartChangeView);
  }

  /** Pending first, then the 20 most recent decisions. */
  async listForAdmin(organisationId: string) {
    const changes = await this.deps.changes.listForOrganisation(organisationId, { limit: 80 });
    const pending = changes.filter(change => change.status === 'PENDING');
    const decided = changes
      .filter(change => change.status === 'ACCEPTED' || change.status === 'REJECTED' || change.status === 'REVERSED')
      .sort((left, right) => (right.reversedAt ?? right.decidedAt ?? '').localeCompare(left.reversedAt ?? left.decidedAt ?? ''))
      .slice(0, 20);
    return { pending: pending.map(toPharmsmartChangeView), decided: decided.map(toPharmsmartChangeView) };
  }

  private async ownChange(organisationId: string, changeId: string) {
    const change = await this.deps.changes.findById(changeId);
    if (!change || change.organisationId !== organisationId) {
      throw new HttpError(404, 'This PharmSmart change was not found.', 'NOT_FOUND');
    }
    return change;
  }

  async decide(organisationId: string, changeId: string, decision: 'accept' | 'reject', actor: PharmsmartChangeActor): Promise<PharmsmartChangeView> {
    const change = await this.ownChange(organisationId, changeId);
    const field = trackedField(change.field);
    if (!field) throw new HttpError(409, 'This PharmSmart change is no longer supported.', 'PHARMSMART_FIELD_UNKNOWN');
    if (actor.role === 'PHARMACY_STAFF' && !field.pharmacyMayDecide) {
      throw new HttpError(403, 'HHH reviews this change.', 'PHARMSMART_CHANGE_ADMIN_ONLY');
    }
    const target = decision === 'accept' ? 'ACCEPTED' : 'REJECTED';
    // A second click, or a colleague deciding at the same moment: report what was decided.
    if (change.status === target) return toPharmsmartChangeView(change);
    if (change.status !== 'PENDING') {
      throw new HttpError(409, 'This change has already been decided. Refresh to see it.', 'PHARMSMART_CHANGE_DECIDED');
    }

    let previousValue: unknown = null;
    if (decision === 'accept') {
      previousValue = branchValue(change.field, await this.branch(organisationId));
      await this.applyValue(organisationId, change.field, change.proposed);
    }
    const moved = await this.deps.changes.transition(change.id, 'PENDING', {
      status: target,
      decidedByUid: actor.uid,
      decidedByRole: actor.role,
      previousValue,
    });
    // Another copy of the same field waiting (two sign-ins at once) is settled by this decision.
    await this.deps.changes.supersedePending(organisationId, change.field);
    if (moved) {
      await this.deps.audit({
        organisationId,
        actorUid: actor.uid,
        actorRole: actor.role,
        event: decision === 'accept' ? 'organisation.pharmsmart_change_accepted' : 'organisation.pharmsmart_change_rejected',
        recordType: 'PharmsmartDetailChange',
        recordId: change.id,
        requestId: actor.requestId ?? null,
        sessionHashPrefix: actor.sessionHashPrefix ?? null,
        surface: actor.surface,
        details: {
          field: change.field,
          from: formatPharmsmartValue(previousValue ?? change.current),
          to: formatPharmsmartValue(change.proposed),
        },
      });
    }
    return toPharmsmartChangeView((await this.deps.changes.findById(change.id)) ?? change);
  }

  /** Accepts every pending change this actor may decide. Admin-only fields stay for HHH. */
  async acceptAll(organisationId: string, actor: PharmsmartChangeActor) {
    const pending = await this.deps.changes.listForOrganisation(organisationId, { status: 'PENDING', limit: 50 });
    const accepted: string[] = [];
    const skipped: string[] = [];
    for (const change of pending) {
      const field = trackedField(change.field);
      if (!field || (actor.role === 'PHARMACY_STAFF' && !field.pharmacyMayDecide)) {
        skipped.push(change.id);
        continue;
      }
      await this.decide(organisationId, change.id, 'accept', actor);
      accepted.push(change.id);
    }
    return { accepted, skipped };
  }

  /**
   * HHH admin only. An accepted change is undone: the value before it goes back, if the
   * branch still holds the accepted value. A rejected change is reopened for a decision.
   */
  async reverse(organisationId: string, changeId: string, actor: PharmsmartChangeActor & { role: 'HHH_ADMIN' }): Promise<PharmsmartChangeView> {
    const change = await this.ownChange(organisationId, changeId);
    if (change.status === 'ACCEPTED') {
      const now = branchValue(change.field, await this.branch(organisationId));
      if (change.previousValue === null || !samePharmsmartValue(change.field, now, change.proposed)) {
        throw new HttpError(409, 'This detail has changed since it was accepted. Edit it on the pharmacy instead.', 'PHARMSMART_CHANGED_SINCE');
      }
      await this.applyValue(organisationId, change.field, change.previousValue);
      await this.deps.changes.transition(change.id, 'ACCEPTED', { status: 'REVERSED', reversedByUid: actor.uid });
      await this.deps.audit({
        organisationId,
        actorUid: actor.uid,
        actorRole: actor.role,
        event: 'organisation.pharmsmart_change_reversed',
        recordType: 'PharmsmartDetailChange',
        recordId: change.id,
        requestId: actor.requestId ?? null,
        sessionHashPrefix: actor.sessionHashPrefix ?? null,
        surface: actor.surface,
        details: { field: change.field, restored: formatPharmsmartValue(change.previousValue) },
      });
    } else if (change.status === 'REJECTED') {
      if (await this.deps.changes.findLatest(organisationId, change.field, 'PENDING')) {
        throw new HttpError(409, 'A newer PharmSmart value for this detail is already waiting.', 'PHARMSMART_NEWER_PENDING');
      }
      await this.deps.changes.transition(change.id, 'REJECTED', { status: 'PENDING' });
      await this.deps.audit({
        organisationId,
        actorUid: actor.uid,
        actorRole: actor.role,
        event: 'organisation.pharmsmart_change_reopened',
        recordType: 'PharmsmartDetailChange',
        recordId: change.id,
        requestId: actor.requestId ?? null,
        sessionHashPrefix: actor.sessionHashPrefix ?? null,
        surface: actor.surface,
        details: { field: change.field },
      });
    } else {
      throw new HttpError(409, 'Only an accepted or rejected change can be undone.', 'PHARMSMART_CHANGE_NOT_REVERSIBLE');
    }
    return toPharmsmartChangeView((await this.deps.changes.findById(change.id)) ?? change);
  }
}
