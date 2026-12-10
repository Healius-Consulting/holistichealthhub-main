import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ZodError } from 'zod';
import { HttpError } from '../../domain/common/errors.js';
import type { OrganisationRecord } from '../../repositories/ports/organisation.port.js';
import {
  resolveOrganisationStatusChange,
  updateAdminOrganisationDetails,
  updateOrganisationInputSchema,
  updatePharmacyBrandSettings,
} from './admin-update.js';

const organisation: OrganisationRecord = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  companyId: null,
  name: 'Eligible Pharmacy Ltd',
  tradingName: 'Eligible Pharmacy',
  gphcNumber: '9012345',
  superintendentName: 'Test Pharmacist',
  mainContactName: 'Alex Admin',
  mainContactPhone: '0115 000 0000',
  mainContactEmail: 'pharmacy@example.test',
  address: '1 High Street, Nottingham, NG1 1AA',
  addressLine1: '1 High Street',
  addressLine2: null,
  locality: 'Nottingham',
  county: null,
  postcode: 'NG1 1AA',
  latitude: 52.95,
  longitude: -1.15,
  primaryColour: '#12372d',
  logoText: 'EP',
  status: 'ONBOARDING',
  classification: 'STANDARD',
  portalName: 'Eligible Pharmacy',
  intakeEnabled: true,
  prescriptionEnabled: true,
  paymentsEnabled: true,
  supplierOrdersEnabled: true,
  patientsEnabled: true,
  resourcesEnabled: true,
  worldpayEnabled: false,
  defaultPaymentRoute: 'MANUAL',
  pharmacyDeliveryEnabled: false,
  autoPlacementEnabled: false,
  gdprComplianceFlag: true,
  pausedReason: null,
  pausedAt: null,
  version: 1,
  archivedAt: null,
};

function createRepos(current: OrganisationRecord | null = organisation, others: Array<Pick<OrganisationRecord, 'id' | 'name' | 'tradingName' | 'gphcNumber'>> = []) {
  let stored = current;
  const gphcMoves: Array<{ organisationId: string; from: string; to: string }> = [];
  const profileUpdates: unknown[] = [];
  const brandUpdates: unknown[] = [];
  const statusUpdates: unknown[] = [];
  const emailVisibility: boolean[] = [];
  const createdDomains: string[] = [];
  const deletedDomains: string[] = [];
  const directoryUpserts: unknown[] = [];
  const odsUpdates: Array<string | null> = [];

  return {
    gphcMoves,
    odsUpdates,
    profileUpdates,
    brandUpdates,
    statusUpdates,
    emailVisibility,
    createdDomains,
    deletedDomains,
    directoryUpserts,
    organisationRepo: {
      async findOrganisationById() {
        return stored;
      },
      async listOrganisations() {
        return [...(stored ? [stored] : []), ...others] as OrganisationRecord[];
      },
      async updateOrganisationProfile(_id: string, input: Partial<OrganisationRecord> & { superintendentName?: string }) {
        if (!stored) return;
        stored = {
          ...stored,
          ...input,
          superintendentName: input.superintendentName ?? stored.superintendentName,
        };
        profileUpdates.push(input);
      },
      async updateOrganisationBrand(_id: string, input: { primaryColour: string; logoText: string; portalName: string }) {
        if (!stored) return;
        stored = { ...stored, ...input };
        brandUpdates.push(input);
      },
      async updateOrganisationStatus(_id: string, status: OrganisationRecord['status']) {
        if (!stored) return;
        stored = { ...stored, status };
        statusUpdates.push(status);
      },
      async updateOrganisationOdsCode(_id: string, odsCode: string | null) {
        if (!stored) return;
        stored = { ...stored, odsCode };
        odsUpdates.push(odsCode);
      },
      async updateOrganisationShowEmailToPatients(_id: string, show: boolean) {
        if (!stored) return;
        stored = { ...stored, showEmailToPatients: show };
        emailVisibility.push(show);
      },
      async listOrganisationDomains() {
        return [{ id: 'domain-1', hostname: 'old.example' }];
      },
      async deleteOrganisationDomain(id: string) {
        deletedDomains.push(id);
      },
      async createOrganisationDomain(_id: string, hostname: string) {
        createdDomains.push(hostname);
      },
    },
    directoryRepo: {
      async upsertProfile(input: unknown) {
        directoryUpserts.push(input);
      },
    },
    normaliseHostname: (value: string) => value.toLowerCase(),
    onboardingRequests: {
      async moveGphc(input: { organisationId: string; from: string; to: string }) {
        gphcMoves.push(input);
        return 1;
      },
    },
  };
}

