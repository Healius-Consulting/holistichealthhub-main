import { branchAcceptances } from '../application/pharmacy-onboarding/branch-onboarding.js';
import { owesSignature, partnerTermsState, signedCurrent, type PartnerTermsState } from '../application/pharmacy-onboarding/partner-terms.service.js';
import { HttpError } from '../domain/common/errors.js';
import { uuidKey } from '../domain/common/uuid.js';
import type { PartnerTermsAcceptanceRecord } from '../domain/pharmacy-onboarding/terms.js';
import { SqlPartnerTermsRepository } from '../repositories/sql/partner-terms.sql.js';
import { SqlPharmacyOnboardingRepository } from '../repositories/sql/pharmacy-onboarding.sql.js';
import { SqlPlatformContentRepository } from '../repositories/sql/worldpay-application.sql.js';

/**
 * The server side of the Partner Terms login gate (brief v5, 2.1). While the Terms are
 * switched on and a branch has not signed the current Partner Terms and Privacy Notice,
 * every pharmacy route refuses its staff with 403 TERMS_ACCEPTANCE_REQUIRED, except the
 * few that opt out with `requireStaff('pharmacy', { duringTermsGate: true })`: the
 * session, sign-out, and the gate's own routes. Blocked by default, so a new route can
 * never slip past. A lookup failure refuses (503) rather than letting the branch in.
 */

export type TermsGateDeps = {
  state(): Promise<PartnerTermsState>;
  acceptances(organisationId: string): Promise<Array<Pick<PartnerTermsAcceptanceRecord, 'documentId' | 'privacyDocumentId'>>>;
};

const STATE_TTL_MS = 60_000;

function sqlDeps(): TermsGateDeps {
  const content = new SqlPlatformContentRepository();
  const repo = new SqlPartnerTermsRepository();
  const onboarding = new SqlPharmacyOnboardingRepository();
  return {
    state: () => partnerTermsState({ content, repo }),
    acceptances: organisationId => branchAcceptances(onboarding, { id: organisationId }),
  };
}

let deps: TermsGateDeps | null = null;
let cachedState: { at: number; state: PartnerTermsState } | null = null;
/** Branch + pair already signed, per instance. A new version changes the key, so this never goes stale. */
const signed = new Set<string>();

function signedKey(organisationId: string, termsDocumentId: string, privacyDocumentId: string) {
  return `${uuidKey(organisationId)}:${uuidKey(termsDocumentId)}:${uuidKey(privacyDocumentId)}`;
}

/** For tests: swap the lookups and clear every cache. */
export function setTermsGateDepsForTests(next: TermsGateDeps | null) {
  deps = next;
  cachedState = null;
  signed.clear();
}

/** The signing instance lets the branch through at once, without waiting for a lookup. */
export function rememberTermsSigned(organisationId: string, termsDocumentId: string, privacyDocumentId: string) {
  signed.add(signedKey(organisationId, termsDocumentId, privacyDocumentId));
}

async function currentState(now: number) {
  if (cachedState && now - cachedState.at < STATE_TTL_MS) return cachedState.state;
  const state = await (deps ??= sqlDeps()).state();
  cachedState = { at: now, state };
  return state;
}

/** Whether this branch is held at the gate right now. */
export async function termsOwed(organisationId: string, branchStatus: string, now = Date.now()): Promise<boolean> {
  const state = await currentState(now);
  if (!state.on || !state.document || !state.privacy) return false;
  const key = signedKey(organisationId, state.document.id, state.privacy.id);
  if (signed.has(key)) return false;
  const acceptances = await (deps ??= sqlDeps()).acceptances(organisationId);
  // Only a real signature is remembered: a branch let through for its status is asked again.
  if (signedCurrent(state, acceptances)) signed.add(key);
  return owesSignature(state, { status: branchStatus }, acceptances);
}

export const TERMS_ACCEPTANCE_REQUIRED_MESSAGE = 'Sign the Partner Terms and confirm the Privacy Notice to continue.';

/** Throws 403 TERMS_ACCEPTANCE_REQUIRED while the branch owes a signature; 503 if that cannot be checked. */
export async function assertTermsCleared(organisationId: string, branchStatus: string): Promise<void> {
  let owed: boolean;
  try {
    owed = await termsOwed(organisationId, branchStatus);
  } catch {
    throw new HttpError(503, 'We could not check the Partner Terms just now. Try again in a moment.', 'TERMS_CHECK_UNAVAILABLE');
  }
  if (owed) throw new HttpError(403, TERMS_ACCEPTANCE_REQUIRED_MESSAGE, 'TERMS_ACCEPTANCE_REQUIRED');
}
