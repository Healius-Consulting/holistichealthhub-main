import { randomUUID } from 'node:crypto';
import { HttpError } from '../../domain/common/errors.js';
import { sameUuid, uuidKey } from '../../domain/common/uuid.js';
import { normaliseGphcNumber } from '../../domain/identity/pharmsmart-sso.js';
import { compactGphcNumber, type PharmacyOnboardingRequestRecord } from '../../domain/pharmacy-onboarding/request.js';
import {
  signerRoleIsPharmacist,
  type BranchPartnerTermsAcceptanceInput,
  type PartnerTermsAcceptanceRecord,
} from '../../domain/pharmacy-onboarding/terms.js';
import type { WorldpaySubmissionNote } from '../../domain/pharmacy-onboarding/worldpay.js';
import type { OrganisationRecord } from '../../repositories/ports/organisation.port.js';
import { owesSignature, type AcceptanceTerms, type PartnerTermsState } from './partner-terms.service.js';

/**
 * The pharmacy portal's Onboarding page, for a branch HHH has activated. It looks the
 * branch's onboarding request, Partner Terms and Worldpay note up by the branch id
 * first, then by its GPhC, because older branches and public-page pharmacies may have
 * any of these missing.
 */
export type BranchOnboardingRepo = {
  findByOrganisationId(organisationId: string): Promise<PharmacyOnboardingRequestRecord | null>;
  findTermsAcceptances(onboardingRequestId: string): Promise<PartnerTermsAcceptanceRecord[]>;
  findTermsAcceptancesForOrganisation(organisationId: string): Promise<PartnerTermsAcceptanceRecord[]>;
  hasAcceptedTermsForGphc(gphcNumber: string): Promise<boolean>;
  findWorldpaySubmissionForBranch(organisationId: string, gphcNumber: string): Promise<WorldpaySubmissionNote | null>;
  insertTermsAcceptance(record: Omit<PartnerTermsAcceptanceRecord, 'organisationId'> & { organisationId?: string | null }): Promise<void>;
};

type Branch = Pick<OrganisationRecord, 'id' | 'status' | 'gphcNumber' | 'name' | 'tradingName'>;

export type BranchOnboardingView = {
  /** Awaiting Curaleaf until the branch goes live; only admin moves it on. */
  live: boolean;
  /** When the onboarding forms were submitted. Null for a branch HHH added by hand. */
  submittedAt: string | null;
  /** Whether the Partner Terms are switched on (partner-terms.service). Off: no Terms step anywhere. */
  termsRequired: boolean;
  /** The version to sign while on. */
  currentTerms: { documentId: string; version: string } | null;
  /** The Privacy Notice version signed with it. */
  currentPrivacy: { documentId: string; version: string } | null;
  /** Signed the current version (always true while the Terms are off, so nothing waits on them). */
  termsAccepted: boolean;
  termsAcceptedAt: string | null;
  worldpaySubmittedAt: string | null;
  /** For the Terms declaration: "on behalf of [registered company name]". */
  registeredCompanyName: string;
};

function branchGphc(branch: Branch) {
  return compactGphcNumber(branch.gphcNumber) ?? branch.gphcNumber.trim();
}

function registeredCompany(branch: Branch, request: PharmacyOnboardingRequestRecord | null) {
  return request?.registeredCompanyName || branch.tradingName || branch.name;
}

/** Every acceptance the branch has: linked at Activate, signed from the portal, or on its request. Newest first. */
export async function branchAcceptances(repo: Pick<BranchOnboardingRepo, 'findByOrganisationId' | 'findTermsAcceptances' | 'findTermsAcceptancesForOrganisation'>, branch: Pick<Branch, 'id'>, request?: PharmacyOnboardingRequestRecord | null) {
  const forRequest = request === undefined ? await repo.findByOrganisationId(branch.id) : request;
  const rows = [
    ...(await repo.findTermsAcceptancesForOrganisation(branch.id)),
    ...(forRequest ? await repo.findTermsAcceptances(forRequest.id) : []),
  ];
  const unique = [...new Map(rows.map(row => [uuidKey(row.id), row])).values()];
  return unique.sort((a, b) => b.acceptedAt.localeCompare(a.acceptedAt));
}

