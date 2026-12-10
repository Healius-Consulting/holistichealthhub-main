import { PHARMACY_SUSPENDED_MESSAGE, PHARMACY_OFFBOARDED_MESSAGE, pharmacyOnHoldError } from '../../security/require-staff.js';
import { sqlHoldMessages } from '../pharmacy-onboarding/hold-message.js';
import type { OnboardingHoldMessage } from '../pharmacy-onboarding/onboarding-content.js';
import { auth } from '../../bootstrap/firebase.js';
import { HttpError } from '../../domain/common/errors.js';
import { isPharmsmartSsoSignIn } from '../../domain/identity/pharmsmart-sso.js';
import { SqlIdentityRepository } from '../../repositories/sql/identity.sql.js';
import type { PlatformScope, ProtectedSurface, StaffRole, TenantScope } from '../../security/request-context.js';
import {
  SESSION_ABSOLUTE_MS,
  SESSION_IDLE_MS,
  sha256,
} from '../../security/session-utils.js';

export interface CreateSessionResult {
  sessionCookie: string;
  sessionHash: string;
  uid: string;
  email: string;
  displayName: string;
  role: StaffRole;
  organisationId: string | null;
  surface: ProtectedSurface;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
}

type HoldLookup = (organisationId: string) => Promise<OnboardingHoldMessage | null>;

/**
 * A pharmacy's staff cannot start a session while it is suspended or its onboarding
 * is on hold. On hold carries the hold message (403 PHARMACY_ON_HOLD, details.hold).
 */
export async function assertPharmacyOpenForSession(
  staff: { organisationId: string | null; organisation?: { status: string } | null },
  holdMessage: HoldLookup,
): Promise<void> {
  if (staff.organisation?.status === 'PAUSED') {
    throw new HttpError(403, PHARMACY_SUSPENDED_MESSAGE, 'PHARMACY_SUSPENDED');
  }
  if (staff.organisation?.status === 'OFFBOARDED') {
    throw new HttpError(403, PHARMACY_OFFBOARDED_MESSAGE, 'PHARMACY_OFFBOARDED');
  }
  if (staff.organisation?.status === 'ON_HOLD') {
    throw await pharmacyOnHoldError(staff.organisationId, holdMessage);
  }
}

/**
 * Password sign-in needs a verified email and a TOTP second factor. A PharmSmart sign-in
 * needs neither: PharmSmart signed the person in with its own second factor, and HHH knows
 * them by PharmSmart's person key. Their email is typed once at setup as a contact address,
 * so it is not verified, and it is never a way in (keyed logins have no password or reset).
 */
export function assertSignInFactors(
  decoded: { email_verified?: boolean; firebase?: unknown },
  pharmsmartSso: boolean,
): void {
  if (pharmsmartSso) return;
  if (!decoded.email_verified) {
    throw new HttpError(403, 'Verify your email before using the staff portal.', 'EMAIL_NOT_VERIFIED');
  }
  const secondFactor = (decoded.firebase as Record<string, unknown> | undefined)?.sign_in_second_factor;
  if (secondFactor !== 'totp') {
    throw new HttpError(403, 'A TOTP second-factor sign-in is required.', 'MFA_TOTP_REQUIRED');
  }
}

export class SessionService {
  constructor(
    private readonly identityRepo = new SqlIdentityRepository(),
    private readonly holdMessage: HoldLookup = organisationId => sqlHoldMessages().forBranch({ id: organisationId }),
  ) {}

