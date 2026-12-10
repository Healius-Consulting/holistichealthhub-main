import type { StaffJobRole } from './jobRole';
import type { OnboardingAwaitingMessage, OnboardingHoldMessage } from '../shared/api';
export type StaffRole = 'hhh_admin' | 'pharmacy_staff';

export interface AuthenticatedStaff {
  uid: string;
  email: string;
  name: string;
  /** Their own job label (jobRole.ts): Superintendent, Pharmacist, Manager or Staff. */
  jobRole?: StaffJobRole;
  role: StaffRole;
  organisationId?: string;
  emailVerified: boolean;
  mfaEnrolled: boolean;
  surface?: 'pharmacy' | 'admin';
  idleExpiresAt?: string;
  absoluteExpiresAt?: string;
}

export type AuthPhase =
  | 'loading'
  | 'unconfigured'
  | 'anonymous'
  | 'email-unverified'
  | 'mfa-challenge'
  | 'mfa-enrollment'
  | 'authenticated'
  | 'error';

export interface PharmsmartSetup {
  ticket: string;
  /** PharmSmart sends no person (Dec 2026 payload): a first sign-in always asks for both. */
  missing: Array<'email' | 'name'>;
  /** The branch the new account will belong to. */
  pharmacyName: string | null;
  /** Set once a 6-digit code was emailed: the code step shows, with these details for a resend. */
  codeTicket?: string | null;
  person?: { email: string; firstName: string; lastName: string; jobRole?: StaffJobRole } | null;
}

/** Curaleaf account form values PharmSmart sent. A missing key is left for the pharmacy to type. */
export type PharmsmartPrefill = Partial<Record<'pharmacyName' | 'deliveryAddress', string>>;

export interface PharmsmartWelcome {
  /** Who is visiting, when known: the signed-in staff member on the portal. PharmSmart sends no person. */
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  /** From PharmSmart: shown read-only on the Curaleaf form. */
  gphcNumber?: string | null;
  /** NHS ODS code PharmSmart holds for the premises: shown read-only on the Curaleaf form. */
  odsCode?: string | null;
  prefill?: PharmsmartPrefill;
  /** Set when this GPhC already has a request waiting or on hold: the page shows that, not the forms. */
  onboardingRequest?: PharmsmartOnboardingRequestState;
  /**
   * Set when `onboardingRequest` is `on_hold`, and when an activated branch on hold
   * signs in: the hold message for its reason, merged for the branch. Shown in place
   * of the forms or the account.
   */
  hold?: OnboardingHoldMessage | null;
  /** Set when `onboardingRequest` is `pending`: the admin-edited Awaiting activation wording, merged for the branch. */
  awaiting?: OnboardingAwaitingMessage | null;
  /** Whether sign-up asks for the Partner Terms (HHH switched them on). Undefined: the page asks the API. */
  termsRequired?: boolean;
  /** The request whose Partner Terms are still to accept, when `onboardingRequest` is `terms_outstanding`. */
  termsRequest?: PharmsmartTermsRequest | null;
}

/** `terms_outstanding`: the Curaleaf form arrived but the Terms were never accepted, so the page resumes there. */
export type PharmsmartOnboardingRequestState = 'pending' | 'on_hold' | 'terms_outstanding' | null;

export type PharmsmartTermsRequest = { id: string; pharmacyName: string; registeredCompanyName: string };

export interface AuthState {
  phase: AuthPhase;
  staff: AuthenticatedStaff | null;
  error: string | null;
  notice: string | null;
  sessionWarning?: boolean;
  pharmsmartSetup?: PharmsmartSetup | null;
  pharmsmartWelcome?: PharmsmartWelcome | null;
  /** Set when sign-in was refused because the pharmacy is suspended or on hold. */
  accountState?: 'on_hold' | 'suspended' | 'offboarded' | null;
  /** With `accountState: 'on_hold'`: the hold message for its reason, when the API sent it. */
  accountHold?: OnboardingHoldMessage | null;
}
