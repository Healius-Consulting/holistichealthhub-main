import { staffJobRole, type StaffJobRole } from '../../domain/identity/job-role.js';
import { createHash } from 'node:crypto';
import { HttpError } from '../../domain/common/errors.js';
import {
  canReattachByEmail,
  issuePharmsmartEmailCodeTicket,
  newPharmsmartEmailCode,
  readPharmsmartEmailCodeTicket,
  choosePharmsmartAccount,
  issuePharmsmartSetupTicket,
  parsePharmsmartPharmacyInfo,
  pharmsmartDisplayName,
  pharmsmartPersonEmail,
  pharmsmartSetupGaps,
  readPharmsmartSetupTicket,
  resolvePharmsmartPharmacy,
  type PharmsmartPrefill,
  type PharmsmartSetupGap,
  type PharmsmartStaffCandidate,
} from '../../domain/identity/pharmsmart-sso.js';
import type { PharmsmartDetails } from '../../domain/organisation/pharmsmart-details.js';
import { PHARMACY_OFFBOARDED_MESSAGE } from '../../security/require-staff.js';
import { compactGphcNumber, PHARMACY_ON_HOLD_MESSAGE, type PharmacyOnboardingStatus } from '../../domain/pharmacy-onboarding/request.js';
import type { AppendAuditInput } from '../../repositories/ports/identity.port.js';
import type { OnboardingHoldReason } from '../../domain/pharmacy-onboarding/content.js';
import type { OnboardingAwaitingMessage, OnboardingHoldMessage } from '../pharmacy-onboarding/onboarding-content.js';
import { bestEffort, type ClickupHooks } from '../clickup/clickup-hooks.js';

export type PharmsmartRedeemContext = {
  requestId: string | null;
  ipHash: string | null;
};

/** PharmSmart's lasting pharmacy and person ids, as recorded on each sign-in audit entry. */
type PharmsmartEntryKeys = { pharmsmartPharmacyKey: string | null; pharmsmartUserKey: string | null };

type PharmacyLink = {
  id: string;
  gphcNumber: string;
  pharmsmartPharmacyKey?: string | null;
  primaryContactUid?: string | null;
  /** ON_HOLD: the branch's onboarding is on hold, so no session is opened. */
  status?: string;
  name?: string;
};

export type PharmsmartLoginResult =
  | { status: 'ready'; customToken: string }
  | {
    /** A 6-digit code went to `email`: send it back with `codeTicket` to finish setup. */
    status: 'verify';
    codeTicket: string;
    email: string;
    pharmacyName: string | null;
  }
  | {
    status: 'setup';
    ticket: string;
    missing: PharmsmartSetupGap[];
    /** The branch the new account will belong to, so the person knows where they are signing in. */
    pharmacyName: string | null;
  }
  | {
    status: 'welcome';
    gphcNumber: string | null;
    /** NHS ODS code PharmSmart holds for the premises, shown with the pharmacy details. */
    odsCode: string | null;
    prefill: PharmsmartPrefill;
    /**
     * The GPhC's latest onboarding request, when it is still waiting (`pending`) or
     * held (`on_hold`): the page shows that instead of the forms. `terms_outstanding`
     * is a waiting request whose Partner Terms were never accepted: the page resumes
     * at the Terms step. Null shows the forms.
     */
    onboardingRequest: PharmsmartOnboardingRequestState;
    /**
     * The hold message for its reason, merged for the branch: set when the request is
     * on hold, and when an activated branch on hold signs in. Shown instead of the
     * forms or the account.
     */
    hold: OnboardingHoldMessage | null;
    /** The Awaiting activation wording, merged for the branch: set when the request is `pending`. */
    awaiting: OnboardingAwaitingMessage | null;
    /** Whether a new sign-up must accept the Partner Terms (they are switched on). Off: no Terms step. */
    termsRequired: boolean;
    /**
     * The request to accept the Terms against when `terms_outstanding`, and the request the
     * optional Worldpay application belongs to while `pending` (the awaiting page offers it).
     */
    termsRequest: { id: string; pharmacyName: string; registeredCompanyName: string } | null;
  };

