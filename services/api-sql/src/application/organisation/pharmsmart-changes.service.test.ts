import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatOrganisationAddress } from '../../domain/geography/address.js';
import type { PharmsmartDetails, PharmsmartFieldKey } from '../../domain/organisation/pharmsmart-details.js';
import type { AppendAuditInput } from '../../repositories/ports/identity.port.js';
import type { OrganisationRecord, UpdateOrganisationProfileInput } from '../../repositories/ports/organisation.port.js';
import type {
  PharmsmartChangeStatus,
  PharmsmartChangesRepositoryPort,
  PharmsmartDetailChangeRecord,
} from '../../repositories/ports/pharmsmart-changes.port.js';
import { PharmsmartChangesService, type PharmsmartChangeActor } from './pharmsmart-changes.service.js';

const BRANCH = 'a0f1c2d3-0000-4000-8000-000000000001';
const OTHER = 'a0f1c2d3-0000-4000-8000-000000000002';

const staff: PharmsmartChangeActor = { uid: 'staff-1', role: 'PHARMACY_STAFF', surface: 'pharmacy' };
const admin: PharmsmartChangeActor & { role: 'HHH_ADMIN' } = { uid: 'admin-1', role: 'HHH_ADMIN', surface: 'admin' };

function organisation(overrides: Partial<OrganisationRecord> = {}): OrganisationRecord {
  return {
    id: BRANCH,
    name: 'Combe Down Pharmacy',
    tradingName: 'Combe Down Ltd',
    gphcNumber: '1028845',
    superintendentName: 'Amina Khan',
    address: '1 High Street, Bath, BA2 5EP',
    addressLine1: '1 High Street',
    addressLine2: null,
    locality: 'Bath',
    county: 'Somerset',
    postcode: 'BA2 5EP',
    odsCode: 'FA123',
    mainContactName: null,
    mainContactPhone: null,
    mainContactEmail: null,
    pharmacyPhone: null,
    pharmacyEmail: 'shop@pharmacy.test',
    status: 'ACTIVE',
    ...overrides,
  } as OrganisationRecord;
}

function details(overrides: Partial<PharmsmartDetails> = {}): PharmsmartDetails {
  return {
    tradingName: 'Combe Down Pharmacy',
    address1: '1 High Street',
    address2: null,
    address3: null,
    town: 'Bath',
    postcode: 'BA2 5EP',
    odsCode: 'FA123',
    gphcNumber: '1028845',
    ...overrides,
  };
}

class MemoryChanges implements PharmsmartChangesRepositoryPort {
  rows: PharmsmartDetailChangeRecord[] = [];
  private clock = 0;
  private tick() {
    this.clock += 1;
    return new Date(Date.UTC(2026, 11, 8, 9, 0, this.clock)).toISOString();
  }

  async findById(id: string) {
    return this.rows.find(row => row.id === id) ?? null;
  }

  async listForOrganisation(organisationId: string, options: { status?: PharmsmartChangeStatus; limit?: number } = {}) {
    return this.rows
      .filter(row => row.organisationId === organisationId && (!options.status || row.status === options.status))
      .sort((left, right) => right.lastSeenAt.localeCompare(left.lastSeenAt))
      .slice(0, options.limit ?? 50);
  }

  async findLatest(organisationId: string, field: PharmsmartFieldKey, status: PharmsmartChangeStatus) {
    return (await this.listForOrganisation(organisationId, { status })).find(row => row.field === field) ?? null;
  }

  async countPendingByOrganisation() {
    const counts = new Map<string, number>();
    for (const row of this.rows.filter(row => row.status === 'PENDING')) {
      counts.set(row.organisationId, (counts.get(row.organisationId) ?? 0) + 1);
    }
    return counts;
  }

  async insertPending(input: { organisationId: string; field: PharmsmartFieldKey; current: unknown; proposed: unknown }) {
    const at = this.tick();
    this.rows.push({
      id: `change-${this.rows.length + 1}`,
      organisationId: input.organisationId,
      field: input.field,
      current: input.current,
      proposed: input.proposed,
      status: 'PENDING',
      firstSeenAt: at,
      lastSeenAt: at,
      decidedAt: null,
      decidedByUid: null,
      decidedByRole: null,
      previousValue: null,
      reversedAt: null,
      reversedByUid: null,
    });
  }

