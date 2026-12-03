import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { OrganisationRecord } from '../../repositories/ports/organisation.port.js';
import { canAcceptPublicIntake, canActivateReferredPatient, canReceiveReferral, pharmacyIntakeDirectoryAccess, pharmacyOperationalAccess, pharmacyPortalRecordAccess, pharmacyWorkspaceMode } from './access.js';

const organisation: OrganisationRecord = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', companyId: null, name: 'Eligible Pharmacy',
  tradingName: 'Eligible Pharmacy', gphcNumber: '9012345', superintendentName: 'Test Pharmacist',
  mainContactName: null, mainContactPhone: null, mainContactEmail: null, address: 'Test address',
  addressLine1: null, addressLine2: null, locality: null, county: null, postcode: null, latitude: null, longitude: null,
  primaryColour: '#12372d', logoText: 'EP', status: 'LIVE', classification: 'STANDARD',
  portalName: 'Eligible Pharmacy', intakeEnabled: true, prescriptionEnabled: true, paymentsEnabled: true,
  supplierOrdersEnabled: true, patientsEnabled: true, resourcesEnabled: true, worldpayEnabled: false,
  defaultPaymentRoute: 'MANUAL', pharmacyDeliveryEnabled: false, autoPlacementEnabled: false, gdprComplianceFlag: true,
  pausedReason: null, pausedAt: null, version: 1, archivedAt: null,
};