export type PharmsmartOnboardingRequestState = 'pending' | 'on_hold' | 'terms_outstanding' | null;

type LatestOnboardingRequest = {
  id: string;
  status: PharmacyOnboardingStatus;
  termsAccepted: boolean;
  /**
   * The request still has to sign at sign-up: the Terms are on and its Curaleaf
   * application has not gone (a request sent while the Terms were off waits for the
   * login prompt after Activate instead). Omitted: treated as required.
   */
  signupTermsRequired?: boolean;
  pharmacyName: string;
  registeredCompanyName: string;
  holdReason?: OnboardingHoldReason | null;
};

function onboardingRequestState(request: LatestOnboardingRequest | null | undefined): PharmsmartOnboardingRequestState {
  if (request?.status === 'PENDING') return request.termsAccepted || request.signupTermsRequired === false ? 'pending' : 'terms_outstanding';
  if (request?.status === 'ON_HOLD') return 'on_hold';
  return null;
}

/**
 * Redeem a PharmSmart `?token=` on our server (Dec 2026 payload).
 * The pharmacy key, or the GPhC for a branch with no key yet, selects the branch.
 * The person key selects the person's own account there; a person PharmSmart has not
 * signed in before types their name and email once. A GPhC with no branch returns the
 * onboarding guide and creates nothing. Pharmacy operational mail stays on the pharmacy inbox.
 */
export class PharmsmartSsoService {
  constructor(private readonly deps: {
    fetchPharmacyInfo: (token: string) => Promise<string>;
    listOrganisations: () => Promise<PharmacyLink[]>;
    findLatestOnboardingRequest: (gphcNumber: string) => Promise<LatestOnboardingRequest | null>;
    /** The account holding a PharmSmart person key, whatever its status. */
    findStaffByKey: (pharmsmartUserKey: string) => Promise<PharmsmartStaffCandidate | null>;
    findEmailOwner: (email: string) => Promise<PharmsmartStaffCandidate | 'unlinked' | null>;
    /** Signs a keyed account in again: claims and profile refreshed. */
    adoptAccount: (staff: PharmsmartStaffCandidate, pharmsmartUserKey: string) => Promise<void>;
    /** Creates the person's account. Throws if the key was taken in the meantime (the caller looks it up again). */
    createAccount: (input: { email: string; displayName: string; organisationId: string; pharmsmartUserKey: string }) => Promise<string>;
    /** Emails the setup verification code. Throws if it could not be sent. */
    sendEmailCode: (input: { to: string; code: string; idempotencyKey: string }) => Promise<void>;
    /** Saves the job the person picked on the setup form (a label; grants nothing). */
    setJobRole: (uid: string, jobRole: StaffJobRole) => Promise<void>;
    /** Saves the pharmacy key on a branch that has none. */
    linkPharmacyKey: (organisationId: string, pharmacyKey: string) => Promise<boolean>;
    /** Fills blank branch details and queues differences for review. Best effort: never fails sign-in. */
    recordDetails?: (organisationId: string, details: PharmsmartDetails, context: PharmsmartRedeemContext) => Promise<unknown>;
    createCustomToken: (uid: string, claims: { pharmsmartSso: true }) => Promise<string>;
    audit: (input: AppendAuditInput) => Promise<void>;
    setupSecret: string;
    /** 2.11 stage-1 record and ClickUp Interest card (application/clickup). Best effort: never fails sign-in. */
    recordFirstVisit?: ClickupHooks['firstVisit'];
    /** The hold page wording for a reason, merged with the branch name. */
    holdMessage: (reason: OnboardingHoldReason | null, branchName: string) => Promise<OnboardingHoldMessage>;
    /** The hold message for an activated branch on hold (its request's reason). */
    branchHoldMessage: (branch: { id: string; name?: string | null }) => Promise<OnboardingHoldMessage>;
    /** The Awaiting activation wording, merged with the branch name. Omitted: the page's own default. */
    awaitingMessage?: (branchName: string) => Promise<OnboardingAwaitingMessage>;
    /** Whether the Partner Terms are switched on. Omitted: off. */
    termsRequired?: () => Promise<boolean>;
  }) {}

