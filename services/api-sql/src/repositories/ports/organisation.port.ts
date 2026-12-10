export interface OrganisationRecord {
  id: string;
  companyId: string | null;
  name: string;
  tradingName: string;
  gphcNumber: string;
  superintendentName: string;
  mainContactName: string | null;
  mainContactPhone: string | null;
  mainContactEmail: string | null;
  /** The pharmacy's public landline and inbox; the main contact above is the superintendent, for HHH admin only. */
  pharmacyPhone?: string | null;
  pharmacyEmail?: string | null;
  address: string;
  addressLine1: string | null;
  addressLine2: string | null;
  locality: string | null;
  county: string | null;
  postcode: string | null;
  latitude: number | null;
  longitude: number | null;
  primaryColour: string;
  logoText: string;
  status: 'ONBOARDING' | 'INTAKE_LIVE' | 'LIVE' | 'PAUSED' | 'ON_HOLD' | 'OFFBOARDED';
  classification: 'STANDARD' | 'TRAINING' | 'ALLOCATION_HOLDING';
  portalName: string;
  intakeEnabled: boolean;
  prescriptionEnabled: boolean;
  paymentsEnabled: boolean;
  supplierOrdersEnabled: boolean;
  patientsEnabled: boolean;
  resourcesEnabled: boolean;
  worldpayEnabled: boolean;
  defaultPaymentRoute: 'MANUAL' | 'WORLDPAY';
  pharmacyDeliveryEnabled: boolean;
  /** Patients see the pharmacy email as well as its phone. Off by default. */
  showEmailToPatients?: boolean;
  autoPlacementEnabled: boolean;
  gdprComplianceFlag: boolean;
  /** NHS ODS code for the premises; Summary Care Record checks are made under it. */
  odsCode?: string | null;
  /** PharmSmart's key for this pharmacy, saved from its SSO payload. */
  pharmsmartPharmacyKey?: string | null;
  pausedReason: string | null;
  pausedAt: string | null;
  /** Exit (Partner Terms 6.3): when the pharmacy left. Starts the 60-day and six-year clocks. */
  offboardedAt?: string | null;
  offboardedByUid?: string | null;
  offboardReason?: string | null;
  /** The exit ZIP admin sends the pharmacy on request; deleted with the records. */
  exitExportPath?: string | null;
  exitExportCreatedAt?: string | null;
  /** When the 60-day scrub ran. */
  recordsDeletedAt?: string | null;
  exitPurgedAt?: string | null;
  primaryContactUid?: string | null;
  version: number;
  archivedAt?: string | null;
  companyNumber?: string | null;
}

export interface ReferralTokenRecord {
  id: string;
  organisationId: string;
  tokenHash: string;
  intakeVersion: string;
  createdByUid: string | null;
  createdAt: string;
  revokedAt: string | null;
}

export interface CreateOrganisationRecordInput {
  id: string;
  name: string;
  tradingName: string;
  gphcNumber: string;
  superintendentName: string;
  mainContactName: string | null;
  mainContactPhone: string | null;
  mainContactEmail: string | null;
  pharmacyPhone?: string | null;
  pharmacyEmail?: string | null;
  address: string;
  addressLine1?: string | null;
  addressLine2?: string | null;
  locality?: string | null;
  county?: string | null;
  postcode?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  primaryColour: string;
  logoText: string;
  portalName: string;
  /** The eligibility link. On from creation: a pharmacy awaiting Curaleaf takes patients, not orders. */
  intakeEnabled: boolean;
}

export interface PublicPharmacy {
  id: string;
  name: string;
  tradingName: string;
  logoText: string;
  gphcNumber: string;
  superintendent: string;
  address: string;
  primaryColour: string;
  logoUrl?: string | null;
  /** From the directory profile, so patients can ring the pharmacy they are applying to. */
  publicPhone?: string | null;
  icoRegistrationNumber?: string | null;
  privacyContactEmail?: string | null;
  dataProtectionOfficer?: string | null;
  complaintsContactEmail?: string | null;
  complaintsContactPhone?: string | null;
}

