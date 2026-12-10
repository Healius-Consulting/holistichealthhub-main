export interface StaffUserRecord {
  uid: string;
  organisationId: string | null;
  email: string;
  displayName: string;
  role: 'HHH_ADMIN' | 'PHARMACY_STAFF';
  status: 'INVITED' | 'ACTIVE' | 'DISABLED' | 'REMOVED';
  disabled: boolean;
  /** The pharmacy's own status, read with the staff record so admission can refuse a suspended pharmacy. */
  organisation?: { status: string } | null;
  preferences?: unknown;
  /** PharmSmart's key for this person. Set only on accounts made from a PharmSmart sign-in. */
  pharmsmartUserKey?: string | null;
  /** The person's chosen job label (job-role.ts). Null reads as Staff. */
  jobRole?: string | null;
  invitedAt?: string | null;
  activatedAt?: string | null;
  lastSignedInAt?: string | null;
  createdAt?: string | null;
  version: number;
}

export interface StaffSessionRecord {
  sessionHash: string;
  staffUid: string;
  organisationId: string | null;
  surface: string;
  role: 'HHH_ADMIN' | 'PHARMACY_STAFF';
  userAgentHash: string;
  createdAt: string;
  lastActivityAt: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
  revokedAt: string | null;
  revokeReason: string | null;
}

export interface PortalAdmissionResult {
  session: StaffSessionRecord | null;
  staff: StaffUserRecord | null;
}

export interface CreateSessionInput {
  sessionHash: string;
  staffUid: string;
  organisationId: string | null;
  surface: 'pharmacy' | 'admin';
  role: 'HHH_ADMIN' | 'PHARMACY_STAFF';
  userAgentHash: string;
  lastActivityAt: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
}

export interface AppendAuditInput {
  organisationId?: string | null;
  actorUid?: string | null;
  actorRole?: 'HHH_ADMIN' | 'PHARMACY_STAFF' | null;
  event: string;
  recordType?: string | null;
  recordId?: string | null;
  requestId?: string | null;
  sessionHashPrefix?: string | null;
  ipHash?: string | null;
  surface?: string | null;
  details?: unknown;
}

export interface UpsertStaffUserInput {
  uid: string;
  organisationId: string | null;
  email: string;
  displayName: string;
  role: 'HHH_ADMIN' | 'PHARMACY_STAFF';
  status: 'INVITED' | 'ACTIVE' | 'DISABLED' | 'REMOVED';
  disabled: boolean;
}

export interface IdentityRepositoryPort {
  findAdmission(sessionHash: string, staffUid: string): Promise<PortalAdmissionResult>;
  findStaffUser(uid: string): Promise<StaffUserRecord | null>;
  /** The person's own job label. Changes no permissions. */
  setStaffJobRole(uid: string, jobRole: string): Promise<void>;
  listPharmacyStaffByOrganisationId(organisationId: string): Promise<StaffUserRecord[]>;
  listPlatformAdmins(): Promise<StaffUserRecord[]>;
  upsertStaffUser(input: UpsertStaffUserInput): Promise<void>;
  /** The account a PharmSmart person key belongs to, whatever its status. */
  findStaffByPharmsmartUserKey(key: string): Promise<StaffUserRecord | null>;
  /** Creates or updates a PharmSmart sign-in account with its person key. Fails if another account holds the key. */
  upsertPharmsmartStaffUser(input: UpsertStaffUserInput & { pharmsmartUserKey: string }): Promise<void>;
  /** Retires an account in place: REMOVED, disabled, email swapped so the address can be used again. */
  retireStaffUser(uid: string, placeholderEmail: string): Promise<void>;
  updateStaffUserStatus(uid: string, status: 'INVITED' | 'ACTIVE' | 'DISABLED' | 'REMOVED', disabled: boolean): Promise<void>;
  activateInvitedStaffUser(uid: string): Promise<boolean>;
  findStaffSession(sessionHash: string): Promise<StaffSessionRecord | null>;
  createSession(input: CreateSessionInput): Promise<void>;
  touchSession(sessionHash: string, lastActivityAt: string, idleExpiresAt: string): Promise<void>;
  revokeSession(sessionHash: string, revokedAt: string, reason: string): Promise<void>;
  appendAudit(input: AppendAuditInput): Promise<void>;
  /** Audit entries of one event with no branch, newest first (PharmSmart entries HHH couldn't match). */
  listUnattachedAuditByEvent(event: string, sinceIso: string, limit?: number): Promise<Array<{ occurredAt: string; details: unknown }>>;
}