  async redeem(token: string, context: PharmsmartRedeemContext): Promise<PharmsmartLoginResult> {
    let raw: string;
    try {
      raw = await this.deps.fetchPharmacyInfo(token);
    } catch {
      await this.refuse(null, 'UNAVAILABLE', context);
      throw new HttpError(502, 'PharmSmart could not be reached. Sign in with the pharmacy\'s Holistic Health Hub account.', 'PHARMSMART_UNAVAILABLE');
    }

    const info = parsePharmsmartPharmacyInfo(raw);
    if (info.status === 'expired') {
      await this.refuse(null, 'EXPIRED', context);
      throw new HttpError(401, 'This PharmSmart link has expired. Sign in with the pharmacy\'s Holistic Health Hub account.', 'PHARMSMART_TOKEN_EXPIRED');
    }
    if (info.status !== 'pharmacy') {
      await this.refuse(null, 'REJECTED', context);
      throw new HttpError(401, 'This PharmSmart link could not be used. Sign in with the pharmacy\'s Holistic Health Hub account.', 'PHARMSMART_TOKEN_REJECTED');
    }

    // PharmSmart's lasting ids for the pharmacy and the person, kept on every sign-in record so
    // we can see who and what came in, even before a branch or account exists. Never the token.
    const keys: PharmsmartEntryKeys = { pharmsmartPharmacyKey: info.pharmacyKey, pharmsmartUserKey: info.userKey };

    const pharmacies = await this.deps.listOrganisations();
    const matched = resolvePharmsmartPharmacy(pharmacies, { pharmacyKey: info.pharmacyKey, gphcNumber: info.gphcNumber });
    if (matched.status !== 'matched') {
      if (matched.reason === 'NOT_FOUND') {
        // What PharmSmart sent for the pharmacy (business details, no person), so admin can
        // link the key when PharmSmart's GPhC differs from ours (pharmsmart-unmatched.service.ts).
        await this.refuse(null, 'WELCOME', context, keys, {
          gphcNumber: info.gphcNumber.slice(0, 40),
          odsCode: info.odsCode,
          pharmacyName: info.prefill.pharmacyName ?? null,
          postcode: info.details.postcode ? info.details.postcode.slice(0, 12) : null,
        });
        const gphcNumber = compactGphcNumber(info.gphcNumber);
        const request = gphcNumber ? await this.deps.findLatestOnboardingRequest(gphcNumber) : null;
        // PharmSmart's pharmacy key stays on our side: the ClickUp card has no PharmSmart id now.
        if (!request) await bestEffort('first visit', () => this.deps.recordFirstVisit?.({ gphcNumber, pharmsmartPharmacyId: null, tradingName: info.prefill.pharmacyName }));
        const state = onboardingRequestState(request);
        const hold = state === 'on_hold' && request
          ? await this.deps.holdMessage(request.holdReason ?? null, request.pharmacyName)
          : null;
        // Wording is admin content; a read failure falls back to the page's own default.
        const awaiting = state === 'pending' && request && this.deps.awaitingMessage
          ? await this.deps.awaitingMessage(request.pharmacyName).catch(() => null)
          : null;
        return {
          status: 'welcome',
          gphcNumber: info.gphcNumber,
          odsCode: info.odsCode,
          prefill: info.prefill,
          onboardingRequest: state,
          hold,
          awaiting,
          termsRequired: await this.deps.termsRequired?.().catch(() => false) ?? false,
          termsRequest: (state === 'terms_outstanding' || state === 'pending') && request
            ? { id: request.id, pharmacyName: request.pharmacyName, registeredCompanyName: request.registeredCompanyName }
            : null,
        };
      }
      await this.refuse(null, matched.reason, context, keys);
      if (matched.reason === 'KEY_CONFLICT') {
        throw new HttpError(409, 'This pharmacy is linked to a different PharmSmart account. Contact an HHH administrator.', 'PHARMSMART_KEY_CONFLICT');
      }
      throw new HttpError(403, 'This pharmacy is not on Holistic Health Hub yet. Sign in with the pharmacy account if it has already been invited.', 'PHARMACY_NOT_LINKED');
    }

    // A branch on hold: no account and no session, only its hold message.
    const branch = pharmacies.find(pharmacy => pharmacy.id === matched.organisationId);
    if (branch?.status === 'OFFBOARDED') {
      await this.refuse(branch.id, 'OFFBOARDED', context, keys);
      throw new HttpError(403, PHARMACY_OFFBOARDED_MESSAGE, 'PHARMACY_OFFBOARDED');
    }

    // First PharmSmart sign-in since the Dec 2026 payload: the branch was found by GPhC, so keep its key.
    const keyLinked = matched.linkKey ? await this.deps.linkPharmacyKey(matched.organisationId, info.pharmacyKey) : false;

    if (branch?.status === 'ON_HOLD') {
      await this.refuse(branch.id, 'ON_HOLD', context, keys);
      return {
        status: 'welcome',
        gphcNumber: info.gphcNumber,
        odsCode: info.odsCode,
        prefill: info.prefill,
        onboardingRequest: 'on_hold',
        hold: await this.deps.branchHoldMessage({ id: branch.id, name: branch.name ?? null }),
        awaiting: null,
        termsRequired: false,
        termsRequest: null,
      };
    }

    const recordDetails = this.deps.recordDetails;
    if (recordDetails) {
      await bestEffort('PharmSmart details', () => recordDetails(matched.organisationId, info.details, context));
    }

    return this.openPerson(matched.organisationId, info.userKey, branch?.name ?? null, context, {
      via: matched.via,
      pharmacyKeyLinked: keyLinked,
    }, keys);
  }

