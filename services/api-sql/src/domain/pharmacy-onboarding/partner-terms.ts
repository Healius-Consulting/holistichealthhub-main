import { nameBasedUuid, uuidKey } from '../common/uuid.js';

/**
 * The Partner Terms as uploaded, versioned PDFs (19 Nov 2026 brief, section 4: the
 * Terms are with a solicitor, so acceptance stays off until HHH switches it on).
 *
 * Each upload is a draft until published. The current version is the one pharmacies
 * sign; every new published version asks each activated branch to sign again at its
 * next login. Since Release A (Dec 2026) the Privacy Notice for pharmacy users is a
 * second kind of document, versioned the same way, and the two are signed together:
 * the login gate cannot be skipped and is tracked per branch in PartnerTermsGate.
 * New sign-ups must sign both while acceptance is on.
 */

/** The two documents a branch signs together at login: the Partner Terms, then the Privacy Notice. */
export const PARTNER_TERMS_DOCUMENT_KINDS = ['PARTNER_TERMS', 'PRIVACY_NOTICE'] as const;
export type PartnerTermsDocumentKind = (typeof PARTNER_TERMS_DOCUMENT_KINDS)[number];

export function documentKindLabel(kind: PartnerTermsDocumentKind) {
  return kind === 'PRIVACY_NOTICE' ? 'Privacy Notice' : 'Partner Terms';
}

export type PartnerTermsDocumentRecord = {
  id: string;
  kind: PartnerTermsDocumentKind;
  version: string;
  storagePath: string;
  filename: string;
  sizeBytes: number;
  uploadedAt: string;
  uploadedByUid: string | null;
  publishedAt: string | null;
  publishedByUid: string | null;
  withdrawnAt: string | null;
  withdrawnByUid: string | null;
};

export type PartnerTermsPromptRecord = {
  id: string;
  organisationId: string;
  documentId: string;
  firstViewedAt: string | null;
  firstViewedByUid: string | null;
  firstViewedByEmail: string | null;
  lastViewedAt: string | null;
  viewCount: number;
  skipCount: number;
  lastSkippedAt: string | null;
  lastSkippedByUid: string | null;
  reminderSentAt: string | null;
  signedAt: string | null;
};

/** One row per branch and version; the upsert matches on this fixed id. */
export function partnerTermsPromptId(organisationId: string, documentId: string) {
  return nameBasedUuid('partner-terms-prompt', uuidKey(organisationId), uuidKey(documentId));
}

export function emptyPrompt(organisationId: string, documentId: string): PartnerTermsPromptRecord {
  return {
    id: partnerTermsPromptId(organisationId, documentId),
    organisationId,
    documentId,
    firstViewedAt: null,
    firstViewedByUid: null,
    firstViewedByEmail: null,
    lastViewedAt: null,
    viewCount: 0,
    skipCount: 0,
    lastSkippedAt: null,
    lastSkippedByUid: null,
    reminderSentAt: null,
    signedAt: null,
  };
}

/**
 * One branch's progress on one pair of documents at login. The gate is held by one user
 * at a time: the others at the branch wait until the holder signs, logs out, or goes
 * GATE_HOLD_MS without a heartbeat.
 */
export type PartnerTermsGateRecord = {
  id: string;
  organisationId: string;
  termsDocumentId: string;
  privacyDocumentId: string;
  firstViewedAt: string | null;
  firstViewedByUid: string | null;
  firstViewedByEmail: string | null;
  lastViewedAt: string | null;
  viewCount: number;
  reminderSentAt: string | null;
  signedAt: string | null;
  holderUid: string | null;
  holderName: string | null;
  holderSessionHash: string | null;
  holderSeenAt: string | null;
};

export function partnerTermsGateId(organisationId: string, termsDocumentId: string, privacyDocumentId: string) {
  return nameBasedUuid('partner-terms-gate', uuidKey(organisationId), uuidKey(termsDocumentId), uuidKey(privacyDocumentId));
}

export function emptyGate(organisationId: string, termsDocumentId: string, privacyDocumentId: string): PartnerTermsGateRecord {
  return {
    id: partnerTermsGateId(organisationId, termsDocumentId, privacyDocumentId),
    organisationId,
    termsDocumentId,
    privacyDocumentId,
    firstViewedAt: null,
    firstViewedByUid: null,
    firstViewedByEmail: null,
    lastViewedAt: null,
    viewCount: 0,
    reminderSentAt: null,
    signedAt: null,
    holderUid: null,
    holderName: null,
    holderSessionHash: null,
    holderSeenAt: null,
  };
}

/** How long a holder keeps the gate without a heartbeat before another user can take over. */
export const GATE_HOLD_MS = 5 * 60 * 1000;

/** Whether someone other than this session holds the gate right now. */
export function heldByOther(gate: Pick<PartnerTermsGateRecord, 'holderSessionHash' | 'holderSeenAt'>, sessionHash: string, now: Date) {
  if (!gate.holderSessionHash || gate.holderSessionHash === sessionHash || !gate.holderSeenAt) return false;
  const seen = Date.parse(gate.holderSeenAt);
  return Number.isFinite(seen) && now.getTime() - seen < GATE_HOLD_MS;
}

/** A Partner Terms or Privacy Notice file served for signing: at the portal gate (uid) or at sign-up (request). */
export type PartnerTermsDocumentOpenRecord = {
  id: string;
  documentId: string;
  kind: PartnerTermsDocumentKind;
  organisationId: string | null;
  onboardingRequestId: string | null;
  uid: string | null;
  email: string | null;
  openedAt: string;
};

/**
 * When the signer opened each current document, Terms first. Null unless both were
 * opened and the Privacy Notice was opened at or after the Terms.
 */
export function openedInOrder(
  opens: Pick<PartnerTermsDocumentOpenRecord, 'documentId' | 'openedAt'>[],
  termsDocumentId: string,
  privacyDocumentId: string,
): { termsOpenedAt: string; privacyOpenedAt: string } | null {
  const first = (documentId: string) => opens
    .filter(open => uuidKey(open.documentId) === uuidKey(documentId))
    .map(open => open.openedAt)
    .sort()[0] ?? null;
  const last = (documentId: string) => opens
    .filter(open => uuidKey(open.documentId) === uuidKey(documentId))
    .map(open => open.openedAt)
    .sort()
    .at(-1) ?? null;
  const termsOpenedAt = first(termsDocumentId);
  const privacyOpenedAt = last(privacyDocumentId);
  if (!termsOpenedAt || !privacyOpenedAt || privacyOpenedAt < termsOpenedAt) return null;
  return { termsOpenedAt, privacyOpenedAt };
}

/** Days after first being shown, unsigned, before the reminder email. */
export const PARTNER_TERMS_REMINDER_DAYS = 7;

/** Branch statuses that can log in and so are asked to sign. */
export const PROMPTED_BRANCH_STATUSES = new Set(['ONBOARDING', 'INTAKE_LIVE', 'LIVE']);

export const MAX_PARTNER_TERMS_PDF_BYTES = 10 * 1024 * 1024;