describe('pharmacy intake access', () => {
  it('lets public tokens and HHH assignment work from Day-0 onboarding', () => {
    assert.equal(canAcceptPublicIntake({ ...organisation, status: 'ONBOARDING' }), true);
    assert.equal(canReceiveReferral({ ...organisation, status: 'ONBOARDING' }), true);
    assert.equal(canAcceptPublicIntake(organisation), true);
    assert.equal(canReceiveReferral(organisation), true);
    assert.equal(canReceiveReferral({ ...organisation, status: 'INTAKE_LIVE' }), true);
    assert.equal(canReceiveReferral({ ...organisation, classification: 'ALLOCATION_HOLDING' }), true);
    assert.equal(canReceiveReferral({ ...organisation, classification: 'TRAINING' }), true);
    assert.equal(canReceiveReferral({ ...organisation, status: 'PAUSED' }), false);
    assert.equal(canAcceptPublicIntake({ ...organisation, status: 'ONBOARDING', intakeEnabled: false }), false);
    assert.equal(canAcceptPublicIntake({ ...organisation, gphcNumber: 'TRAINING-PHARM1', status: 'ONBOARDING' }), false);
    assert.equal(canAcceptPublicIntake({ ...organisation, gphcNumber: 'TRAINING-PHARM1', status: 'LIVE' }), true);
  });

  it('gives a branch on hold no intake and no access, even with intake left on', () => {
    const closed = { ...organisation, status: 'ON_HOLD' as const, intakeEnabled: true };
    assert.equal(canAcceptPublicIntake(closed), false);
    assert.equal(canReceiveReferral(closed), false);
    assert.equal(canActivateReferredPatient(closed), false);
    assert.equal(pharmacyOperationalAccess(closed), false);
    assert.deepEqual(pharmacyPortalRecordAccess(closed), { patients: false, orders: false, pendingEnquiries: false });
    assert.equal(pharmacyWorkspaceMode(closed), 'paused');
    // Test pharmacies are always on, but not once closed.
    assert.equal(pharmacyOperationalAccess({ ...closed, id: '70913a30-71c3-4a41-952e-d532927af58c' }), false);
  });

  it('withholds pharmacy workspace data until go-live', () => {
    assert.equal(pharmacyOperationalAccess(organisation), true);
    assert.equal(pharmacyOperationalAccess({ ...organisation, classification: 'ALLOCATION_HOLDING' }), true);
    assert.equal(pharmacyOperationalAccess({ ...organisation, status: 'INTAKE_LIVE' }), false);
    assert.equal(pharmacyOperationalAccess({ ...organisation, status: 'ONBOARDING' }), false);
    assert.equal(pharmacyOperationalAccess({ ...organisation, classification: 'TRAINING' }), true);
    assert.equal(pharmacyOperationalAccess({
      ...organisation,
      id: '70913a30-71c3-4a41-952e-d532927af58c',
      classification: 'TRAINING',
      status: 'ONBOARDING',
    }), true);
    assert.equal(pharmacyOperationalAccess({ ...organisation, status: 'PAUSED' }), false);
    assert.equal(canActivateReferredPatient(organisation), true);
    assert.equal(canActivateReferredPatient({ ...organisation, status: 'PAUSED' }), false);
    assert.equal(pharmacyOperationalAccess({ ...organisation, status: 'OFFBOARDED' }), false);
    assert.equal(canActivateReferredPatient({ ...organisation, status: 'OFFBOARDED' }), false);
    assert.equal(canReceiveReferral({ ...organisation, status: 'OFFBOARDED' }), false);
    assert.equal(canActivateReferredPatient({ ...organisation, status: 'ONBOARDING' }), true);
    assert.equal(canActivateReferredPatient({ ...organisation, status: 'INTAKE_LIVE' }), true);
    assert.equal(canActivateReferredPatient({ ...organisation, classification: 'TRAINING' }), true);
    assert.equal(canActivateReferredPatient({
      ...organisation,
      id: '70913a30-71c3-4a41-952e-d532927af58c',
      name: 'Primary Branch',
      tradingName: 'Primary Pharmacy',
      status: 'ONBOARDING',
      gphcNumber: 'TRAINING-PRIMARY',
    }), true);
    assert.equal(pharmacyWorkspaceMode({ ...organisation, status: 'ONBOARDING' }), 'training');
    assert.equal(pharmacyWorkspaceMode({ ...organisation, status: 'INTAKE_LIVE' }), 'training');
    assert.equal(pharmacyWorkspaceMode(organisation), 'test');
    assert.equal(pharmacyWorkspaceMode(organisation, { curaleafProduction: true }), 'live');
    assert.equal(pharmacyWorkspaceMode({
      ...organisation,
      id: '70913a30-71c3-4a41-952e-d532927af58c',
      status: 'ONBOARDING',
    }), 'test');
    assert.equal(pharmacyWorkspaceMode({
      ...organisation,
      id: '70913a30-71c3-4a41-952e-d532927af58c',
      status: 'ONBOARDING',
    }, { curaleafProduction: true }), 'live');
    assert.equal(pharmacyWorkspaceMode({ ...organisation, classification: 'ALLOCATION_HOLDING', status: 'ONBOARDING' }), 'test');
    assert.equal(pharmacyWorkspaceMode({ ...organisation, classification: 'ALLOCATION_HOLDING', status: 'ONBOARDING' }, { curaleafProduction: true }), 'live');
    assert.equal(pharmacyWorkspaceMode({ ...organisation, status: 'PAUSED' }), 'paused');
    assert.equal(pharmacyIntakeDirectoryAccess({ ...organisation, status: 'ONBOARDING' }), true);
    assert.equal(pharmacyIntakeDirectoryAccess({
      ...organisation,
      id: '70913a30-71c3-4a41-952e-d532927af58c',
      name: 'Primary Branch',
      status: 'ONBOARDING',
    }), true);
    const onboarding = pharmacyPortalRecordAccess({ ...organisation, status: 'ONBOARDING' });
    assert.deepEqual(onboarding, { patients: true, orders: false, pendingEnquiries: true });
    const platformTest = pharmacyPortalRecordAccess({
      ...organisation,
      id: '70913a30-71c3-4a41-952e-d532927af58c',
      name: 'Primary Branch',
      status: 'ONBOARDING',
    });
    assert.deepEqual(platformTest, { patients: true, orders: true, pendingEnquiries: true });
    const paused = pharmacyPortalRecordAccess({ ...organisation, status: 'PAUSED' });
    assert.deepEqual(paused, { patients: false, orders: false, pendingEnquiries: false });
    const offboarded = pharmacyPortalRecordAccess({ ...organisation, status: 'OFFBOARDED' });
    assert.deepEqual(offboarded, { patients: false, orders: false, pendingEnquiries: false });
  });
});
