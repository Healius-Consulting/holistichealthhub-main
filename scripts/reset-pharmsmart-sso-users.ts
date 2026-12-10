#!/usr/bin/env -S npx tsx
/**
 * Retire the PharmSmart SSO logins made under the old payload (Dec 2026).
 *
 * PharmSmart's new `get_pharmacy_info` sends a person key (`sso_user_key`) and no email,
 * so accounts the old SSO created or adopted by email cannot be matched any more. Each one:
 *   1. its refresh tokens are revoked;
 *   2. its staff row becomes REMOVED and disabled, keeps the name, and gets a placeholder
 *      email so the person can use their own address again when they set up;
 *   3. the branch's primary contact is cleared if it pointed at it;
 *   4. `staff.pharmsmart_sso_reset` is audited with the original email;
 *   5. its Firebase login is deleted.
 * Nothing is hard-deleted from Data Connect: orders, payments and refunds keep their author.
 * Email and password accounts HHH invited are not touched, nor is HHH admin, nor any account
 * already holding a person key. A rerun picks up only what is left.
 *
 * Run BEFORE PharmSmart switches, after the schema, functions and frontend are deployed.
 * Uses Application Default Credentials (`gcloud auth application-default login`).
 *
 *   npx tsx scripts/reset-pharmsmart-sso-users.ts --project hhh26-4ebd2            (dry run: lists who)
 *   npx tsx scripts/reset-pharmsmart-sso-users.ts --project hhh26-4ebd2 --apply
 */
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getAuth, type UserRecord } from 'firebase-admin/auth';
import { getDataConnect } from 'firebase-admin/data-connect';
import {
  retiredPharmsmartEmail,
  selectPharmsmartResetTargets,
  type ResetStaffRow,
} from '../services/api-sql/src/domain/identity/pharmsmart-sso-reset.js';

const EXPECTED_PROJECT_ID = 'hhh26-4ebd2';
const SERVICE_ID = 'hhh-platform-service';
const LOCATION = 'europe-west2';

const args = process.argv.slice(2);
function argument(name: string) {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
}
const projectId = argument('--project');
const apply = args.includes('--apply');

if (projectId !== EXPECTED_PROJECT_ID) {
  throw new Error(`Pass the exact project with --project ${EXPECTED_PROJECT_ID}. No writes were made.`);
}

const app = initializeApp({ credential: applicationDefault(), projectId });
const auth = getAuth(app);
const dataConnect = getDataConnect({ serviceId: SERVICE_ID, location: LOCATION }, app);

const LIST_STAFF_GQL = `
  query ListStaffForPharmsmartReset {
    staffUsers(limit: 10000) { uid organisationId email role status pharmsmartUserKey }
  }
`;

const RETIRE_STAFF_USER_GQL = `
  mutation RetireStaffUser($uid: String!, $email: String!) {
    staffUser_update(
      key: { uid: $uid }
      data: { status: REMOVED, disabled: true, email: $email, updatedAt_expr: "request.time" }
    )
  }
`;

const CLEAR_PRIMARY_CONTACT_UID_GQL = `
  mutation ClearOrganisationPrimaryContactUid($id: UUID!, $uid: String!) {
    cleared: organisation_updateMany(
      where: { id: { eq: $id }, primaryContactUid: { eq: $uid } }
      data: { primaryContactUid: null, updatedAt_expr: "request.time" }
    )
  }
`;

const APPEND_AUDIT_LOG_GQL = `
  mutation AppendAuditLog($organisationId: UUID, $event: String!, $recordType: String, $recordId: String, $surface: String, $details: Any) {
    auditLog_insert(data: {
      organisationId: $organisationId
      event: $event
      recordType: $recordType
      recordId: $recordId
      surface: $surface
      details: $details
    })
  }
`;

async function listAllUsers() {
  const users: UserRecord[] = [];
  let pageToken: string | undefined;
  do {
    const page = await auth.listUsers(1000, pageToken);
    users.push(...page.users);
    pageToken = page.pageToken;
  } while (pageToken);
  return users;
}

const [users, staffResult] = await Promise.all([
  listAllUsers(),
  dataConnect.executeGraphql<{ staffUsers: ResetStaffRow[] }, Record<string, never>>(LIST_STAFF_GQL),
]);
const staff = staffResult.data.staffUsers ?? [];
const { targets, skipped } = selectPharmsmartResetTargets(
  users.map(user => ({ uid: user.uid, email: user.email ?? null, customClaims: user.customClaims })),
  staff,
);

console.log(JSON.stringify({
  projectId,
  mode: apply ? 'apply' : 'dry-run',
  authUsers: users.length,
  staffRows: staff.length,
  toReset: targets.length,
  skipped,
  targets: targets.map(target => ({ uid: target.uid, email: target.email, organisationId: target.organisationId, action: target.action })),
}, null, 2));

if (!apply) {
  console.log('Dry run only. Send this list to HHH before applying. Re-run with --apply to retire these logins.');
  process.exit(0);
}

const done: string[] = [];
const failed: Array<{ uid: string; error: string }> = [];
for (const target of targets) {
  try {
    await auth.revokeRefreshTokens(target.uid).catch(error => {
      if ((error as { code?: string }).code !== 'auth/user-not-found') throw error;
    });
    if (target.action === 'retire') {
      await dataConnect.executeGraphql(RETIRE_STAFF_USER_GQL, { variables: { uid: target.uid, email: retiredPharmsmartEmail(target.uid) } });
    }
    if (target.organisationId) {
      await dataConnect.executeGraphql(CLEAR_PRIMARY_CONTACT_UID_GQL, { variables: { id: target.organisationId, uid: target.uid } });
    }
    await dataConnect.executeGraphql(APPEND_AUDIT_LOG_GQL, {
      variables: {
        organisationId: target.organisationId,
        event: 'staff.pharmsmart_sso_reset',
        recordType: 'StaffUser',
        recordId: target.uid,
        surface: 'admin',
        details: { email: target.email, action: target.action, reason: 'PharmSmart SSO payload change, Dec 2026' },
      },
    });
    await auth.deleteUser(target.uid).catch(error => {
      if ((error as { code?: string }).code !== 'auth/user-not-found') throw error;
    });
    done.push(target.uid);
    console.log(`Reset ${target.uid}${target.email ? ` (${target.email})` : ''}.`);
  } catch (error) {
    failed.push({ uid: target.uid, error: error instanceof Error ? error.message : String(error) });
    console.error(`Could not reset ${target.uid}. Re-run to finish it.`);
  }
}

console.log(JSON.stringify({ reset: done.length, failed }, null, 2));
if (failed.length) process.exitCode = 1;