export async function branchOnboardingView(repo: BranchOnboardingRepo, branch: Branch, terms: PartnerTermsState): Promise<BranchOnboardingView> {
  const request = await repo.findByOrganisationId(branch.id);
  const [acceptances, worldpay] = await Promise.all([
    branchAcceptances(repo, branch, request),
    repo.findWorldpaySubmissionForBranch(branch.id, branchGphc(branch)),
  ]);
  const current = terms.document && terms.privacy
    ? acceptances.find(row => sameUuid(row.documentId, terms.document!.id) && sameUuid(row.privacyDocumentId, terms.privacy!.id)) ?? null
    : null;
  return {
    live: branch.status === 'LIVE',
    submittedAt: request?.createdAt ?? null,
    termsRequired: terms.on,
    currentTerms: terms.on && terms.document ? { documentId: terms.document.id, version: terms.document.version } : null,
    currentPrivacy: terms.on && terms.privacy ? { documentId: terms.privacy.id, version: terms.privacy.version } : null,
    termsAccepted: !owesSignature(terms, branch, acceptances),
    termsAcceptedAt: current?.acceptedAt ?? acceptances[0]?.acceptedAt ?? null,
    worldpaySubmittedAt: worldpay?.submittedAt ?? null,
    registeredCompanyName: registeredCompany(branch, request),
  };
}

export type GateSigningContext = {
  ipHash: string | null;
  now?: Date;
  /** The signed-in user signing. */
  signerUid: string;
  /** When this user opened each current document, Terms first (openedInOrder). Null if not both, or not in order. */
  opened: { termsOpenedAt: string; privacyOpenedAt: string } | null;
  /** Another user's name, when someone else holds the gate right now. */
  heldBy: string | null;
};

/**
 * An activated branch signs the current Partner Terms and Privacy Notice from its
 * portal, at the login gate. Once per branch and pair; a repeat returns the signature
 * already there. The signer must hold the gate and have opened both documents, Terms
 * first. The row carries the branch id, its onboarding request when there is one, both
 * document ids and versions, the signer's uid and when each document was opened.
 */
export async function acceptBranchPartnerTerms(
  deps: { repo: BranchOnboardingRepo; terms: AcceptanceTerms | null },
  branch: Branch,
  input: BranchPartnerTermsAcceptanceInput,
  context: GateSigningContext,
): Promise<{ acceptance: PartnerTermsAcceptanceRecord; created: boolean }> {
  if (branch.status !== 'ONBOARDING' && branch.status !== 'INTAKE_LIVE' && branch.status !== 'LIVE') {
    throw new HttpError(409, 'The Partner Terms cannot be accepted for this pharmacy right now.', 'TERMS_NOT_ALLOWED');
  }
  if (!deps.terms) throw new HttpError(409, 'The Partner Terms are not being asked for at the moment.', 'PARTNER_TERMS_OFF');
  const request = await deps.repo.findByOrganisationId(branch.id);
  const earlier = (await branchAcceptances(deps.repo, branch, request))
    .find(row => sameUuid(row.documentId, deps.terms!.documentId) && sameUuid(row.privacyDocumentId, deps.terms!.privacyDocumentId));
  if (earlier) return { acceptance: earlier, created: false };
  if (context.heldBy) {
    throw new HttpError(409, `${context.heldBy} has the Partner Terms open at the moment. You can continue once they have signed.`, 'GATE_HELD');
  }
  if (!context.opened) {
    throw new HttpError(409, 'Open the Partner Terms, then the Privacy Notice, before signing.', 'OPEN_BOTH_DOCUMENTS');
  }

  const acceptance: PartnerTermsAcceptanceRecord = {
    id: randomUUID(),
    onboardingRequestId: request?.id ?? null,
    organisationId: branch.id,
    termsVersion: deps.terms.version,
    documentId: deps.terms.documentId,
    privacyDocumentId: deps.terms.privacyDocumentId,
    privacyVersion: deps.terms.privacyVersion,
    signerUid: context.signerUid,
    termsOpenedAt: context.opened.termsOpenedAt,
    privacyOpenedAt: context.opened.privacyOpenedAt,
    signerName: input.signerName.trim(),
    signerRole: input.signerRole,
    signerRoleOther: input.signerRole === 'OTHER' ? input.signerRoleOther?.trim() || null : null,
    signerEmail: input.signerEmail.trim().toLowerCase(),
    signerGphcNumber: signerRoleIsPharmacist(input.signerRole)
      ? normaliseGphcNumber(input.signerGphcNumber ?? '') || null
      : null,
    registeredCompanyName: registeredCompany(branch, request),
    acceptedAt: (context.now ?? new Date()).toISOString(),
    ipAddress: context.ipHash,
    source: 'reacceptance',
    // No PharmSmart ticket in the portal, so the soft name check is "not checked".
    nameMatchesPharmsmart: null,
  };
  await deps.repo.insertTermsAcceptance(acceptance);
  return { acceptance, created: true };
}
