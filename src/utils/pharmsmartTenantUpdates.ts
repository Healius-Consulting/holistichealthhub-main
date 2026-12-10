import type { PharmacyTenant } from '../context/AppContext';
import type { PortalOrganisation } from '../shared/contracts';

/** The branch fields a PharmSmart decision can change, for the app's copy of the pharmacy. */
export function pharmsmartTenantUpdates(organisation: PortalOrganisation): Partial<PharmacyTenant> {
  return {
    name: organisation.name,
    gphcNumber: organisation.gphcNumber,
    odsCode: organisation.odsCode,
    address: organisation.address,
    addressLine1: organisation.addressLine1,
    addressLine2: organisation.addressLine2,
    locality: organisation.locality,
    county: organisation.county,
    postcode: organisation.postcode,
  };
}