  async refreshPending(id: string, input: { current: unknown; proposed: unknown }) {
    const row = this.rows.find(candidate => candidate.id === id && candidate.status === 'PENDING');
    if (row) Object.assign(row, { current: input.current, proposed: input.proposed, lastSeenAt: this.tick() });
  }

  async transition(id: string, from: PharmsmartChangeStatus, to: Parameters<PharmsmartChangesRepositoryPort['transition']>[2]) {
    const row = this.rows.find(candidate => candidate.id === id && candidate.status === from);
    if (!row) return false;
    const at = this.tick();
    if (from === 'ACCEPTED' && to.status === 'REVERSED') {
      Object.assign(row, { status: 'REVERSED', reversedAt: at, reversedByUid: to.reversedByUid ?? null });
    } else if (from === 'REJECTED' && to.status === 'PENDING') {
      Object.assign(row, { status: 'PENDING', decidedAt: null, decidedByUid: null, decidedByRole: null, lastSeenAt: at });
    } else {
      Object.assign(row, {
        status: to.status,
        decidedAt: at,
        decidedByUid: to.decidedByUid ?? null,
        decidedByRole: to.decidedByRole ?? null,
        previousValue: to.previousValue ?? null,
      });
    }
    return true;
  }

  async supersedePending(organisationId: string, field: PharmsmartFieldKey) {
    let count = 0;
    for (const row of this.rows) {
      if (row.organisationId === organisationId && row.field === field && row.status === 'PENDING') {
        Object.assign(row, { status: 'SUPERSEDED', decidedAt: this.tick() });
        count += 1;
      }
    }
    return count;
  }
}

function harness(branch = organisation(), others: OrganisationRecord[] = []) {
  const changes = new MemoryChanges();
  const audit: AppendAuditInput[] = [];
  const directory: unknown[] = [];
  const state = { branch };
  const service = new PharmsmartChangesService({
    changes,
    organisations: {
      findOrganisationById: async id => (id === state.branch.id ? state.branch : others.find(other => other.id === id) ?? null),
      listOrganisations: async () => [state.branch, ...others],
      updateOrganisationProfile: async (_id, profile) => {
        state.branch = { ...state.branch, ...profile };
      },
      updateOrganisationOdsCode: async (_id, odsCode) => {
        state.branch = { ...state.branch, odsCode };
      },
    },
    directory: { upsertProfile: async input => { directory.push(input); } },
    audit: async input => { audit.push(input); },
    // The real builder geocodes a new postcode; here it only merges.
    buildProfileUpdate: async (current, input): Promise<UpdateOrganisationProfileInput> => {
      const addressLine1 = input.addressLine1 ?? current.addressLine1 ?? null;
      const addressLine2 = input.addressLine2 ?? current.addressLine2 ?? null;
      const locality = input.locality ?? current.locality ?? null;
      const postcode = input.postcode ?? current.postcode ?? null;
      return {
        tradingName: input.tradingName ?? current.tradingName,
        name: input.name ?? current.name,
        gphcNumber: input.gphcNumber ?? current.gphcNumber,
        superintendentName: current.superintendentName,
        address: formatOrganisationAddress({ addressLine1, addressLine2, locality, county: current.county ?? null, postcode }),
        addressLine1,
        addressLine2,
        locality,
        county: current.county ?? null,
        postcode,
        latitude: null,
        longitude: null,
        mainContactName: current.mainContactName,
        mainContactPhone: current.mainContactPhone,
        mainContactEmail: current.mainContactEmail,
        pharmacyPhone: current.pharmacyPhone ?? null,
        pharmacyEmail: current.pharmacyEmail ?? null,
      };
    },
  });
  return { service, changes, audit, directory, state };
}

const signIn = { requestId: 'req-1', ipHash: 'ip-1' };
const moved = { address1: '2 Church Road', town: 'Bath', postcode: 'BA2 5EQ' };

async function rejects(promise: Promise<unknown>, statusCode: number, code: string) {
  await assert.rejects(promise, (error: { statusCode?: number; code?: string }) => {
    assert.equal(error.statusCode, statusCode);
    assert.equal(error.code, code);
    return true;
  });
}