  /**
   * Setup, in two steps. First the person's name and email: a 6-digit code goes to that email and
   * a code ticket comes back (`verify`). Then the code: once it matches, the email is proven, so
   * it reattaches their existing PharmSmart-made login here or creates their account, verified.
   */
  async completeSetup(input: {
    ticket?: string | null;
    email?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    jobRole?: string | null;
    codeTicket?: string | null;
    code?: string | null;
  }, context: PharmsmartRedeemContext): Promise<PharmsmartLoginResult> {
    const confirming = Boolean(input.codeTicket);
    const verified = confirming ? readPharmsmartEmailCodeTicket(input.codeTicket ?? '', input.code ?? '', this.deps.setupSecret) : null;
    const claims = confirming ? verified : readPharmsmartSetupTicket(input.ticket ?? '', this.deps.setupSecret);
    if (confirming && !verified) {
      await this.refuse(null, 'EMAIL_CODE_INVALID', context);
      throw new HttpError(400, 'That code is not right, or it has expired. Check the email, or send a new code.', 'PHARMSMART_EMAIL_CODE_INVALID');
    }
    if (!claims) {
      throw new HttpError(401, 'This PharmSmart sign-in has expired. Open the link from PharmSmart again.', 'PHARMSMART_TOKEN_EXPIRED');
    }
    const pharmacies = await this.deps.listOrganisations();
    const branch = pharmacies.find(pharmacy => pharmacy.id === claims.organisationId);
    const keys: PharmsmartEntryKeys = { pharmsmartPharmacyKey: branch?.pharmsmartPharmacyKey ?? null, pharmsmartUserKey: claims.pharmsmartUserKey };
    if (!branch) {
      await this.refuse(null, 'NOT_FOUND', context, keys);
      throw new HttpError(403, 'This pharmacy is not on Holistic Health Hub yet. Sign in with the pharmacy account if it has already been invited.', 'PHARMACY_NOT_LINKED');
    }
    if (branch.status === 'OFFBOARDED') {
      await this.refuse(branch.id, 'OFFBOARDED', context, keys);
      throw new HttpError(403, PHARMACY_OFFBOARDED_MESSAGE, 'PHARMACY_OFFBOARDED');
    }
    // Put on hold since the PharmSmart link was opened: refused like a password sign-in.
    if (branch.status === 'ON_HOLD') {
      await this.refuse(branch.id, 'ON_HOLD', context, keys);
      const hold = await this.deps.branchHoldMessage({ id: branch.id, name: branch.name ?? null }).catch(() => null);
      throw new HttpError(403, PHARMACY_ON_HOLD_MESSAGE, 'PHARMACY_ON_HOLD', { hold });
    }

    // Opened in two tabs: the first tab already made the account.
    const existing = await this.deps.findStaffByKey(claims.pharmsmartUserKey);
    if (existing) {
      return this.openPerson(claims.organisationId, claims.pharmsmartUserKey, branch.name ?? null, context, { via: 'setup', pharmacyKeyLinked: false }, keys);
    }

    const person = verified
      ? { email: verified.email, firstName: verified.firstName, lastName: verified.lastName }
      : {
        email: pharmsmartPersonEmail(input.email),
        firstName: input.firstName?.replace(/\s+/g, ' ').trim() || null,
        lastName: input.lastName?.replace(/\s+/g, ' ').trim() || null,
      };
    if (pharmsmartSetupGaps(person).length > 0 || !person.email || !person.firstName || !person.lastName) {
      throw new HttpError(400, 'Add your first name, last name and email.', 'PHARMSMART_SETUP_INCOMPLETE');
    }
    // An email that already signs in elsewhere is refused before any code is sent. Only a login
    // the old PharmSmart sign-in made at this same pharmacy, with no person key yet, can be
    // reattached (see canReattachByEmail): never a password account, an admin or another pharmacy.
    const emailOwner = await this.deps.findEmailOwner(person.email);
    const reattach = emailOwner && emailOwner !== 'unlinked' && canReattachByEmail(emailOwner, claims.organisationId) ? emailOwner : null;
    if (emailOwner && !reattach) {
      await this.refuse(claims.organisationId, 'EMAIL_IN_USE', context, keys);
      const passwordAccount = emailOwner !== 'unlinked' && !emailOwner.pharmsmartSso && emailOwner.organisationId === claims.organisationId;
      throw new HttpError(409, passwordAccount
        ? 'This email already signs in to Holistic Health Hub with a password. Sign in with your email and password, or use a different email here.'
        : 'This email already has a Holistic Health Hub sign-in. Use a different email.', 'EMAIL_IN_USE');
    }

    if (!verified) {
      const code = newPharmsmartEmailCode();
      const codeTicket = issuePharmsmartEmailCodeTicket({
        organisationId: claims.organisationId,
        pharmsmartUserKey: claims.pharmsmartUserKey,
        email: person.email,
        firstName: person.firstName,
        lastName: person.lastName,
        jobRole: staffJobRole(input.jobRole),
      }, code, this.deps.setupSecret);
      try {
        await this.deps.sendEmailCode({ to: person.email, code, idempotencyKey: `pharmsmart-email-code:${createHash('sha256').update(codeTicket).digest('hex').slice(0, 40)}` });
      } catch (error) {
        console.error('[PharmSmart setup] Verification code email failed:', error instanceof Error ? error.message : error);
        throw new HttpError(502, 'We could not send the code just now. Check the email address and try again.', 'PHARMSMART_EMAIL_CODE_UNSENT');
      }
      await this.deps.audit({
        organisationId: claims.organisationId,
        event: 'auth.pharmsmart_email_code_sent',
        requestId: context.requestId,
        ipHash: context.ipHash,
        surface: 'pharmacy',
        details: { reattach: Boolean(reattach), ...keys },
      });
      return { status: 'verify', codeTicket, email: person.email, pharmacyName: branch.name ?? null };
    }

    // The code matched: the email is theirs.
    const jobRole = staffJobRole(verified.jobRole);
    if (reattach) {
      await this.deps.adoptAccount(reattach, claims.pharmsmartUserKey);
      await this.deps.setJobRole(reattach.uid, jobRole);
      await this.deps.audit({
        organisationId: claims.organisationId,
        actorUid: reattach.uid,
        actorRole: 'PHARMACY_STAFF',
        event: 'auth.pharmsmart_account_reattached',
        recordType: 'StaffUser',
        recordId: reattach.uid,
        requestId: context.requestId,
        ipHash: context.ipHash,
        surface: 'pharmacy',
        details: { account: 'pharmsmart-sso', via: 'email-code', ...keys },
      });
      return { status: 'ready', customToken: await this.deps.createCustomToken(reattach.uid, { pharmsmartSso: true }) };
    }

    const displayName = pharmsmartDisplayName(person);
    let uid: string;
    try {
      uid = await this.deps.createAccount({
        email: person.email,
        displayName,
        organisationId: claims.organisationId,
        pharmsmartUserKey: claims.pharmsmartUserKey,
      });
    } catch (error) {
      // Lost a race with another tab for the same person: sign into the account it made.
      if (await this.deps.findStaffByKey(claims.pharmsmartUserKey)) {
        return this.openPerson(claims.organisationId, claims.pharmsmartUserKey, branch.name ?? null, context, { via: 'setup', pharmacyKeyLinked: false }, keys);
      }
      throw error;
    }
    await this.deps.setJobRole(uid, jobRole);

    await this.deps.audit({
      organisationId: claims.organisationId,
      actorUid: uid,
      actorRole: 'PHARMACY_STAFF',
      event: 'auth.pharmsmart_account_created',
      recordType: 'StaffUser',
      recordId: uid,
      requestId: context.requestId,
      ipHash: context.ipHash,
      surface: 'pharmacy',
      details: { account: 'pharmsmart-sso', ...keys },
    });
    return { status: 'ready', customToken: await this.deps.createCustomToken(uid, { pharmsmartSso: true }) };
  }