describe('updateOrganisationInputSchema', () => {
  it('accepts the admin edit form payload', () => {
    const parsed = updateOrganisationInputSchema.parse({
      name: 'Eligible Pharmacy Ltd',
      tradingName: 'Eligible Pharmacy',
      gphcNumber: '9012345',
      superintendent: 'Test Pharmacist',
      companyNumber: '12345678',
      mainContactName: 'Alex Admin',
      mainContactPhone: '0115 000 0000',
      mainContactEmail: 'pharmacy@example.test',
      address: '1 High Street, Nottingham, NG1 1AA',
      websiteDomains: ['eligible.example'],
      status: 'onboarding',
      logoText: 'EP',
      primaryColour: '#12372D',
      portalName: 'Eligible Pharmacy Ltd',
    });
    assert.equal(parsed.companyNumber, '12345678');
    assert.equal(parsed.status, 'onboarding');
  });

  it('rejects integration and credential fields', () => {
    assert.throws(() => updateOrganisationInputSchema.parse({
      name: 'Eligible Pharmacy Ltd',
      curaleafCustomerId: 'secret-customer',
    }), ZodError);
    assert.throws(() => updateOrganisationInputSchema.parse({
      name: 'Eligible Pharmacy Ltd',
      worldpayMerchantId: 'merchant',
    }), ZodError);
    assert.throws(() => updateOrganisationInputSchema.parse({
      defaultPaymentRoute: 'worldpay',
    }), ZodError);
  });
});

describe('resolveOrganisationStatusChange', () => {
  it('keeps live and intake_live when the form resubmits the current status', () => {
    assert.equal(resolveOrganisationStatusChange('LIVE', 'live'), null);
    assert.equal(resolveOrganisationStatusChange('INTAKE_LIVE', 'intake_live'), null);
    assert.equal(resolveOrganisationStatusChange('INTAKE_LIVE', 'onboarding'), null);
  });

  it('rejects flipping a pharmacy to live or intake_live', () => {
    assert.throws(
      () => resolveOrganisationStatusChange('ONBOARDING', 'live'),
      (error: unknown) => error instanceof HttpError && error.code === 'ACTIVATION_ACTION_REQUIRED' && error.statusCode === 409,
    );
    assert.throws(
      () => resolveOrganisationStatusChange('ONBOARDING', 'intake_live'),
      (error: unknown) => error instanceof HttpError && error.code === 'ACTIVATION_ACTION_REQUIRED',
    );
  });

  it('allows pause and explicit onboarding revert from live', () => {
    assert.equal(resolveOrganisationStatusChange('LIVE', 'paused'), 'PAUSED');
    assert.equal(resolveOrganisationStatusChange('LIVE', 'onboarding'), 'ONBOARDING');
    assert.equal(resolveOrganisationStatusChange('PAUSED', 'paused'), null);
  });

  it('leaves a hold to the onboarding request\'s own admin action', () => {
    for (const requested of ['onboarding', 'paused', 'live'] as const) {
      assert.throws(
        () => resolveOrganisationStatusChange('ON_HOLD', requested),
        (error: unknown) => error instanceof HttpError && error.code === 'ON_HOLD_ACTION_REQUIRED' && error.statusCode === 409,
      );
    }
  });
});

