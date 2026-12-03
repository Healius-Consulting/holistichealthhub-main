import { z } from 'zod';
import { sameUuid, uuidInput } from '../../domain/common/uuid.js';
import {
  emptyGate,
  heldByOther,
  PROMPTED_BRANCH_STATUSES,
  type PartnerTermsDocumentKind,
  type PartnerTermsDocumentRecord,
  type PartnerTermsGateRecord,
} from '../../domain/pharmacy-onboarding/partner-terms.js';
import type { PartnerTermsAcceptanceRecord } from '../../domain/pharmacy-onboarding/terms.js';
import type { PartnerTermsRepository } from '../../repositories/ports/partner-terms.port.js';
import type { PlatformContentRepository } from '../../repositories/ports/worldpay-application.port.js';

/**
 * The one place that decides whether the Partner Terms are switched on, which version
 * is current, and whether a pharmacy still owes a signature for it.
 *
 * Off (the default, and the state a pre-file row reads as): sign-up has no Terms step,
 * the Curaleaf form sends the Curaleaf application itself, Worldpay opens straight
 * after it, and nobody is prompted. On: new sign-ups must sign before the application
 * goes; every activated branch is held at login until it has signed the current pair.
 *
 * "Current" is a pair: the Partner Terms and the Privacy Notice for pharmacy users,
 * signed together with one signature. A new version of either asks again. Switching on
 * needs both published.
 */

export const PARTNER_TERMS_SETTINGS_KEY = 'onboarding.partnerTerms';

export const partnerTermsSettingsSchema = z.object({
  enabled: z.boolean(),
  // Ids come back from Data Connect without hyphens; either form is the same version.
  currentDocumentId: uuidInput.nullable(),
  // Absent on rows from before the Privacy Notice was signed with the Terms.
  currentPrivacyDocumentId: uuidInput.nullable().default(null),
});
export type PartnerTermsSettings = z.infer<typeof partnerTermsSettingsSchema>;

export const PARTNER_TERMS_SETTINGS_DEFAULT: PartnerTermsSettings = { enabled: false, currentDocumentId: null, currentPrivacyDocumentId: null };

/** The settings field that points at the current version of each kind. */
export function currentField(kind: PartnerTermsDocumentKind): 'currentDocumentId' | 'currentPrivacyDocumentId' {
  return kind === 'PRIVACY_NOTICE' ? 'currentPrivacyDocumentId' : 'currentDocumentId';
}

export type PartnerTermsState = {
  settings: PartnerTermsSettings;
  /** The current published, unwithdrawn Partner Terms, if any. */
  document: PartnerTermsDocumentRecord | null;
  /** The current published, unwithdrawn Privacy Notice, if any. */
  privacy: PartnerTermsDocumentRecord | null;
  /** Switched on, with both documents current. */
  on: boolean;
};

export type PartnerTermsStateDeps = {
  content: Pick<PlatformContentRepository, 'read'>;
  repo: Pick<PartnerTermsRepository, 'findDocument'>;
};

export async function readPartnerTermsSettings(content: Pick<PlatformContentRepository, 'read'>): Promise<PartnerTermsSettings> {
  const stored = await content.read([PARTNER_TERMS_SETTINGS_KEY]);
  const parsed = partnerTermsSettingsSchema.safeParse(stored[PARTNER_TERMS_SETTINGS_KEY]);
  // The text-era row ({published, version, text}) fails this and reads as off.
  return parsed.success ? parsed.data : PARTNER_TERMS_SETTINGS_DEFAULT;
}

export function isLiveDocument(document: PartnerTermsDocumentRecord | null | undefined): document is PartnerTermsDocumentRecord {
  return Boolean(document?.publishedAt && !document.withdrawnAt);
}

export async function partnerTermsState(deps: PartnerTermsStateDeps): Promise<PartnerTermsState> {
  const settings = await readPartnerTermsSettings(deps.content);
  const [found, foundPrivacy] = await Promise.all([
    settings.currentDocumentId ? deps.repo.findDocument(settings.currentDocumentId) : null,
    settings.currentPrivacyDocumentId ? deps.repo.findDocument(settings.currentPrivacyDocumentId) : null,
  ]);
  const document = isLiveDocument(found) && found.kind !== 'PRIVACY_NOTICE' ? found : null;
  const privacy = isLiveDocument(foundPrivacy) && foundPrivacy.kind === 'PRIVACY_NOTICE' ? foundPrivacy : null;
  return { settings, document, privacy, on: settings.enabled && document !== null && privacy !== null };
}

type PairAcceptance = Pick<PartnerTermsAcceptanceRecord, 'documentId' | 'privacyDocumentId'>;