  private async openPerson(
    organisationId: string,
    pharmsmartUserKey: string,
    pharmacyName: string | null,
    context: PharmsmartRedeemContext,
    how: { via: 'key' | 'gphc' | 'setup'; pharmacyKeyLinked: boolean },
    keys: PharmsmartEntryKeys,
  ): Promise<PharmsmartLoginResult> {
    const keyOwner = await this.deps.findStaffByKey(pharmsmartUserKey);
    const choice = choosePharmsmartAccount({ organisationId, keyOwner });

    if (choice.action === 'setup') {
      return {
        status: 'setup',
        ticket: issuePharmsmartSetupTicket({ organisationId, pharmsmartUserKey }, this.deps.setupSecret),
        missing: choice.missing,
        pharmacyName,
      };
    }
    if (choice.action === 'blocked' || !keyOwner) {
      const reason = choice.action === 'blocked' ? choice.reason : 'NOT_FOUND';
      await this.refuse(organisationId, reason, context, keys);
      if (reason === 'ACCOUNT_DISABLED') {
        throw new HttpError(403, 'This sign-in has been disabled. Contact an HHH administrator.', 'ACCOUNT_DISABLED');
      }
      throw new HttpError(409, 'Your PharmSmart sign-in is already linked to another pharmacy on Holistic Health Hub. Contact an HHH administrator.', 'PHARMSMART_OTHER_PHARMACY');
    }

    await this.deps.adoptAccount(keyOwner, pharmsmartUserKey);
    await this.deps.audit({
      organisationId,
      actorUid: keyOwner.uid,
      actorRole: 'PHARMACY_STAFF',
      event: 'auth.pharmsmart_redeemed',
      recordType: 'StaffUser',
      recordId: keyOwner.uid,
      requestId: context.requestId,
      ipHash: context.ipHash,
      surface: 'pharmacy',
      details: { account: 'pharmsmart-sso', via: how.via, pharmacyKeyLinked: how.pharmacyKeyLinked, ...keys },
    });
    return { status: 'ready', customToken: await this.deps.createCustomToken(keyOwner.uid, { pharmsmartSso: true }) };
  }

  private async refuse(
    organisationId: string | null,
    reason: string,
    context: PharmsmartRedeemContext,
    keys?: PharmsmartEntryKeys,
    sent?: { gphcNumber: string; odsCode: string | null; pharmacyName: string | null; postcode: string | null },
  ) {
    await this.deps.audit({
      organisationId,
      event: 'auth.pharmsmart_sso_refused',
      requestId: context.requestId,
      ipHash: context.ipHash,
      surface: 'pharmacy',
      details: { reason, ...keys, ...(sent ? { sent } : {}) },
    });
  }
}