describe('updateAdminOrganisationDetails', () => {
  it('corrects the GPhC on the branch and its onboarding request together', async () => {
    const deps = createRepos();
    const result = await updateAdminOrganisationDetails(organisation.id, { gphcNumber: ' 1033340 ' }, deps);
    assert.equal(result.organisation.gphcNumber, '1033340');
    assert.equal(result.requestsMoved, 1);
    assert.equal(result.gphcChangedFrom, organisation.gphcNumber, 'the route moves the ClickUp card from this number');
    assert.deepEqual(deps.gphcMoves, [{ organisationId: organisation.id, from: organisation.gphcNumber, to: '1033340' }]);
  });

  it('leaves the onboarding request alone when the GPhC is resubmitted unchanged', async () => {
    const deps = createRepos();
    const result = await updateAdminOrganisationDetails(organisation.id, { gphcNumber: ` ${organisation.gphcNumber} `, name: 'Renamed Pharmacy Ltd' }, deps);
    assert.equal(result.requestsMoved, 0);
    assert.equal(result.gphcChangedFrom, null);
    assert.deepEqual(deps.gphcMoves, []);
  });

  it('refuses a GPhC another branch already has, naming it, and changes nothing', async () => {
    const deps = createRepos(organisation, [{ id: 'other-branch', name: 'Lansdales Pharma Limited', tradingName: 'Lansdales', gphcNumber: '1033340' }]);
    await assert.rejects(
      () => updateAdminOrganisationDetails(organisation.id, { gphcNumber: '1033 340', name: 'Renamed Pharmacy Ltd' }, deps),
      (error: unknown) => error instanceof HttpError && error.statusCode === 409 && error.code === 'GPHC_ALREADY_ON_PLATFORM' && /Lansdales/.test(error.message),
    );
    assert.deepEqual([deps.profileUpdates, deps.gphcMoves], [[], []]);
  });

  it('updates profile, brand and domains and returns the organisation', async () => {
    const deps = createRepos();
    const result = await updateAdminOrganisationDetails(organisation.id, {
      name: 'Renamed Pharmacy Ltd',
      tradingName: 'Renamed Pharmacy',
      gphcNumber: '9012345',
      superintendent: 'Test Pharmacist',
      companyNumber: 'ignored',
      mainContactName: 'Alex Admin',
      mainContactPhone: '0115 000 0000',
      mainContactEmail: 'pharmacy@example.test',
      address: '2 Market Street, Nottingham, NG1 1AA',
      websiteDomains: ['new.example'],
      status: 'onboarding',
      logoText: 'RP',
      primaryColour: '#0F766E',
      portalName: 'Renamed Pharmacy Ltd',
    }, deps);

    assert.equal(result.organisation.name, 'Renamed Pharmacy Ltd');
    assert.equal(result.organisation.logoText, 'RP');
    assert.equal(result.organisation.primaryColour, '#0f766e');
    assert.deepEqual(result.changedFields.includes('companyNumber'), false);
    assert.equal(deps.profileUpdates.length, 1);
    assert.equal((deps.profileUpdates[0] as { address: string }).address, '2 Market Street, Nottingham, NG1 1AA');
    assert.equal((deps.profileUpdates[0] as { addressLine1: string }).addressLine1, '2 Market Street');
    assert.equal(deps.brandUpdates.length, 1);
    assert.deepEqual(deps.deletedDomains, ['domain-1']);
    assert.deepEqual(deps.createdDomains, ['new.example']);
    assert.equal(deps.directoryUpserts.length, 1);
    assert.deepEqual(deps.statusUpdates, []);
  });

  it('sets the ODS code tidied up, clears it with an empty value, and refuses a malformed one', async () => {
    const deps = createRepos();
    const set = await updateAdminOrganisationDetails(organisation.id, { odsCode: ' fa 123 ' }, deps);
    assert.equal(set.organisation.odsCode, 'FA123');
    assert.deepEqual(set.changedFields, ['odsCode']);
    await updateAdminOrganisationDetails(organisation.id, { odsCode: 'FA123' }, deps);
    assert.deepEqual(deps.odsUpdates, ['FA123'], 'an unchanged code is not written again');
    await updateAdminOrganisationDetails(organisation.id, { odsCode: '' }, deps);
    assert.deepEqual(deps.odsUpdates, ['FA123', null]);
    await assert.rejects(updateAdminOrganisationDetails(organisation.id, { odsCode: 'FA-12!' }, createRepos()), ZodError);
  });

  it('rejects flipping status to live', async () => {
    const deps = createRepos();
    await assert.rejects(
      () => updateAdminOrganisationDetails(organisation.id, { status: 'live' }, deps),
      (error: unknown) => error instanceof HttpError && error.code === 'ACTIVATION_ACTION_REQUIRED',
    );
    assert.deepEqual(deps.statusUpdates, []);
  });

  it('does not let HHH admin change whether patients see the pharmacy email', async () => {
    const deps = createRepos();
    await assert.rejects(() => updateAdminOrganisationDetails(organisation.id, { showEmailToPatients: true }, deps));
    assert.deepEqual(deps.emailVisibility, []);
  });

  it('returns NOT_FOUND for an unknown organisation', async () => {
    const deps = createRepos(null);
    await assert.rejects(
      () => updateAdminOrganisationDetails(organisation.id, { name: 'Missing Pharmacy Ltd' }, deps),
      (error: unknown) => error instanceof HttpError && error.code === 'NOT_FOUND' && error.statusCode === 404,
    );
  });
});

describe('updatePharmacyBrandSettings (FB-17)', () => {
  it('lets the pharmacy set its brand colour and website domains, and nothing else', async () => {
    const repos = createRepos();
    const result = await updatePharmacyBrandSettings(organisation.id, { primaryColour: '#AA3366', websiteDomains: ['Shop.Example'] }, repos);
    assert.deepEqual(repos.brandUpdates, [{ primaryColour: '#aa3366', logoText: 'EP', portalName: 'Eligible Pharmacy' }]);
    assert.deepEqual(repos.createdDomains, ['shop.example']);
    assert.deepEqual(repos.deletedDomains, ['domain-1']);
    assert.deepEqual(result.changedFields, ['primaryColour', 'websiteDomains']);
    await assert.rejects(updatePharmacyBrandSettings(organisation.id, { logoText: 'XX' }, createRepos()), ZodError);
    await assert.rejects(updatePharmacyBrandSettings(organisation.id, { status: 'live' }, createRepos()), ZodError);
    await assert.rejects(updatePharmacyBrandSettings(organisation.id, {}, createRepos()), ZodError);
  });
});