/** Whether these acceptances include one signature for the current pair. */
export function signedCurrent(state: PartnerTermsState, acceptances: PairAcceptance[]) {
  if (!state.document || !state.privacy) return false;
  return acceptances.some(row => sameUuid(row.documentId, state.document!.id) && sameUuid(row.privacyDocumentId, state.privacy!.id));
}

/** An activated branch that can log in, while the Terms are on, without a signature for the current pair. */
export function owesSignature(state: PartnerTermsState, branch: { status: string }, acceptances: PairAcceptance[]) {
  return state.on && PROMPTED_BRANCH_STATUSES.has(branch.status) && !signedCurrent(state, acceptances);
}

export type AcceptanceTerms = {
  version: string;
  documentId: string;
  privacyVersion: string;
  privacyDocumentId: string;
};

/** The versions a new acceptance records: the current pair's. */
export function acceptanceTerms(state: PartnerTermsState): AcceptanceTerms | null {
  return state.on && state.document && state.privacy
    ? { version: state.document.version, documentId: state.document.id, privacyVersion: state.privacy.version, privacyDocumentId: state.privacy.id }
    : null;
}

// ---------------------------------------------------------------------------
// The login gate: views, the hold, and the signature, per branch and pair.

type GateRepo = Pick<PartnerTermsRepository, 'findGate' | 'saveGate'>;
type Pair = { organisationId: string; termsDocumentId: string; privacyDocumentId: string };

async function loadGate(repo: GateRepo, pair: Pair) {
  return await repo.findGate(pair.organisationId, pair.termsDocumentId, pair.privacyDocumentId)
    ?? emptyGate(pair.organisationId, pair.termsDocumentId, pair.privacyDocumentId);
}

export type GateViewer = { uid: string; email: string | null; name: string; sessionHash: string };

export type HoldResult = {
  held: boolean;
  /** This call made this session the holder (not a heartbeat): a fresh view. */
  newlyHeld: boolean;
  /** Who has the documents open, when it is someone else. */
  holderName: string | null;
  gate: PartnerTermsGateRecord;
};

/**
 * Claims or refreshes the hold for this session. Granted when nobody holds it, this
 * session already does, or the holder has been silent for GATE_HOLD_MS. The first
 * claim by a user also counts as a view (and starts the 7-day reminder clock).
 */
export async function claimGateHold(repo: GateRepo, pair: Pair, viewer: GateViewer, now: Date): Promise<HoldResult> {
  const gate = await loadGate(repo, pair);
  if (gate.signedAt) return { held: false, newlyHeld: false, holderName: null, gate };
  if (heldByOther(gate, viewer.sessionHash, now)) return { held: false, newlyHeld: false, holderName: gate.holderName, gate };
  const at = now.toISOString();
  const newHolder = gate.holderSessionHash !== viewer.sessionHash;
  const next: PartnerTermsGateRecord = {
    ...gate,
    firstViewedAt: gate.firstViewedAt ?? at,
    firstViewedByUid: gate.firstViewedByUid ?? viewer.uid,
    firstViewedByEmail: gate.firstViewedByEmail ?? viewer.email,
    lastViewedAt: newHolder ? at : gate.lastViewedAt,
    viewCount: newHolder ? gate.viewCount + 1 : gate.viewCount,
    holderUid: viewer.uid,
    holderName: viewer.name,
    holderSessionHash: viewer.sessionHash,
    holderSeenAt: at,
  };
  await repo.saveGate(next);
  // Two users claiming in the same instant: the row that landed decides.
  const landed = await repo.findGate(pair.organisationId, pair.termsDocumentId, pair.privacyDocumentId) ?? next;
  const held = landed.holderSessionHash === viewer.sessionHash;
  return { held, newlyHeld: held && newHolder, holderName: held ? null : landed.holderName, gate: landed };
}

/** Lets the next user in at once: on log out, or when the holder closes the tab. */
export async function releaseGateHold(repo: GateRepo, pair: Pair, sessionHash: string) {
  const gate = await repo.findGate(pair.organisationId, pair.termsDocumentId, pair.privacyDocumentId);
  if (!gate || gate.holderSessionHash !== sessionHash) return;
  await repo.saveGate({ ...gate, holderUid: null, holderName: null, holderSessionHash: null, holderSeenAt: null });
}

export async function recordGateSigned(repo: GateRepo, pair: Pair, now: Date) {
  const gate = await loadGate(repo, pair);
  if (gate.signedAt) return gate;
  const next = { ...gate, signedAt: now.toISOString(), holderUid: null, holderName: null, holderSessionHash: null, holderSeenAt: null };
  await repo.saveGate(next);
  return next;
}