describe('PharmSmart detail changes at sign-in', () => {
  it('fills a blank ODS code straight away and audits it', async () => {
    const { service, state, changes, audit } = harness(organisation({ odsCode: null }));
    const summary = await service.recordFromSso(BRANCH, details(), signIn);
    assert.deepEqual(summary, { filled: ['odsCode'], proposed: [], superseded: [] });
    assert.equal(state.branch.odsCode, 'FA123');
    assert.equal(changes.rows.length, 0);
    assert.deepEqual(audit.map(entry => entry.event), ['organisation.pharmsmart_detail_filled']);
  });

  it('records a new address once, and a later sign-in refreshes it rather than adding another', async () => {
    const { service, changes, state, audit } = harness();
    await service.recordFromSso(BRANCH, details(moved), signIn);
    await service.recordFromSso(BRANCH, details(moved), signIn);
    assert.equal(changes.rows.length, 1);
    assert.equal(changes.rows[0]?.status, 'PENDING');
    assert.equal(changes.rows[0]?.field, 'address');
    assert.equal(state.branch.addressLine1, '1 High Street', 'nothing changes until someone accepts');
    assert.deepEqual(audit.map(entry => entry.event), ['organisation.pharmsmart_change_proposed']);
  });

  it('does not ask again about a value the pharmacy rejected', async () => {
    const { service, changes } = harness();
    await service.recordFromSso(BRANCH, details(moved), signIn);
    await service.decide(BRANCH, 'change-1', 'reject', staff);
    const again = await service.recordFromSso(BRANCH, details({ ...moved, postcode: 'ba2 5eq' }), signIn);
    assert.deepEqual(again.proposed, []);
    assert.equal(changes.rows.length, 1);
    const different = await service.recordFromSso(BRANCH, details({ ...moved, address1: '3 Church Road' }), signIn);
    assert.deepEqual(different.proposed, ['address']);
  });

  it('settles a pending change when HHH already holds the value', async () => {
    const { service, changes, state } = harness();
    await service.recordFromSso(BRANCH, details(moved), signIn);
    state.branch = { ...state.branch, addressLine1: '2 Church Road', postcode: 'BA2 5EQ' };
    const summary = await service.recordFromSso(BRANCH, details(moved), signIn);
    assert.deepEqual(summary.superseded, ['address']);
    assert.equal(changes.rows[0]?.status, 'SUPERSEDED');
  });
});

describe('Deciding PharmSmart detail changes', () => {
  it('an accept writes the address, keeps the county, syncs the finder and remembers the old value', async () => {
    const { service, state, directory, audit } = harness();
    await service.recordFromSso(BRANCH, details({ ...moved, address2: 'Combe Down' }), signIn);
    const view = await service.decide(BRANCH, 'change-1', 'accept', staff);
    assert.equal(view.status, 'ACCEPTED');
    assert.equal(view.decidedBy, 'pharmacy');
    assert.equal(state.branch.addressLine1, '2 Church Road');
    assert.equal(state.branch.addressLine2, 'Combe Down');
    assert.equal(state.branch.postcode, 'BA2 5EQ');
    assert.equal(state.branch.county, 'Somerset');
    assert.equal(state.branch.address, '2 Church Road, Combe Down, Bath, Somerset, BA2 5EQ');
    assert.equal(directory.length, 1);
    assert.equal(audit.at(-1)?.event, 'organisation.pharmsmart_change_accepted');
    assert.equal(audit.at(-1)?.actorRole, 'PHARMACY_STAFF');
  });

  it('a second click on the same decision changes nothing', async () => {
    const { service, audit } = harness();
    await service.recordFromSso(BRANCH, details({ tradingName: 'Combe Down Chemist' }), signIn);
    await service.decide(BRANCH, 'change-1', 'accept', staff);
    const before = audit.length;
    const again = await service.decide(BRANCH, 'change-1', 'accept', staff);
    assert.equal(again.status, 'ACCEPTED');
    assert.equal(audit.length, before);
    await rejects(service.decide(BRANCH, 'change-1', 'reject', admin), 409, 'PHARMSMART_CHANGE_DECIDED');
  });

  it('pharmacy staff cannot decide a GPhC change or another branch\'s change', async () => {
    const { service } = harness();
    await service.recordFromSso(BRANCH, details({ gphcNumber: '1099999' }), signIn);
    await rejects(service.decide(BRANCH, 'change-1', 'accept', staff), 403, 'PHARMSMART_CHANGE_ADMIN_ONLY');
    await rejects(service.decide(OTHER, 'change-1', 'accept', staff), 404, 'NOT_FOUND');
  });

  it('accept all takes what the pharmacy may decide and leaves the GPhC for HHH', async () => {
    const { service, changes, state } = harness();
    await service.recordFromSso(BRANCH, details({ ...moved, tradingName: 'Combe Down Chemist', gphcNumber: '1099999' }), signIn);
    const result = await service.acceptAll(BRANCH, staff);
    assert.equal(result.accepted.length, 2);
    assert.equal(result.skipped.length, 1);
    assert.equal(state.branch.name, 'Combe Down Chemist');
    assert.equal(state.branch.gphcNumber, '1028845');
    assert.deepEqual(changes.rows.filter(row => row.status === 'PENDING').map(row => row.field), ['gphcNumber']);
  });

  it('HHH refuses a GPhC that another branch already holds', async () => {
    const { service, state } = harness(organisation(), [organisation({ id: OTHER, gphcNumber: '1099999' })]);
    await service.recordFromSso(BRANCH, details({ gphcNumber: '1099999' }), signIn);
    await rejects(service.decide(BRANCH, 'change-1', 'accept', admin), 409, 'GPHC_ALREADY_ON_PLATFORM');
    assert.equal(state.branch.gphcNumber, '1028845');
  });
});