  async createSession(params: {
    idToken: string;
    requestedSurface: ProtectedSurface | 'auto';
    userAgent: string;
  }): Promise<CreateSessionResult> {
    const { idToken, requestedSurface, userAgent } = params;

    // 1. Verify ID token with Firebase Auth
    const decoded = await auth.verifyIdToken(idToken, true);

    // 2. Validate recent login age (max 5 minutes)
    const authAgeMs = Date.now() - decoded.auth_time * 1000;
    if (authAgeMs < 0 || authAgeMs > 5 * 60 * 1000) {
      throw new HttpError(401, 'Sign in again before starting a staff session.', 'RECENT_LOGIN_REQUIRED');
    }

    // 3. Sign-in factors (see assertSignInFactors).
    const pharmsmartSso = isPharmsmartSsoSignIn(decoded);
    assertSignInFactors(decoded, pharmsmartSso);

    // 4. Resolve surface & role. A PharmSmart session always uses the SQL
    // pharmacy account, never a role claim that could reach administration.
    let rawRole = (typeof decoded.role === 'string' ? decoded.role.toUpperCase() : '') as StaffRole;
    if (!pharmsmartSso && rawRole !== 'HHH_ADMIN' && rawRole !== 'PHARMACY_STAFF') {
      throw new HttpError(403, 'The account has no permitted staff role.', 'ROLE_REQUIRED');
    }

    let surface: ProtectedSurface = requestedSurface === 'auto'
      ? (rawRole === 'HHH_ADMIN' ? 'admin' : 'pharmacy')
      : requestedSurface;

    if (!pharmsmartSso && surface === 'admin' && rawRole !== 'HHH_ADMIN') {
      throw new HttpError(403, 'This account cannot access HHH administration.', 'FORBIDDEN');
    }
    if (!pharmsmartSso && surface === 'pharmacy' && rawRole !== 'PHARMACY_STAFF') {
      throw new HttpError(403, 'This account cannot access the pharmacy workspace.', 'FORBIDDEN');
    }

    // 5. Query SQL for active staff user
    let staff = await this.identityRepo.findStaffUser(decoded.uid);
    if (!staff || staff.disabled || staff.status === 'DISABLED' || staff.status === 'REMOVED') {
      throw new HttpError(403, 'This staff account has been disabled.', 'ACCOUNT_DISABLED');
    }
    if (pharmsmartSso && staff.status === 'INVITED') {
      throw new HttpError(403, 'This pharmacy sign-in is not active yet. Finish the Holistic Health Hub invitation first.', 'ACCOUNT_INACTIVE');
    }
    if (!pharmsmartSso && staff.status === 'INVITED') {
      const activated = await this.identityRepo.activateInvitedStaffUser(decoded.uid);
      if (activated) {
        staff = { ...staff, status: 'ACTIVE' };
        await this.identityRepo.appendAudit({
          organisationId: staff.organisationId,
          actorUid: decoded.uid,
          actorRole: staff.role,
          event: 'staff.activated_after_totp',
          recordType: 'StaffUser',
          recordId: decoded.uid,
          surface,
        });
      } else {
        staff = await this.identityRepo.findStaffUser(decoded.uid);
      }
    }
    if (!staff || staff.status !== 'ACTIVE') {
      throw new HttpError(403, 'This staff account is not active.', 'ACCOUNT_INACTIVE');
    }

    if (pharmsmartSso) {
      if (staff.role !== 'PHARMACY_STAFF' || !staff.organisationId || requestedSurface === 'admin') {
        throw new HttpError(403, 'This account cannot be opened from a PharmSmart link.', 'FORBIDDEN');
      }
      rawRole = 'PHARMACY_STAFF';
      surface = 'pharmacy';
    }

    const organisationId = staff.organisationId;
    if (rawRole === 'PHARMACY_STAFF' && !organisationId) {
      throw new HttpError(403, 'The account is not assigned to a pharmacy.', 'TENANT_REQUIRED');
    }
    if (rawRole === 'PHARMACY_STAFF') await assertPharmacyOpenForSession(staff, this.holdMessage);

    // 6. Create Firebase session cookie
    const sessionCookie = await auth.createSessionCookie(idToken, { expiresIn: SESSION_ABSOLUTE_MS });
    const sessionHash = sha256(sessionCookie);
    const now = Date.now();
    const idleExpiresAt = new Date(now + SESSION_IDLE_MS).toISOString();
    const absoluteExpiresAt = new Date(now + SESSION_ABSOLUTE_MS).toISOString();

    // 7. Persist session to PostgreSQL via SQL Connect
    await this.identityRepo.createSession({
      sessionHash,
      staffUid: decoded.uid,
      organisationId,
      surface,
      role: rawRole,
      userAgentHash: sha256(userAgent),
      lastActivityAt: new Date(now).toISOString(),
      idleExpiresAt,
      absoluteExpiresAt,
    });

    // 8. Security audit log
    await this.identityRepo.appendAudit({
      organisationId,
      actorUid: decoded.uid,
      actorRole: rawRole,
      event: pharmsmartSso ? 'auth.pharmsmart_sso' : 'auth.session_created',
      surface,
      sessionHashPrefix: sessionHash.slice(0, 12),
    });

    return {
      sessionCookie,
      sessionHash,
      uid: decoded.uid,
      email: decoded.email ?? '',
      displayName: staff.displayName || decoded.email || 'Staff User',
      role: rawRole,
      organisationId,
      surface,
      idleExpiresAt,
      absoluteExpiresAt,
    };
  }

  async getSessionPayload(context: TenantScope | PlatformScope) {
    const staff = await this.identityRepo.findStaffUser(context.uid);
    return {
      uid: context.uid,
      email: context.email ?? '',
      displayName: staff?.displayName ?? context.email ?? 'Staff User',
      role: context.role.toLowerCase(),
      organisationId: context.kind === 'tenant' ? context.organisationId : null,
      surface: context.surface,
      idleExpiresAt: context.idleExpiresAt,
      absoluteExpiresAt: context.absoluteExpiresAt,
    };
  }

  async revokeSession(sessionHash: string, reason = 'logout'): Promise<void> {
    const revokedAt = new Date().toISOString();
    await this.identityRepo.revokeSession(sessionHash, revokedAt, reason);
  }
}