export interface PublicPharmacyResolution {
  type: 'future_pharmacy_qr' | 'legacy_pharmacy_qr';
  intakeVersion: 'v1' | 'v2';
  pharmacy: PublicPharmacy;
}

export interface SetupTaskRecord {
  id: string;
  organisationId: string;
  taskCode: string;
  required: boolean;
  completed: boolean;
  evidence: string | null;
  completedByUid: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UpdateOrganisationProfileInput {
  tradingName: string;
  name: string;
  gphcNumber: string;
  superintendentName: string;
  address: string;
  addressLine1?: string | null;
  addressLine2?: string | null;
  locality?: string | null;
  county?: string | null;
  postcode?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  mainContactName: string | null;
  mainContactPhone: string | null;
  mainContactEmail: string | null;
  pharmacyPhone: string | null;
  pharmacyEmail: string | null;
}

export interface UpdateOrganisationBrandInput {
  primaryColour: string;
  logoText: string;
  portalName: string;
}

export interface OrganisationDomainRecord {
  id: string;
  hostname: string;
}

export interface OrganisationRepositoryPort {
  findOrganisationById(id: string): Promise<OrganisationRecord | null>;
  listOrganisations(): Promise<OrganisationRecord[]>;
  updateOrganisationProfile(id: string, input: UpdateOrganisationProfileInput): Promise<void>;
  updateOrganisationBrand(id: string, input: UpdateOrganisationBrandInput): Promise<void>;
  updateOrganisationClassification(id: string, classification: OrganisationRecord['classification']): Promise<void>;
  updateOrganisationStatus(id: string, status: OrganisationRecord['status']): Promise<void>;
  updateOrganisationShowEmailToPatients(id: string, show: boolean): Promise<void>;
  updateOrganisationOdsCode(id: string, odsCode: string | null): Promise<void>;
  updateOrganisationPaymentRoute(id: string, defaultPaymentRoute: OrganisationRecord['defaultPaymentRoute'], worldpayEnabled: boolean): Promise<void>;
  updateOrganisationPharmacyDelivery(id: string, enabled: boolean): Promise<void>;
  updateOrganisationIntakeEnabled(id: string, intakeEnabled: boolean): Promise<void>;
  updateOrganisationPrimaryContactUid(id: string, uid: string): Promise<void>;
  /** Saves PharmSmart's pharmacy key while the branch has none. True when it was saved. */
  /** Branch id (no dashes, lower case) to its PharmSmart pharmacy key. */
  listPharmsmartPharmacyKeys(): Promise<Map<string, string>>;
  linkPharmsmartPharmacyKey(id: string, key: string): Promise<boolean>;
  /** Clears the assigned owner while it is still `uid`. True when it was cleared. */
  clearOrganisationPrimaryContactUid(id: string, uid: string): Promise<boolean>;
  findDirectoryByTokenHash(tokenHash: string): Promise<PublicPharmacyResolution | null>;
  findReferralTokenByHash(tokenHash: string): Promise<ReferralTokenRecord | null>;
  createReferralToken(params: {
    organisationId: string;
    tokenHash: string;
    intakeVersion: 'v2';
    createdByUid?: string | null;
  }): Promise<void>;
  createOrganisation(input: CreateOrganisationRecordInput): Promise<void>;
  createOrganisationDomain(organisationId: string, hostname: string): Promise<void>;
  listOrganisationDomains(organisationId: string): Promise<OrganisationDomainRecord[]>;
  listAllOrganisationDomains(): Promise<Array<OrganisationDomainRecord & { organisationId: string }>>;
  deleteOrganisationDomain(id: string): Promise<void>;
  listSetupTasks(organisationId: string): Promise<SetupTaskRecord[]>;
  upsertSetupTask(params: {
    organisationId: string;
    taskCode: string;
    completed: boolean;
    evidence?: string | null;
    completedByUid?: string | null;
  }): Promise<void>;
  updateStaffPreferences(uid: string, preferences: unknown): Promise<void>;
}
