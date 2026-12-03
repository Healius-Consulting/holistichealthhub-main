import type { OnboardingAwaitingMessage, OnboardingHoldMessage } from '../shared/api';
export type StaffRole = 'hhh_admin' | 'pharmacy_staff';

export interface AuthenticatedStaff {
  uid: string;
  email: string;
  name: string;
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
  missing: Array<'email' | 'name'>;
  email: string | null;
  firstName: string | null;
  lastName: string | null;
}

/** Curaleaf account form values PharmSmart sent. A missing key is left for the pharmacy to type. */
export type PharmsmartPrefill = Partial<Record<
  | 'contactName'
  | 'pharmacyName'
  | 'registeredCompanyName'
  | 'deliveryAddress'
  | 'invoiceAddress'
  | 'pharmacyPhone'
  | 'pharmacyEmail'
  | 'accountsEmail'
  | 'accountsPhone'
  | 'faxNumber'
  | 'superintendentFirstName'
  | 'superintendentLastName'
  | 'superintendentEmail'
  | 'superintendentPhone'
  | 'managerFirstName'
  | 'managerLastName'
  | 'managerEmail'
  | 'managerPhone',
  string
>>;

export interface PharmsmartWelcome {
  email: string | null;
  firstName: string | null;
  lastName: string | null;
  gphcNumber?: string | null;
  pharmsmartPharmacyId?: string | null;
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
  /** Server-signed PharmSmart names, sent back with the Terms for the soft name check. */
  pharmsmartTicket?: string | null;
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
