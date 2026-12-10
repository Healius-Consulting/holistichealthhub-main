/**
 * The one-off reset before PharmSmart's Dec 2026 payload (scripts/reset-pharmsmart-sso-users.ts).
 *
 * Accounts PharmSmart SSO created or adopted under the old payload were matched by the email
 * PharmSmart sent. The new payload sends a person key and no email, so those accounts are
 * retired and each person sets up once, keyed. Only those accounts: an email and password
 * account HHH invited has no `pharmsmartSso` claim and is left alone, and so is any account
 * already holding a person key (set up under the new payload, or a rerun after a reset).
 */

export type ResetAuthUser = {
  uid: string;
  email: string | null;
  customClaims: Record<string, unknown> | null | undefined;
};

export type ResetStaffRow = {
  uid: string;
  organisationId: string | null;
  email: string;
  role: 'HHH_ADMIN' | 'PHARMACY_STAFF';
  status: string;
  pharmsmartUserKey: string | null;
};

export type PharmsmartResetTarget = {
  uid: string;
  /** The email the account had, kept in the audit entry. */
  email: string | null;
  organisationId: string | null;
  /** retire: the staff row stays as REMOVED, with a placeholder email. login-only: no staff row. */
  action: 'retire' | 'login-only';
};

export type PharmsmartResetSkip = { uid: string; reason: 'HHH_ADMIN' | 'ALREADY_KEYED' };

/** The address a retired staff row keeps, so the person can use their own email again. */
export function retiredPharmsmartEmail(uid: string) {
  return `retired-${uid.toLowerCase().replace(/[^a-z0-9]/g, '')}@pharmsmart-reset.invalid`;
}

export function selectPharmsmartResetTargets(users: readonly ResetAuthUser[], staff: readonly ResetStaffRow[]) {
  const staffByUid = new Map(staff.map(row => [row.uid, row]));
  const targets: PharmsmartResetTarget[] = [];
  const skipped: PharmsmartResetSkip[] = [];
  for (const user of users) {
    const claims = user.customClaims ?? {};
    if (claims.pharmsmartSso !== true) continue;
    const row = staffByUid.get(user.uid) ?? null;
    if (claims.role === 'HHH_ADMIN' || row?.role === 'HHH_ADMIN') {
      skipped.push({ uid: user.uid, reason: 'HHH_ADMIN' });
      continue;
    }
    if (row?.pharmsmartUserKey) {
      skipped.push({ uid: user.uid, reason: 'ALREADY_KEYED' });
      continue;
    }
    targets.push({
      uid: user.uid,
      // A rerun after a half-finished reset finds the placeholder on the row: keep the real one.
      email: user.email ?? (row && !row.email.endsWith('@pharmsmart-reset.invalid') ? row.email : null),
      organisationId: row?.organisationId ?? (typeof claims.organisationId === 'string' ? claims.organisationId : null),
      action: row ? 'retire' : 'login-only',
    });
  }
  return { targets, skipped };
}