describe('Undoing PharmSmart detail changes (HHH admin)', () => {
  it('an undo puts the old value back', async () => {
    const { service, state, audit } = harness();
    await service.recordFromSso(BRANCH, details({ tradingName: 'Combe Down Chemist' }), signIn);
    await service.decide(BRANCH, 'change-1', 'accept', staff);
    const view = await service.reverse(BRANCH, 'change-1', admin);
    assert.equal(view.status, 'REVERSED');
    assert.equal(state.branch.name, 'Combe Down Pharmacy');
    assert.equal(audit.at(-1)?.event, 'organisation.pharmsmart_change_reversed');
  });

  it('refuses to undo once the detail has been edited since', async () => {
    const { service, state } = harness();
    await service.recordFromSso(BRANCH, details({ tradingName: 'Combe Down Chemist' }), signIn);
    await service.decide(BRANCH, 'change-1', 'accept', staff);
    state.branch = { ...state.branch, name: 'Combe Down Health' };
    await rejects(service.reverse(BRANCH, 'change-1', admin), 409, 'PHARMSMART_CHANGED_SINCE');
    assert.equal(state.branch.name, 'Combe Down Health');
  });

  it('reopens a rejected change, unless a newer value is already waiting', async () => {
    const { service, changes } = harness();
    await service.recordFromSso(BRANCH, details({ tradingName: 'Combe Down Chemist' }), signIn);
    await service.decide(BRANCH, 'change-1', 'reject', staff);
    const reopened = await service.reverse(BRANCH, 'change-1', admin);
    assert.equal(reopened.status, 'PENDING');
    await service.decide(BRANCH, 'change-1', 'reject', admin);
    await service.recordFromSso(BRANCH, details({ tradingName: 'Combe Down Health' }), signIn);
    assert.equal(changes.rows.length, 2);
    await rejects(service.reverse(BRANCH, 'change-1', admin), 409, 'PHARMSMART_NEWER_PENDING');
  });

  it('lists pending changes and recent decisions for admin', async () => {
    const { service } = harness();
    await service.recordFromSso(BRANCH, details({ ...moved, tradingName: 'Combe Down Chemist' }), signIn);
    await service.decide(BRANCH, 'change-1', 'reject', staff);
    const list = await service.listForAdmin(BRANCH);
    assert.deepEqual(list.pending.map(change => change.field), ['address']);
    assert.deepEqual(list.decided.map(change => [change.field, change.status, change.decidedBy]), [['pharmacyName', 'REJECTED', 'pharmacy']]);
    assert.equal(list.pending[0]?.proposed, '2 Church Road, Bath, BA2 5EQ');
  });
});
