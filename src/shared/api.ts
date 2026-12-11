import { shouldDispatchSessionEnded } from './sessionEnded';
import { assertNotDemoWrite } from './demoGuard';
import type { OnboardingContent, OnboardingContentKey, OnboardingEmailKind, OnboardingHoldReason } from '../../services/api-sql/src/domain/pharmacy-onboarding/content.ts';
import type { OnboardingEmailLogEntry } from '../../services/api-sql/src/application/pharmacy-onboarding/onboarding-emails.ts';
import type { PharmsmartOnboardingRequestState, PharmsmartPrefill, PharmsmartTermsRequest } from '../auth/types';
import type {
  CuraleafConnectionStatus,
  CuraleafActivationInput,
  CreateOrganisationInput,
  CreatedOrganisation,
  EligibilitySubmissionInput,
  EligibilitySubmissionReceipt,
  PharmacyStaffAccount,
  PharmacyStaffInvitation,
  CreatePharmacyStaffInput,
  PlatformAdminAccount,
  PlatformAdminInvitation,
  StaffInvitationResend,
  CreatePlatformAdminInput,
  PortalOrganisation,
  PublicPharmacy,
  StaffAccessibilityPreferences,
  PortalSession,
  UpdateOrganisationInput,
  UpdatePharmacyProfileInput,
  PaymentSettings,
  CuraleafCatalogue,
  CuraleafQuote,
  CuraleafQuoteRequestItem,
  PortalPatientDirectoryRecord,
  PortalOrderInput,
  PortalOrderRecord,
  ExpiryCheckState,
  PrescriptionSerialAvailability,
  PrescriptionUploadRequest,
  PrescriptionUploadTarget,
  CuraleafClinicScan,
  WorldpayConnectionInput,
  WorldpayConnectionStatus,
  AdminReferralFinanceReport,
  PatientRegisterExportResult,
  GoLiveReadiness,
  SetupTaskId,
  AuthenticatedSession,
  PharmacyOverview,
  PharmacyPrescriptionFinanceReport,
  PostcodeSearchReceipt,
  ReferralTokenResolution,
  V2EligibilityQueueItem,
  V2IntakeInput,
  V2IntakeReceipt,
  PharmsmartChange,
  AdminPharmsmartChanges,
} from './contracts';

const configuredApiUrl = import.meta.env.VITE_API_BASE_URL as string | undefined;
const API_BASE_URL = configuredApiUrl?.trim().startsWith('/')
  ? configuredApiUrl.replace(/\/$/, '')
  : import.meta.env.DEV && configuredApiUrl?.trim()
    ? configuredApiUrl.replace(/\/$/, '')
    : '';

function apiBaseUrl() {
  // The portal root login is a neutral entry point. Its auth requests are
  // explicitly routed server-side to the role-derived surface.
  if (typeof window !== 'undefined' && window.location.pathname === '/login') return '';
  return API_BASE_URL;
}

export const isApiConfigured = true;

type ApiSecurityTokenProvider = () => Promise<Record<string, string>>;
let securityTokenProvider: ApiSecurityTokenProvider | null = null;
let csrfToken: string | null = null;
const GET_CACHE_TTL_MS = 10_000;
const responseCache = new Map<string, { expiresAt: number; value: unknown }>();
const inFlightGets = new Map<string, { generation: number; request: Promise<unknown> }>();
let cacheGeneration = 0;

function invalidateResponseCache() {
  cacheGeneration += 1;
  responseCache.clear();
  inFlightGets.clear();
}

export function setApiSecurityTokenProvider(provider: ApiSecurityTokenProvider | null) {
  securityTokenProvider = provider;
  invalidateResponseCache();
}

export function setApiCsrfToken(token: string | null) {
  csrfToken = token;
  invalidateResponseCache();
}

export type ApiFieldIssue = { path: string; message: string };

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string;
  /** Field-level validation issues from the server, when it names them. */
  readonly details: ApiFieldIssue[];
  /** The server's `details` as sent, for refusals that carry an object (PHARMACY_ON_HOLD sends `{ hold }`). */
  readonly rawDetails: unknown;

  constructor(status: number, code: string, message: string, details: ApiFieldIssue[] = [], rawDetails: unknown = undefined) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.rawDetails = rawDetails;
    this.name = 'ApiRequestError';
  }
}

function fieldIssues(value: unknown): ApiFieldIssue[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(entry => {
    const issue = entry as { path?: unknown; message?: unknown };
    return typeof issue?.message === 'string' ? [{ path: String(issue.path ?? ''), message: issue.message }] : [];
  });
}

/** "The request contains invalid fields" is useless on its own; say which. */
export function describeApiError(error: unknown, fallback: string) {
  if (!(error instanceof Error)) return fallback;
  if (error instanceof ApiRequestError && error.details.length) {
    return `${error.message} ${error.details.map(issue => (issue.path ? `${issue.path}: ${issue.message}` : issue.message)).join('; ')}`;
  }
  return error.message;
}

async function performApiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const securityHeaders = securityTokenProvider ? await securityTokenProvider() : {};
  const method = (init?.method || 'GET').toUpperCase();
  assertNotDemoWrite(method, path);
  const response = await fetch(`${apiBaseUrl()}${path}`, {
    ...init,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...securityHeaders, ...(!['GET', 'HEAD', 'OPTIONS'].includes(method) && csrfToken ? { 'X-CSRF-Token': csrfToken } : {}), ...init?.headers },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { code?: string; message?: string; details?: unknown } | null;
    const retryAfter = response.headers.get('retry-after');
    const rateMessage = response.status === 429
      ? `Too many requests. Try again${retryAfter ? ` in ${retryAfter} seconds` : ' shortly'}.`
      : null;
    const code = body?.code ?? 'REQUEST_FAILED';
    if (shouldDispatchSessionEnded(response.status, code, typeof window === 'undefined' ? '' : window.location.pathname)) {
      window.dispatchEvent(new CustomEvent('hhh:session-ended', { detail: { code, details: body?.details } }));
    }
    // The branch owes the Partner Terms (a new version, mid-session): bring the login gate back. Never a sign-out.
    if (response.status === 403 && code === 'TERMS_ACCEPTANCE_REQUIRED' && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('hhh:terms-required'));
    }
    throw new ApiRequestError(response.status, code, body?.message || rateMessage || `Request failed with status ${response.status}.`, fieldIssues(body?.details), body?.details);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}

type ApiRequestInit = RequestInit & { skipGetCache?: boolean };

async function apiRequest<T>(path: string, init?: ApiRequestInit): Promise<T> {
  const { skipGetCache, ...fetchInit } = init ?? {};
  const method = (fetchInit.method || 'GET').toUpperCase();
  if (method !== 'GET' || skipGetCache) {
    if (method !== 'GET') invalidateResponseCache();
    return performApiRequest<T>(path, fetchInit);
  }

  const cached = responseCache.get(path);
  if (cached && cached.expiresAt > Date.now()) return cached.value as T;
  if (cached) responseCache.delete(path);

  const generation = cacheGeneration;
  const existing = inFlightGets.get(path);
  if (existing?.generation === generation) return existing.request as Promise<T>;

  const request = performApiRequest<T>(path, fetchInit)
    .then(value => {
      if (cacheGeneration === generation) {
        responseCache.set(path, { value, expiresAt: Date.now() + GET_CACHE_TTL_MS });
      }
      return value;
    })
    .finally(() => {
      if (inFlightGets.get(path)?.request === request) inFlightGets.delete(path);
    });
  inFlightGets.set(path, { generation, request });
  return request;
}

export function getPublicPharmacy(referralToken: string) {
  return apiRequest<PublicPharmacy>(`/v1/public/pharmacies/by-token/${encodeURIComponent(referralToken)}`);
}

export function searchPublicPharmacies(postcode: string) {
  return apiRequest<PostcodeSearchReceipt>('/v2/public/postcode-searches', { method: 'POST', body: JSON.stringify({ postcode }) });
}

export function resolvePublicReferralToken(referralToken: string) {
  return apiRequest<ReferralTokenResolution>('/v2/public/referral-tokens/resolve', { method: 'POST', body: JSON.stringify({ token: referralToken }) });
}

export function createV2Intake(input: V2IntakeInput) {
  return apiRequest<V2IntakeReceipt>('/v2/public/intakes', { method: 'POST', body: JSON.stringify(input) });
}

export function getAdminGeneralIntake() {
  return apiRequest<{ records: V2EligibilityQueueItem[]; nextCursor: string | null }>('/v2/portal/admin/intake/general');
}

export function getAdminPharmacyReferralIntake() {
  return apiRequest<{ records: V2EligibilityQueueItem[]; nextCursor: string | null }>('/v2/portal/admin/intake/pharmacy-referrals');
}

export function getAdminIntakeDetail(caseId: string) {
  return apiRequest<Record<string, unknown>>(`/v2/portal/admin/intake/${encodeURIComponent(caseId)}`);
}

export function getAssignmentCandidates(caseId: string, query = '') {
  return apiRequest<{ records: Array<Record<string, unknown>> }>(`/v2/portal/admin/intake/${encodeURIComponent(caseId)}/assignment-candidates?q=${encodeURIComponent(query)}`);
}

export type PatientAgreementChannel = 'phone' | 'email' | 'sms' | 'in_person' | 'not_applicable';

export function reassignIntake(caseId: string, input: {
  destinationOrganisationId: string;
  reasonCode: string;
  note: string | null;
  expectedVersion: number;
  /** Required by the server when the enquiry is being moved away from a pharmacy it is already with. */
  patientAgreementChannel?: PatientAgreementChannel | null;
}) {
  return apiRequest<Record<string, unknown>>(`/v2/portal/admin/intake/${encodeURIComponent(caseId)}/reassign`, { method: 'POST', body: JSON.stringify(input) });
}

export function updateIntakeFollowUp(caseId: string, input: { expectedVersion: number; followUpStatus: string; contact?: PatientContactInput }) {
  return apiRequest<Record<string, unknown>>(`/v2/portal/admin/intake/${encodeURIComponent(caseId)}/follow-up`, { method: 'PATCH', body: JSON.stringify(input) });
}

// ---- Release B: patient-contact log (Partner Terms 5.3) and SCR access log (2.3) -------

export type PatientContactChannel = 'PHONE' | 'EMAIL';
export type PatientContactDirection = 'OUTBOUND' | 'INBOUND';
export type PatientContactOutcome = 'REACHED' | 'NO_ANSWER' | 'VOICEMAIL' | 'EMAIL_SENT' | 'REPLY_RECEIVED' | 'WRONG_DETAILS';
export type ScrCheckOutcome = 'VIEWED' | 'NO_RECORD_FOUND' | 'PERMISSION_DECLINED';

export type PatientContactInput = {
  channel: PatientContactChannel;
  direction: PatientContactDirection;
  outcome: PatientContactOutcome;
  /** No clinical detail: at most 500 characters. */
  note: string;
  occurredAt?: string;
};

export type PatientContactEntry = Omit<PatientContactInput, 'note' | 'occurredAt'> & {
  id: string;
  organisationId: string | null;
  eligibilitySubmissionId: string;
  note: string | null;
  staffUid: string;
  staffName: string;
  occurredAt: string;
  createdAt: string;
};

export type ScrCheckInput = { outcome: ScrCheckOutcome; permissionGivenAt?: string | null; accessedAt?: string | null };

export type ScrCheckEntry = {
  id: string;
  organisationId: string;
  eligibilitySubmissionId: string;
  odsCode: string;
  accessedByUid: string;
  accessedByName: string;
  permissionGivenAt: string | null;
  accessedAt: string | null;
  outcome: ScrCheckOutcome;
  createdAt: string;
};

export type IntakeContactLog = {
  organisation: { id: string; name: string; odsCode: string | null } | null;
  contacts: PatientContactEntry[];
  scrChecks: ScrCheckEntry[];
};

export function getIntakeContactLog(caseId: string) {
  return apiRequest<IntakeContactLog>(`/v1/portal/admin/intake/${encodeURIComponent(caseId)}/contact-log`, { skipGetCache: true });
}

export function logPatientContact(caseId: string, input: PatientContactInput) {
  return apiRequest<{ contact: PatientContactEntry }>(`/v1/portal/admin/intake/${encodeURIComponent(caseId)}/contacts`, { method: 'POST', body: JSON.stringify(input) });
}

export function logScrCheck(caseId: string, input: ScrCheckInput) {
  return apiRequest<{ check: ScrCheckEntry }>(`/v1/portal/admin/intake/${encodeURIComponent(caseId)}/scr-checks`, { method: 'POST', body: JSON.stringify(input) });
}

/** The pharmacy's SCR access or contact log as a CSV file, saved by the browser. Admin sends it on request. */
export async function downloadPharmacyLog(organisationId: string, kind: 'scr-access' | 'patient-contacts', filename: string) {
  const blob = await fetchFileBlob(`/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/${kind}.csv`, 'The log could not be downloaded.');
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const DECLINE_REASONS = [
  { value: 'ELIGIBILITY_NOT_MET', label: 'Eligibility not met' },
  { value: 'PSYCHIATRIC_EXCLUSION', label: 'Psychosis or schizophrenia exclusion' },
  { value: 'CLINICAL_UNSUITABILITY', label: 'Clinically unsuitable on records review' },
  { value: 'INCOMPLETE_INFORMATION', label: 'Incomplete information' },
  { value: 'NO_RESPONSE', label: 'No response from the patient' },
  { value: 'OTHER', label: 'Other' },
] as const;

export type DeclineReason = (typeof DECLINE_REASONS)[number]['value'];

export function decideV2ProgrammeOnboarding(caseId: string, input: { expectedVersion: number; decision: 'approved' | 'declined'; notes: string | null; reason?: DeclineReason; existingClinicAccount?: boolean }) {
  return apiRequest<Record<string, unknown>>(`/v2/portal/admin/intake/${encodeURIComponent(caseId)}/programme-onboarding`, { method: 'POST', body: JSON.stringify(input) });
}

export function withdrawV2Intake(caseId: string, input: { expectedVersion: number; notes: string | null }) {
  return apiRequest<Record<string, unknown>>(`/v2/portal/admin/intake/${encodeURIComponent(caseId)}/withdraw`, { method: 'POST', body: JSON.stringify(input) });
}

export function getDirectoryProfilesV2() {
  return apiRequest<{ records: Array<Record<string, unknown>> }>('/v2/portal/admin/directory-profiles');
}

export function saveDirectoryProfileV2(organisationId: string, input: Record<string, unknown>) {
  return apiRequest<Record<string, unknown>>(`/v2/portal/admin/directory-profiles/${encodeURIComponent(organisationId)}`, { method: 'PUT', body: JSON.stringify(input) });
}

export function changeDirectoryLifecycleV2(organisationId: string, action: 'submit-review' | 'publish' | 'pause' | 'unpublish') {
  return apiRequest<Record<string, unknown>>(`/v2/portal/admin/directory-profiles/${encodeURIComponent(organisationId)}/${action}`, { method: 'POST', body: JSON.stringify({}) });
}

export function changeDirectoryQrV2(organisationId: string, action: 'activate' | 'pause') {
  return apiRequest<Record<string, unknown>>(`/v2/portal/admin/directory-profiles/${encodeURIComponent(organisationId)}/qr/${action}`, { method: 'POST', body: JSON.stringify({}) });
}

export async function downloadDirectoryQrPackV2(organisationId: string) {
  const securityHeaders = securityTokenProvider ? await securityTokenProvider() : {};
  const response = await fetch(`${apiBaseUrl()}/v2/portal/admin/directory-profiles/${encodeURIComponent(organisationId)}/qr-pack`, {
    credentials: 'include', headers: { ...securityHeaders, ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}) },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { code?: string; message?: string } | null;
    throw new ApiRequestError(response.status, body?.code ?? 'REQUEST_FAILED', body?.message ?? 'The content pack could not be downloaded.');
  }
  return response.blob();
}

export async function getAuthCsrf() {
  const result = await performApiRequest<{ csrfToken: string }>('/v1/auth/csrf');
  setApiCsrfToken(result.csrfToken);
  return result.csrfToken;
}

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
    missing: Array<'email' | 'name'>;
    /** The branch the new account will belong to. */
    pharmacyName: string | null;
  }
  | {
    status: 'welcome';
    gphcNumber?: string | null;
    /** NHS ODS code PharmSmart holds for the premises. */
    odsCode?: string | null;
    prefill?: PharmsmartPrefill;
    /** The GPhC's onboarding request still waiting or on hold: show that instead of the forms. */
    onboardingRequest?: PharmsmartOnboardingRequestState;
    /** Set when on hold (a request, or an activated branch): the hold message, merged for the branch. */
    hold?: OnboardingHoldMessage | null;
    /** Set when the request is waiting for activation: the admin-edited Awaiting activation wording. */
    awaiting?: OnboardingAwaitingMessage | null;
    /** Whether a new sign-up must accept the Partner Terms. */
    termsRequired?: boolean;
    termsRequest?: PharmsmartTermsRequest | null;
  };

export async function redeemPharmsmartLogin(token: string) {
  if (!csrfToken) await getAuthCsrf();
  return performApiRequest<PharmsmartLoginResult>('/v1/auth/pharmsmart', {
    method: 'POST',
    body: JSON.stringify({ token }),
  });
}

export async function completePharmsmartSetup(input: { ticket: string; email: string; firstName: string; lastName: string; jobRole?: string } | { codeTicket: string; code: string }) {
  if (!csrfToken) await getAuthCsrf();
  return performApiRequest<PharmsmartLoginResult>('/v1/auth/pharmsmart/setup', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function createAuthenticatedSession(idToken: string) {
  if (!csrfToken) await getAuthCsrf();
  const session = await performApiRequest<AuthenticatedSession>('/v1/auth/session', { method: 'POST', body: JSON.stringify({ idToken }) });
  setApiCsrfToken(session.csrfToken);
  return session;
}

export async function getAuthenticatedSession() {
  const session = await performApiRequest<AuthenticatedSession>('/v1/auth/session');
  setApiCsrfToken(session.csrfToken);
  return session;
}

export async function continueAuthenticatedSession() {
  const session = await performApiRequest<AuthenticatedSession>('/v1/auth/activity', { method: 'POST', body: JSON.stringify({}) });
  setApiCsrfToken(session.csrfToken);
  return session;
}

export async function deleteAuthenticatedSession() {
  await performApiRequest<void>('/v1/auth/session', { method: 'DELETE' });
  setApiCsrfToken(null);
}

/**
 * Rewrite a patient's recorded conditions.
 *
 * Any pharmacy staff member may do this: it is transcription from the clinic
 * letter, not a clinical decision reserved to a role. The server rewrites both
 * the eligibility submission and the patient's own rows so the Portal and the
 * Admin register show the same list.
 */
export function updatePatientConditions(patientId: string, input: { conditionCodes: string[]; primaryConditionCode: string }) {
  return apiRequest<{
    patientId: string;
    conditions: Array<{ conditionCode: string; primary: boolean }>;
    primaryConditionCode: string;
    changed: boolean;
  }>(`/v1/portal/patients/${encodeURIComponent(patientId)}/conditions`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

/** The admin twin of {@link updatePatientConditions}; the register is cross-tenant. */
export type AdminPatientDetails = { firstName: string; surname: string; dob: string; email: string; mobile: string; postcode: string };

/** HHH correcting a patient's own details. Returns the saved, normalised values and which fields changed. */
export function updateAdminPatientDetails(patientId: string, input: AdminPatientDetails & { organisationId: string }) {
  return apiRequest<AdminPatientDetails & { patientId: string; changed: string[] }>(`/v1/portal/admin/patients/${encodeURIComponent(patientId)}/details`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

/** HHH correcting the details a patient typed on an enquiry still in the queue. */
export function updateAdminIntakeDetails(caseId: string, input: AdminPatientDetails) {
  return apiRequest<AdminPatientDetails & { id: string; changed: string[] }>(`/v2/portal/admin/intake/${encodeURIComponent(caseId)}/details`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

/** HHH correcting the conditions on an enquiry still in the queue. */
export function updateAdminIntakeConditions(caseId: string, input: { conditionCodes: string[]; primaryConditionCode: string }) {
  return apiRequest<{ id: string; conditionCodes: string[]; primaryConditionCode: string }>(`/v2/portal/admin/intake/${encodeURIComponent(caseId)}/conditions`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

/** Someone at the pharmacy opened a new enquiry, so it stops showing as new for the team. */
export function markEnquiryOpened(enquiryId: string) {
  return apiRequest<void>(`/v1/portal/enquiries/${encodeURIComponent(enquiryId)}/opened`, { method: 'POST' });
}

/** An HHH admin opened an enquiry, so it stops showing as new for every admin. */
export function markAdminIntakeOpened(caseId: string) {
  return apiRequest<void>(`/v2/portal/admin/intake/${encodeURIComponent(caseId)}/opened`, { method: 'POST' });
}

export function updateAdminPatientConditions(patientId: string, input: { organisationId: string; conditionCodes: string[]; primaryConditionCode: string }) {
  return apiRequest<{
    patientId: string;
    conditions: Array<{ conditionCode: string; primary: boolean }>;
    primaryConditionCode: string;
    changed: boolean;
  }>(`/v1/portal/admin/patients/${encodeURIComponent(patientId)}/conditions`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function getPharmacyOverview() {
  return apiRequest<PharmacyOverview>('/v1/portal/overview');
}

/**
 * The v1 read model calls the referral source `source`, but the API records it as
 * `heardAbout` — sending only `source` silently dropped the answer. Callers pass both
 * that and the consent version so a legacy submission is stamped with the wording the
 * patient actually saw.
 */
export function createEligibilitySubmission(input: EligibilitySubmissionInput & { heardAbout: string; consentVersion: string }) {
  return apiRequest<EligibilitySubmissionReceipt>('/v1/public/eligibility-submissions', {
    method: 'POST', body: JSON.stringify(input),
  });
}

export type PharmacyOnboardingRequestView = {
  id: string;
  status: 'pending' | 'on_hold' | 'activated';
  pharmacistName: string;
  pharmacyName: string;
  registeredCompanyName: string;
  invoiceAddress: string;
  deliveryAddress: string;
  gphcNumber: string;
  pharmacyEmail: string;
  accountsEmail: string;
  pharmacyPhone: string;
  accountsPhone: string;
  faxNumber: string | null;
  signatureName: string;
  signedOn: string;
  licenceFilename: string;
  /** The CBPM declaration (Curaleaf ROK0337), made with the form. Null on requests from before December 2026. */
  signerPosition?: string | null;
  cbpmDeclaredAt?: string | null;
  cbpmDeclarationRevision?: string | null;
  organisationId: string | null;
  /** Why it is (or last was) on hold. The pharmacy sees that reason's wording. Kept after the hold is lifted. */
  holdReason: OnboardingHoldReason | null;
  /** When the current (or last) hold was set or its reason changed. */
  heldAt: string | null;
  decidedAt: string | null;
  createdAt: string | null;
  /** When the Worldpay form was sent. The form itself is never stored. */
  worldpaySubmittedAt?: string | null;
  /** Partner Terms acceptances against this request, newest first. */
  termsAcceptances?: PartnerTermsAcceptanceView[];
};

export type PartnerTermsAcceptanceView = {
  termsVersion: string;
  /** The Privacy Notice version confirmed with it; null for signatures from before it was asked for. */
  privacyVersion?: string | null;
  signerName: string;
  signerRole: string;
  signerEmail: string;
  signerGphcNumber: string | null;
  registeredCompanyName: string;
  acceptedAt: string;
  source: 'signup' | 'reacceptance';
  /** Soft check against PharmSmart's superintendent and manager; null when not checked. */
  nameMatchesPharmsmart: boolean | null;
};

export type ActivatedPharmacyOnboarding = {
  id: string;
  referralToken: string;
  name: string;
  tradingName: string;
  logoText: string;
  gphcNumber: string;
  superintendent: string;
  mainContactName: string;
  mainContactPhone: string;
  mainContactEmail: string;
  pharmacyPhone: string;
  pharmacyEmail: string;
  address: string;
  primaryColour: string;
};

/** The Curaleaf account form as sent: its answers, the signer's position and the CBPM declaration, ticked. */
export type CuraleafAccountSubmission = {
  [field: string]: string | boolean;
  signerPosition: string;
  cbpmDeclaration: true;
};

export function submitCuraleafAccountForm(input: CuraleafAccountSubmission) {
  return apiRequest<{ id: string; status: PharmacyOnboardingRequestView['status'] }>('/v1/public/pharmacy-onboarding-requests', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** Curaleaf's Customer CBPM Order Declaration, word for word, as the server holds it. */
export type CbpmDeclarationText = {
  revision: string;
  title: string;
  intro: string;
  principles: string[];
  declarationsHeading: string;
  /** The opening line around the signer's name and the registered company name. */
  opening: { beforeName: string; beforeCompany: string; afterCompany: string };
  declarations: string[];
  acknowledgmentHeading: string;
  acknowledgment: string;
};

export function getCbpmDeclaration() {
  return apiRequest<CbpmDeclarationText>('/v1/public/pharmacy-onboarding/cbpm-declaration', { skipGetCache: true });
}

/** Accepting the Partner Terms is what sends the Curaleaf application. A retry sends nothing twice. */
export function acceptPartnerTerms(input: {
  onboardingRequestId: string;
  signerName: string;
  signerRole: string;
  signerRoleOther?: string;
  signerEmail: string;
  signerGphcNumber: string;
  termsAccepted: true;
  privacyRead: true;
}) {
  return apiRequest<{ acceptedAt: string; termsVersion: string }>('/v1/public/pharmacy-onboarding-terms', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** A company's public Companies House record, shaped for the onboarding forms. */
export interface CompanyLookup {
  companyNumber: string;
  companyName: string;
  status: string;
  active: boolean;
  /** Companies House's own type, e.g. `ltd`, `plc`, `llp`, `private-unlimited`. */
  companyType: string;
  businessType: 'Ltd Co' | 'LLP' | 'PLC' | null;
  incorporatedOn: string | null;
  registeredAddress: string;
  /** Current directors and owners, each once. */
  people: CompanyPerson[];
  directors: Array<{ firstNames: string; surname: string; nationality: string; countryOfResidence: string }>;
  /** Companies, legal bodies and protected persons that cannot be listed as people. */
  notListed: string[];
  /** The owners list was read and has no one with 25% or more. */
  noSignificantOwners: boolean;
}

export interface CompanyPerson {
  roles: Array<'director' | 'shareholder'>;
  title: 'Mr' | 'Mrs' | 'Miss' | 'Ms' | 'Dr' | 'Other' | null;
  titleOther: string;
  firstNames: string;
  surname: string;
  birthMonth: number | null;
  birthYear: number | null;
  nationality: string;
  countryOfResidence: string;
  ownershipBand: '25-50' | '50-75' | '75-100' | null;
}

/** Looked up on the server, which holds the Companies House key. Nothing is stored. */
export function lookUpCompany(companyNumber: string) {
  return apiRequest<CompanyLookup>(`/v1/public/pharmacy-onboarding-company/${encodeURIComponent(companyNumber.trim())}`, { skipGetCache: true });
}

// --- Worldpay merchant application (spec 01) ---------------------------------------

export type WorldpayApplicationStatus = 'DRAFT' | 'SUBMITTED' | 'WITH_WORLDPAY' | 'QUERY' | 'ACCOUNT_OPEN' | 'CONNECTED' | 'WITHDRAWN' | 'DECLINED';

export interface WorldpayPricingPanel {
  label: string;
  price: string;
  priceNote: string;
  ticks: string[];
  pciLine: string;
  pciNote: string;
  footnote: string;
}

export interface WorldpayApplicationView<Answers = unknown> {
  id: string | null;
  status: WorldpayApplicationStatus | null;
  version: number;
  reference: string | null;
  /** Null on the public route once the application has been sent. */
  answers: Answers | null;
  submittedAt: string | null;
  statusNote: string | null;
  statusChangedAt: string | null;
  contactName: string;
  contactEmail: string;
  /** The pharmacy sent its form by email and HHH admin recorded it. */
  receivedByEmail?: boolean;
  content: { pricingPanel: WorldpayPricingPanel; s04Note: string };
}

/** Where the application belongs: the signed-in branch, or the onboarding request before the branch exists. */
export type WorldpayApplicationOwner = { kind: 'branch' } | { kind: 'request'; onboardingRequestId: string };

export function loadWorldpayApplication<Answers>(owner: WorldpayApplicationOwner, options: { fresh?: boolean } = {}) {
  return owner.kind === 'branch'
    ? apiRequest<WorldpayApplicationView<Answers>>(`/v1/portal/pharmacy/worldpay-application${options.fresh ? '?fresh=1' : ''}`, { skipGetCache: true })
    : apiRequest<WorldpayApplicationView<Answers>>('/v1/public/worldpay-application/load', { method: 'POST', body: JSON.stringify({ onboardingRequestId: owner.onboardingRequestId, fresh: Boolean(options.fresh) }) });
}

/** Admin: one branch's Worldpay application status, for its pharmacy page. */
export interface AdminBranchWorldpayStatus {
  status: WorldpayApplicationStatus | null;
  submittedAt: string | null;
  reference: string | null;
  receivedByEmail: boolean;
}

export function getBranchWorldpayStatus(organisationId: string) {
  return apiRequest<AdminBranchWorldpayStatus>(`/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/worldpay-application`, { skipGetCache: true });
}

/** Admin: the pharmacy sent its Worldpay form by email; the platform stops offering the form. */
export function markWorldpayFormReceivedByEmail(organisationId: string, receivedOn: string | null) {
  return apiRequest<AdminBranchWorldpayStatus>(`/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/worldpay-application/received-by-email`, {
    method: 'POST',
    body: JSON.stringify({ receivedOn }),
  });
}

export function undoWorldpayFormReceivedByEmail(organisationId: string) {
  return apiRequest<AdminBranchWorldpayStatus>(`/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/worldpay-application/received-by-email`, { method: 'DELETE' });
}

/** FB-19: "Discard and start again" deletes the draft; a sent application is refused. */
export function discardWorldpayApplication(owner: WorldpayApplicationOwner, id: string) {
  return owner.kind === 'branch'
    ? apiRequest<void>('/v1/portal/pharmacy/worldpay-application/discard', { method: 'POST', body: JSON.stringify({ id }) })
    : apiRequest<void>('/v1/public/worldpay-application/discard', { method: 'POST', body: JSON.stringify({ onboardingRequestId: owner.onboardingRequestId, id }) });
}

export function saveWorldpayApplication(owner: WorldpayApplicationOwner, input: { id: string | null; version: number; answers: unknown }) {
  return owner.kind === 'branch'
    ? apiRequest<{ id: string; version: number }>('/v1/portal/pharmacy/worldpay-application', { method: 'PUT', body: JSON.stringify(input) })
    : apiRequest<{ id: string; version: number }>('/v1/public/worldpay-application', { method: 'PUT', body: JSON.stringify({ ...input, onboardingRequestId: owner.onboardingRequestId }) });
}

export function submitWorldpayApplication(owner: WorldpayApplicationOwner, input: { id: string; version: number; answers: unknown; declaration: unknown }) {
  const body = owner.kind === 'branch' ? input : { ...input, onboardingRequestId: owner.onboardingRequestId };
  return apiRequest<{ id: string; status: WorldpayApplicationStatus; reference: string | null; submittedAt: string | null }>(
    owner.kind === 'branch' ? '/v1/portal/pharmacy/worldpay-application/submit' : '/v1/public/worldpay-application/submit',
    { method: 'POST', body: JSON.stringify(body) },
  );
}

export interface AdminWorldpayApplicationRow {
  id: string;
  reference: string | null;
  legalName: string | null;
  tradingName: string | null;
  gphcNumber: string;
  organisationId: string | null;
  websiteRoute: string;
  usesHhhWebsite: boolean;
  status: WorldpayApplicationStatus;
  statusNote: string | null;
  submittedAt: string | null;
  sentAt: string | null;
  deliveryError: string | null;
  companyNumber: string | null;
  companyStatus: string | null;
  companyNameDiffers: boolean;
  cleared: boolean;
  /** Recorded by admin from a form the pharmacy emailed: no reference, files or WP-01. */
  receivedByEmail?: boolean;
}

export interface WorldpayContentSettings {
  recipients: { to: string[]; cc: string[] };
  wp01: { subject: string; body: string };
  pricingPanel: WorldpayPricingPanel;
  schemeAnswers: { s01: string; s02: string; s03: string; s04: string; s05: string };
  s04Note: string;
  servicePdf: { storagePath: string; filename: string; uploadedAt: string } | null;
}

export function listWorldpayApplications() {
  return apiRequest<{ records: AdminWorldpayApplicationRow[] }>('/v1/portal/admin/worldpay-applications', { skipGetCache: true });
}

export function getAdminWorldpayApplication<Answers>(id: string) {
  return apiRequest<AdminWorldpayApplicationRow & { answers: Answers; signerName: string | null; signerPosition: string | null; submitterName: string | null; submitterEmail: string | null }>(
    `/v1/portal/admin/worldpay-applications/${encodeURIComponent(id)}`,
    { skipGetCache: true },
  );
}

export function setWorldpayApplicationStatus(id: string, status: Exclude<WorldpayApplicationStatus, 'DRAFT' | 'CONNECTED'>, note: string | null) {
  return apiRequest<{ record: AdminWorldpayApplicationRow }>(`/v1/portal/admin/worldpay-applications/${encodeURIComponent(id)}/status`, {
    method: 'POST',
    body: JSON.stringify({ status, note }),
  });
}

export function resendWorldpayApplication(id: string) {
  return apiRequest<{ record: AdminWorldpayApplicationRow }>(`/v1/portal/admin/worldpay-applications/${encodeURIComponent(id)}/resend`, { method: 'POST', body: '{}' });
}

/** A signed-in file download, as a Blob. */
async function fetchFileBlob(path: string, fallback: string): Promise<Blob> {
  const securityHeaders = securityTokenProvider ? await securityTokenProvider() : {};
  const response = await fetch(`${apiBaseUrl()}${path}`, {
    credentials: 'include',
    headers: { ...securityHeaders, ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}) },
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { code?: string; message?: string } | null;
    throw new ApiRequestError(response.status, payload?.code ?? 'REQUEST_FAILED', payload?.message ?? fallback);
  }
  return response.blob();
}

async function fetchAdminFile(path: string, fallback: string) {
  return URL.createObjectURL(await fetchFileBlob(path, fallback));
}

// ---- Content packs (FB-20): Settings → Assets → Content packs -------------------------

export type ContentPackGroupId = '0.1' | '0.2' | 'A.1' | 'A.2' | 'B.1' | 'B.2' | 'C.1' | 'C.2';
export interface PharmacyContentPackGroup {
  id: ContentPackGroupId;
  pack: '0' | 'A' | 'B' | 'C';
  label: string;
  source: 'upload' | 'website_kit' | 'counter_print';
  version: string | null;
  issuedAt: string | null;
  hasFile: boolean;
  filename: string | null;
  sizeBytes: number | null;
  libraryUrl: string | null;
}
export interface PharmacyContentPackCard {
  id: '0' | 'A' | 'B' | 'C';
  title: string;
  audience: string;
  description: string;
  groups: PharmacyContentPackGroup[];
}
export interface AdminContentPacksView {
  cards: Array<Omit<PharmacyContentPackCard, 'groups'>>;
  groups: Array<Omit<PharmacyContentPackGroup, 'hasFile' | 'filename' | 'sizeBytes'> & {
    file: { filename: string; contentType: string; sizeBytes: number } | null;
    visible: boolean;
  }>;
}

export function getContentPacks() {
  return apiRequest<{ cards: PharmacyContentPackCard[] }>('/v1/portal/content-packs', { skipGetCache: true });
}

/** A five-minute signed link to the group's file in Storage; files never pass through the API. */
export function getContentPackDownloadLink(groupId: ContentPackGroupId, admin = false) {
  return apiRequest<{ url: string; filename: string; sizeBytes: number }>(
    `/v1/portal/${admin ? 'admin/' : ''}content-packs/groups/${encodeURIComponent(groupId)}/download`,
    { skipGetCache: true },
  );
}

/** The group's issued file as a Blob, for merging into C.1 (fetched from Storage, not the API). */
export async function fetchContentPackFile(groupId: ContentPackGroupId, admin = false): Promise<Blob> {
  const link = await getContentPackDownloadLink(groupId, admin);
  const response = await fetch(link.url);
  if (!response.ok) throw new ApiRequestError(response.status, 'DOWNLOAD_FAILED', 'This download could not be fetched. Try again.');
  return response.blob();
}

export function getAdminContentPacks() {
  return apiRequest<AdminContentPacksView>('/v1/portal/admin/content-packs', { skipGetCache: true });
}

export function saveContentPacksText(input: {
  cards: Array<{ id: string; title: string; audience: string; description: string }>;
  groups: Array<{ id: string; label: string; libraryUrl?: string }>;
}) {
  return apiRequest<AdminContentPacksView>('/v1/portal/admin/content-packs', { method: 'PUT', body: JSON.stringify(input) });
}

/**
 * Issue or re-issue a group: get a signed upload link, put the file straight into Storage,
 * then ask the API to check it and make it the group's download. Any size up to 250 MB.
 */
export async function issueContentPackFile(groupId: ContentPackGroupId, file: File, input: { version: string | null; issuedOn: string | null }) {
  const target = await apiRequest<{ uploadUrl: string; storagePath: string; contentType: string; filename: string }>(
    `/v1/portal/admin/content-packs/groups/${encodeURIComponent(groupId)}/upload-url`,
    { method: 'POST', body: JSON.stringify({ filename: file.name, sizeBytes: file.size }) },
  );
  const put = await fetch(target.uploadUrl, { method: 'PUT', body: file, headers: { 'Content-Type': target.contentType } });
  if (!put.ok) throw new ApiRequestError(put.status, 'UPLOAD_FAILED', 'The file could not be uploaded. Check your connection and try again.');
  return apiRequest<AdminContentPacksView>(`/v1/portal/admin/content-packs/groups/${encodeURIComponent(groupId)}/issue`, {
    method: 'POST',
    body: JSON.stringify({ storagePath: target.storagePath, filename: target.filename, version: input.version, issuedOn: input.issuedOn }),
  });
}

export function withdrawContentPackFile(groupId: ContentPackGroupId) {
  return apiRequest<AdminContentPacksView>(`/v1/portal/admin/content-packs/groups/${encodeURIComponent(groupId)}/file`, { method: 'DELETE' });
}

/** A blob URL for the application PDF or spreadsheet, while it is retained. */
export function openWorldpayApplicationFile(id: string, kind: 'pdf' | 'xlsx' | 'service') {
  return fetchAdminFile(`/v1/portal/admin/worldpay-applications/${encodeURIComponent(id)}/files/${kind}`, 'The file could not be opened.');
}

export function openWorldpayServicePdf() {
  return fetchAdminFile('/v1/portal/admin/worldpay-service-pdf', 'The service information PDF could not be opened.');
}

export function getWorldpayContent() {
  return apiRequest<WorldpayContentSettings>('/v1/portal/admin/worldpay-content', { skipGetCache: true });
}

export function saveWorldpayContent<K extends Exclude<keyof WorldpayContentSettings, 'servicePdf'>>(key: K, value: WorldpayContentSettings[K]) {
  return apiRequest<WorldpayContentSettings>(`/v1/portal/admin/worldpay-content/${encodeURIComponent(key)}`, {
    method: 'PUT',
    body: JSON.stringify({ value }),
  });
}

export async function uploadWorldpayServicePdf(file: File) {
  return apiRequest<WorldpayContentSettings>('/v1/portal/admin/worldpay-service-pdf', {
    method: 'PUT',
    body: file,
    headers: { 'Content-Type': 'application/pdf', 'X-Filename': encodeURIComponent(file.name) },
  });
}

// --- Demo pharmacies: GPhC numbers HHH walks through onboarding with, on production ---

export interface DemoPharmaciesView {
  gphcNumbers: string[];
  pharmacies: Array<{
    gphcNumber: string;
    branch: { name: string; status: string; createdAt: string } | null;
    request: { pharmacyName: string; status: string; createdAt: string } | null;
    hasPatientsOrOrders: boolean;
  }>;
}

export function getDemoPharmacies() {
  return apiRequest<DemoPharmaciesView>('/v1/portal/admin/demo-pharmacies', { skipGetCache: true });
}

export function saveDemoPharmacies(gphcNumbers: string[]) {
  return apiRequest<DemoPharmaciesView>('/v1/portal/admin/demo-pharmacies', { method: 'PUT', body: JSON.stringify({ gphcNumbers }) });
}

export function deleteDemoPharmacy(gphcNumber: string) {
  return apiRequest<DemoPharmaciesView & { result: { deleted: Record<string, number>; files: number } }>(
    `/v1/portal/admin/demo-pharmacies/${encodeURIComponent(gphcNumber)}/delete`,
    { method: 'POST', body: '{}' },
  );
}

/** Where an activated branch is in onboarding, for its portal Onboarding page and banner. */
export interface BranchOnboardingView {
  live: boolean;
  submittedAt: string | null;
  /** Whether HHH has the Partner Terms switched on. Off: nothing waits on them. */
  termsRequired?: boolean;
  /** The version to sign while on. */
  currentTerms?: { documentId: string; version: string } | null;
  /** The Privacy Notice version confirmed with it. */
  currentPrivacy?: { documentId: string; version: string } | null;
  /** Signed the current version (always true while the Terms are off). */
  termsAccepted: boolean;
  termsAcceptedAt: string | null;
  worldpaySubmittedAt: string | null;
  registeredCompanyName: string;
}

export function getBranchOnboarding() {
  return apiRequest<BranchOnboardingView>('/v1/portal/pharmacy/onboarding');
}

export type BranchOnboardingDocumentKind = 'curaleaf-account' | 'cbpm-declaration';
/** What the branch signed with its Curaleaf form. `available` is false when there is no copy (a declaration from before December 2026). */
export interface BranchOnboardingDocument {
  kind: BranchOnboardingDocumentKind;
  title: string;
  available: boolean;
  signedOn?: string | null;
  declaredAt?: string | null;
  revision?: string | null;
}

export function getBranchOnboardingDocuments() {
  return apiRequest<{ documents: BranchOnboardingDocument[] }>('/v1/portal/pharmacy/onboarding/documents', { skipGetCache: true });
}

/** One of the branch's own onboarding documents, as a blob URL. */
export function openBranchOnboardingDocument(kind: BranchOnboardingDocumentKind) {
  return fetchAdminFile(`/v1/portal/pharmacy/onboarding/documents/${encodeURIComponent(kind)}/file`, 'The document could not be opened.');
}

/** Portal: a branch with no accepted Terms accepts them before Worldpay. The branch comes from the session. */
export function acceptBranchPartnerTerms(input: {
  signerName: string;
  signerRole: string;
  signerRoleOther?: string;
  signerEmail: string;
  signerGphcNumber: string;
  termsAccepted: true;
  privacyRead: true;
}) {
  return apiRequest<{ acceptedAt: string; termsVersion: string }>('/v1/portal/pharmacy/onboarding/terms', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function recordPharmacyOnboardingDeferral(input: {
  gphcNumber: string;
  personName?: string;
  personEmail?: string;
  idempotencyKey: string;
}) {
  return apiRequest<{ id: string }>('/v1/public/pharmacy-onboarding-deferrals', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** A PharmSmart pharmacy HHH couldn't match to a branch (its GPhC on PharmSmart differs). Admin only. */
export interface PharmsmartUnmatchedEntry {
  pharmacyKey: string;
  firstSeenAt: string;
  lastSeenAt: string;
  attempts: number;
  people: number;
  gphcNumber: string | null;
  odsCode: string | null;
  pharmacyName: string | null;
  postcode: string | null;
  suggestion: { organisationId: string; name: string; why: 'ods' | 'name_and_postcode' | 'name' } | null;
}

export function listPharmsmartUnmatched() {
  return apiRequest<{ entries: PharmsmartUnmatchedEntry[] }>('/v1/portal/admin/pharmsmart/unmatched');
}

export function linkPharmsmartEntry(input: { pharmacyKey: string; organisationId: string }) {
  return apiRequest<{ organisationId: string; name: string }>('/v1/portal/admin/pharmsmart/link', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function listPharmacyOnboardingRequests() {
  return apiRequest<{ records: PharmacyOnboardingRequestView[]; worldpaySubmissions?: Array<{ gphcNumber: string; submittedAt: string }> }>('/v1/portal/admin/pharmacy-onboarding-requests');
}

export async function openPharmacyOnboardingFile(id: string, kind: 'filled-form' | 'licence' | 'cbpm-declaration') {
  const securityHeaders = securityTokenProvider ? await securityTokenProvider() : {};
  const response = await fetch(`${apiBaseUrl()}/v1/portal/admin/pharmacy-onboarding-requests/${encodeURIComponent(id)}/${kind}`, {
    credentials: 'include',
    headers: { ...securityHeaders, ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}) },
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { code?: string; message?: string } | null;
    throw new ApiRequestError(response.status, payload?.code ?? 'REQUEST_FAILED', payload?.message ?? 'The file could not be opened.');
  }
  const blob = await response.blob();
  return URL.createObjectURL(blob);
}

export function activatePharmacyOnboardingRequest(id: string) {
  return apiRequest<{ request: PharmacyOnboardingRequestView; organisation: ActivatedPharmacyOnboarding }>(
    `/v1/portal/admin/pharmacy-onboarding-requests/${encodeURIComponent(id)}/activate`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}

/** Stops a live pharmacy's use of the platform: staff locked out, eligibility link off. */
export function suspendPharmacy(organisationId: string, reason?: string) {
  return apiRequest<{ status: 'paused' }>(
    `/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/suspend`,
    { method: 'POST', body: JSON.stringify(reason ? { reason } : {}) },
  );
}

// ---- Release C: exit (Partner Terms 6.3) --------------------------------------------

export type PharmacyExitStage = 'active' | 'awaiting_export' | 'awaiting_deletion' | 'deletion_blocked' | 'records_deleted' | 'branch_purged';

export type PharmacyExitView = {
  status: string;
  stage: PharmacyExitStage;
  offboardedAt: string | null;
  offboardReason: string | null;
  /** When the 60-day scrub of the patient records is due. */
  recordsDueAt?: string;
  recordsDeletedAt?: string;
  /** Six years after offboarding: its audit trail and papers go; finance records stay. */
  purgeDueAt?: string;
  purgedAt?: string;
  exitExport: { createdAt: string | null } | null;
  made?: { counts: Record<string, number>; copies: number; missingCopies: number };
};

const exitPath = (organisationId: string, action: string) => `/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/${action}`;

export function getPharmacyExit(organisationId: string) {
  return apiRequest<PharmacyExitView>(exitPath(organisationId, 'exit'), { skipGetCache: true });
}

/** Closes the branch for good: no sign-in, intake off, records scrubbed 60 days on. */
export function offboardPharmacy(organisationId: string, input: { confirmName: string; reason?: string }) {
  return apiRequest<PharmacyExitView>(exitPath(organisationId, 'offboard'), { method: 'POST', body: JSON.stringify(input) });
}

/** Undoes an offboarding before the records are scrubbed. The branch comes back suspended. */
export function reinstatePharmacy(organisationId: string) {
  return apiRequest<PharmacyExitView>(exitPath(organisationId, 'reinstate'), { method: 'POST', body: '{}' });
}

export function makeExitExport(organisationId: string) {
  return apiRequest<PharmacyExitView>(exitPath(organisationId, 'exit-export'), { method: 'POST', body: '{}' });
}

/** A five-minute link to the exit ZIP. */
export function getExitExportLink(organisationId: string) {
  return apiRequest<{ url: string }>(exitPath(organisationId, 'exit-export'), { skipGetCache: true });
}

/** Lifts a suspension: back to live on live Curaleaf credentials, otherwise awaiting Curaleaf. */
export function liftPharmacySuspension(organisationId: string) {
  return apiRequest<{ status: 'live' | 'onboarding' | 'paused' }>(
    `/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/lift-suspension`,
    { method: 'POST', body: '{}' },
  );
}

/**
 * Puts a request on hold with a reason, or changes the reason of one already on hold.
 * Works on a pending request, or an activated branch that is not live yet (its staff
 * lose access and see the hold message). Sends the Hold email each time.
 */
export function holdPharmacyOnboardingRequest(id: string, reason: OnboardingHoldReason) {
  return apiRequest<{ request: PharmacyOnboardingRequestView }>(
    `/v1/portal/admin/pharmacy-onboarding-requests/${encodeURIComponent(id)}/hold`,
    { method: 'POST', body: JSON.stringify({ reason }) },
  );
}

/** Lifts a hold: back to pending, or to awaiting Curaleaf (demo) if it was activated. No email. */
export function unholdPharmacyOnboardingRequest(id: string) {
  return apiRequest<{ request: PharmacyOnboardingRequestView }>(
    `/v1/portal/admin/pharmacy-onboarding-requests/${encodeURIComponent(id)}/unhold`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}

// --- Partner onboarding emails and content (Shay's build pack, 19 Nov 2026) ---

export type { OnboardingContent, OnboardingContentKey, OnboardingEmailKind, OnboardingHoldReason } from '../../services/api-sql/src/domain/pharmacy-onboarding/content.ts';
export type { OnboardingEmailLogEntry } from '../../services/api-sql/src/application/pharmacy-onboarding/onboarding-emails.ts';

/** A request's send log: every onboarding email, newest first. */
export function listOnboardingEmails(requestId: string) {
  return apiRequest<{ entries: OnboardingEmailLogEntry[] }>(
    `/v1/portal/admin/pharmacy-onboarding-requests/${encodeURIComponent(requestId)}/emails`,
    { skipGetCache: true },
  );
}

/** Sends one of the request's onboarding emails again, as it would be sent now. */
export function resendOnboardingEmail(requestId: string, kind: OnboardingEmailKind) {
  return apiRequest<{ entries: OnboardingEmailLogEntry[] }>(
    `/v1/portal/admin/pharmacy-onboarding-requests/${encodeURIComponent(requestId)}/emails/${encodeURIComponent(kind)}/resend`,
    { method: 'POST', body: '{}' },
  );
}

export interface OnboardingContentView {
  content: OnboardingContent;
  /** The merge fields and [If] flags each email is given. */
  mergeHelp: Record<OnboardingEmailKind, { fields: string[]; flags: string[] }>;
}

export function getOnboardingContent() {
  return apiRequest<OnboardingContentView>('/v1/portal/admin/onboarding-content', { skipGetCache: true });
}

export function saveOnboardingContent<K extends OnboardingContentKey>(key: K, value: OnboardingContent[K]) {
  return apiRequest<OnboardingContentView>(`/v1/portal/admin/onboarding-content/${encodeURIComponent(key)}`, {
    method: 'PUT',
    body: JSON.stringify({ value }),
  });
}

/** An email drawn by the server's own renderer, for the admin preview. */
export type EmailPreviewView = { subject: string; html: string };

/** An onboarding email as it would be sent, from its merged subject and paragraphs. */
export function previewOnboardingEmail(kind: OnboardingEmailKind, email: { subject: string; paragraphs: string[]; fromName?: string }) {
  return apiRequest<EmailPreviewView>(`/v1/portal/admin/onboarding-content/preview/${encodeURIComponent(kind)}`, {
    method: 'POST',
    body: JSON.stringify(email),
  });
}

export type { EditableEmailCode, EmailCopyOverrides, EmailCopySlot } from '../../services/api-sql/src/domain/notifications/email-copy.ts';
import type { EditableEmailCode, EmailCopyOverrides, EmailCopySlot } from '../../services/api-sql/src/domain/notifications/email-copy.ts';

/** The wording admins have saved for the platform's other emails (only edited pieces). */
export function getEmailCopy() {
  return apiRequest<{ copy: EmailCopyOverrides }>('/v1/portal/admin/email-copy', { skipGetCache: true });
}

/** Saves one email's edited pieces; pieces left out go back to the code's wording. */
export function saveEmailCopy(code: EditableEmailCode, slots: Partial<Record<EmailCopySlot, string>>) {
  return apiRequest<{ copy: EmailCopyOverrides }>(`/v1/portal/admin/email-copy/${encodeURIComponent(code)}`, {
    method: 'PUT',
    body: JSON.stringify({ slots }),
  });
}

/** One email drawn with unsaved wording and made-up details. `sample` switches its version. */
export function previewEmailCopy(code: EditableEmailCode, slots: Partial<Record<EmailCopySlot, string>>, sample?: Record<string, string | number>) {
  return apiRequest<EmailPreviewView>(`/v1/portal/admin/email-copy/${encodeURIComponent(code)}/preview`, {
    method: 'POST',
    body: JSON.stringify({ slots, sample }),
  });
}

/** The Awaiting activation page wording, already merged for the branch. */
export interface OnboardingAwaitingMessage {
  heading: string;
  paragraphs: string[];
  footer: string;
}

/** The hold message a pharmacy sees, already merged for its branch. */
export interface OnboardingHoldMessage {
  reason: OnboardingHoldReason;
  heading: string;
  paragraphs: string[];
  footer: string;
}

// --- Partner Terms: an uploaded, versioned PDF, switched on by HHH admin ---

/** Which of the two documents signed together. */
export type PartnerTermsDocumentKind = 'PARTNER_TERMS' | 'PRIVACY_NOTICE';
export type PartnerDocumentChoice = 'terms' | 'privacy';

/** Whether sign-up must ask for the Partner Terms and Privacy Notice, and their versions. */
export function getPartnerTermsRequirement() {
  return apiRequest<{ required: boolean; version: string | null; privacyVersion?: string | null }>('/v1/public/partner-terms', { skipGetCache: true });
}

/**
 * The current Partner Terms or Privacy Notice for a pharmacy mid sign-up, as a blob URL
 * (only while its request still has to sign). Serving it logs the open; the Privacy
 * Notice is refused (409 OPEN_TERMS_FIRST) until the Terms have been opened.
 */
export function openSignupPartnerDocument(onboardingRequestId: string, kind: PartnerDocumentChoice) {
  return fetchAdminFile(
    `/v1/public/partner-terms/file?request=${encodeURIComponent(onboardingRequestId)}&kind=${kind}`,
    kind === 'privacy' ? 'The Privacy Notice could not be opened.' : 'The Partner Terms could not be opened.',
  );
}

export interface PartnerTermsDocumentView {
  id: string;
  version: string;
  kind: PartnerTermsDocumentKind;
  filename: string;
  sizeBytes: number;
  uploadedAt: string;
  uploadedByUid: string | null;
  publishedAt: string | null;
  publishedByUid: string | null;
  withdrawnAt: string | null;
  withdrawnByUid: string | null;
  /** A pharmacy has signed it, so it can no longer be withdrawn. */
  signed: boolean;
}

export interface PartnerTermsPharmacyStatus {
  organisationId: string;
  name: string;
  gphcNumber: string;
  test: boolean;
  /** open: a user has the gate open right now (holderName). */
  status: 'signed' | 'open' | 'viewed' | 'not_seen';
  signedAt: string | null;
  signerName: string | null;
  termsVersion: string | null;
  privacyVersion: string | null;
  firstViewedAt: string | null;
  holderName: string | null;
  reminderSentAt: string | null;
}

export interface PartnerTermsAdminView {
  settings: { enabled: boolean; currentDocumentId: string | null; currentPrivacyDocumentId: string | null };
  currentDocumentId: string | null;
  currentPrivacyDocumentId: string | null;
  documents: PartnerTermsDocumentView[];
  pharmacies: PartnerTermsPharmacyStatus[];
}

export function getAdminPartnerTerms() {
  return apiRequest<PartnerTermsAdminView>('/v1/portal/admin/partner-terms', { skipGetCache: true });
}

export function uploadPartnerTerms(file: File, version: string, kind: PartnerTermsDocumentKind = 'PARTNER_TERMS') {
  return apiRequest<PartnerTermsAdminView>('/v1/portal/admin/partner-terms/documents', {
    method: 'PUT',
    body: file,
    headers: { 'Content-Type': 'application/pdf', 'X-Filename': encodeURIComponent(file.name), 'X-Version': encodeURIComponent(version), 'X-Kind': kind },
  });
}

export function openAdminPartnerTerms(documentId: string) {
  return fetchAdminFile(`/v1/portal/admin/partner-terms/documents/${encodeURIComponent(documentId)}/file`, 'The PDF could not be opened.');
}

export function publishPartnerTerms(documentId: string) {
  return apiRequest<PartnerTermsAdminView>(`/v1/portal/admin/partner-terms/documents/${encodeURIComponent(documentId)}/publish`, { method: 'POST', body: '{}' });
}

/** Sets an unpublished draft aside, so a corrected file can be uploaded under the same version name. */
export function discardPartnerTermsDraft(documentId: string) {
  return apiRequest<PartnerTermsAdminView>(`/v1/portal/admin/partner-terms/documents/${encodeURIComponent(documentId)}/discard`, { method: 'POST', body: '{}' });
}

export function withdrawPartnerTerms(documentId: string) {
  return apiRequest<PartnerTermsAdminView>(`/v1/portal/admin/partner-terms/documents/${encodeURIComponent(documentId)}/withdraw`, { method: 'POST', body: '{}' });
}

export function setPartnerTermsEnabled(enabled: boolean) {
  return apiRequest<PartnerTermsAdminView>('/v1/portal/admin/partner-terms/settings', { method: 'PUT', body: JSON.stringify({ enabled }) });
}

/**
 * The current Partner Terms or Privacy Notice for the signed-in pharmacy, as a blob URL.
 * Serving it logs the open for this user; the Privacy Notice is refused until the Terms are opened.
 */
export function openPharmacyPartnerTerms(kind: PartnerDocumentChoice = 'terms') {
  return fetchAdminFile(
    `/v1/portal/pharmacy/partner-terms/file?kind=${kind}`,
    kind === 'privacy' ? 'The Privacy Notice could not be opened.' : 'The Partner Terms could not be opened.',
  );
}

/** The login gate: owed false (nothing to sign), or who holds it and what this user has opened. */
export type PartnerTermsGateHold =
  | { owed: false }
  | { owed: true; held: boolean; holderName: string | null; termsOpened: boolean; privacyOpened: boolean };

/** Claims the gate for this session, or refreshes the hold (a heartbeat). */
export function holdPartnerTermsGate() {
  return apiRequest<PartnerTermsGateHold>('/v1/portal/pharmacy/partner-terms/gate/hold', { method: 'POST', body: '{}' });
}

/** Lets the next user in. `keepalive` lets it finish as the tab closes. */
export function releasePartnerTermsGate(options: { keepalive?: boolean } = {}) {
  return apiRequest<void>('/v1/portal/pharmacy/partner-terms/gate/release', { method: 'POST', body: '{}', keepalive: options.keepalive });
}

export interface SignedPartnerTerms { id: string; version: string; privacyVersion?: string | null; signerName: string; signedAt: string; hasCopy: boolean }

export function getPartnerTermsHistory() {
  return apiRequest<{ signed: SignedPartnerTerms[] }>('/v1/portal/pharmacy/partner-terms/history', { skipGetCache: true });
}

export function openSignedPartnerTerms(acceptanceId: string) {
  return fetchAdminFile(`/v1/portal/pharmacy/partner-terms/history/${encodeURIComponent(acceptanceId)}/file`, 'The signed copy could not be opened.');
}

export function completeReferralRecordsCheck(submissionId: string, input: { organisationId: string; notes: string }) {
  return apiRequest<Record<string, unknown>>(`/v1/portal/admin/eligibility-submissions/${encodeURIComponent(submissionId)}/records-check`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function recordReferralDecision(submissionId: string, input:
  | { organisationId: string; decision: 'completed'; notes?: string | null }
  | { organisationId: string; decision: 'declined'; notes?: string | null; pharmacyDecisionReason: string }
) {
  return apiRequest<Record<string, unknown>>(`/v1/portal/admin/eligibility-submissions/${encodeURIComponent(submissionId)}/referral-decision`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updateEligibilityPharmacyReason(submissionId: string, input: { organisationId: string; pharmacyDecisionReason: string | null }) {
  return apiRequest<Record<string, unknown>>(`/v1/portal/admin/eligibility-submissions/${encodeURIComponent(submissionId)}/pharmacy-reason`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export function queueReferralPatientEmail(submissionId: string, organisationId: string) {
  return apiRequest<{ status: 'queued'; outboxId: string }>(`/v1/portal/admin/eligibility-submissions/${encodeURIComponent(submissionId)}/email`, {
    method: 'POST',
    body: JSON.stringify({ organisationId }),
  });
}

export function getCuraleafConnectionStatus(organisationId?: string) {
  const query = organisationId ? `?organisationId=${encodeURIComponent(organisationId)}` : '';
  return apiRequest<CuraleafConnectionStatus>(`/v1/portal/integrations/curaleaf/status${query}`);
}

/**
 * The catalogue response is cacheable, which is what makes navigating between
 * screens cheap — but it also means a staff-triggered refresh can be answered
 * from the browser's disk cache and look like a button that does nothing. When
 * someone has explicitly asked for fresh data, `refreshToken` changes the URL so
 * every cache layer between here and Curaleaf is stepped around.
 */
export function getCuraleafCatalogue(organisationId: string, refreshToken?: number) {
  const query = `organisationId=${encodeURIComponent(organisationId)}`;
  const bust = refreshToken ? `&refreshedAt=${encodeURIComponent(String(refreshToken))}` : '';
  return apiRequest<CuraleafCatalogue>(`/v1/portal/integrations/curaleaf/catalog?${query}${bust}`);
}

export function getDevCuraleafQuote(items: CuraleafQuoteRequestItem[]) {
  return apiRequest<CuraleafQuote>('/v1/dev/curaleaf/quote', {
    method: 'POST',
    body: JSON.stringify({ items }),
  });
}

export function getCuraleafQuote(organisationId: string, items: CuraleafQuoteRequestItem[]) {
  return apiRequest<CuraleafQuote>('/v1/portal/integrations/curaleaf/quote', {
    method: 'POST',
    body: JSON.stringify({ organisationId, items }),
  });
}

export function getPortalPatientDirectory(organisationId: string, options?: { fresh?: boolean }) {
  return apiRequest<PortalPatientDirectoryRecord>(`/v1/portal/patient-directory?organisationId=${encodeURIComponent(organisationId)}`, { skipGetCache: options?.fresh });
}

export function getPortalOrders(organisationId: string, options?: { patientId?: string; unresolvedOnly?: boolean }) {
  const params = new URLSearchParams({ organisationId });
  if (options?.patientId) params.set('patientId', options.patientId);
  if (options?.unresolvedOnly) params.set('unresolvedOnly', 'true');
  return apiRequest<PortalOrderRecord[]>(`/v1/portal/orders?${params.toString()}`);
}

/** The branch's own price for each Curaleaf pack it has sent an order for payment at. */
export type PharmacyPriceRecord = { packId: string; patientPricePence: number; setAt: string };

export function getPharmacyPrices(organisationId: string) {
  const params = new URLSearchParams({ organisationId });
  return apiRequest<PharmacyPriceRecord[]>(`/v1/portal/pricing?${params.toString()}`);
}

export function recordPortalGoodsReceipt(shipmentId: string, input: {
  organisationId: string;
  orderId?: string;
  items: Array<{
    productId: string;
    expectedQuantity: number;
    receivedQuantity: number;
    batchNumber?: string | null;
    expiryDate?: string | null;
    issue?: 'short' | 'damaged' | 'incorrect' | 'none';
    notes?: string;
  }>;
}) {
  return apiRequest<Record<string, unknown>>(`/v1/portal/shipments/${encodeURIComponent(shipmentId)}/goods-receipts`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function updatePortalShipmentStatus(shipmentId: string, input: {
  organisationId: string;
  orderId?: string;
  status: 'ready_for_collection' | 'collected' | 'exception';
}) {
  return apiRequest<Record<string, unknown> & { notification?: { status: 'queued'; outboxId: string; recipient: string } }>(
    `/v1/portal/shipments/${encodeURIComponent(shipmentId)}/status`,
    { method: 'PATCH', body: JSON.stringify(input) },
  );
}

export function handoutPortalOrder(orderId: string, input: { organisationId: string; prescriptionId?: string; partial?: boolean; shipmentId?: string }) {
  return apiRequest<{ order: PortalOrderRecord; idempotent: boolean }>(
    `/v1/portal/orders/${encodeURIComponent(orderId)}/handout`,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export function cancelAndArchivePortalOrder(orderId: string, input: { organisationId: string }) {
  return apiRequest<{ success: boolean; cancelledOrderId: string }>(
    `/v1/portal/orders/${encodeURIComponent(orderId)}/cancel-and-archive`,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export function getUnresolvedPortalOrders(organisationId: string, patientId: string) {
  return apiRequest<PortalOrderRecord[]>(
    `/v1/portal/patients/${encodeURIComponent(patientId)}/unresolved-orders?organisationId=${encodeURIComponent(organisationId)}`,
  );
}

export function evaluatePortalOrderExpiry(orderId: string, organisationId: string) {
  return apiRequest<ExpiryCheckState & {
    orderId: string;
    cycleStartedAt: string;
    cycleExpiresAt: string;
    isCycleExpired: boolean;
    unresolvedReason: 'expired' | 'rejected' | null;
    redoEligible: boolean;
    evaluatedAt: string;
  }>(`/v1/portal/orders/${encodeURIComponent(orderId)}/evaluate-28day-expiry?organisationId=${encodeURIComponent(organisationId)}`);
}

export function requestPortalOrderCancellation(orderId: string, input: {
  organisationId: string;
  reason: 'added_in_error' | 'patient_request' | 'other';
  note?: string;
}) {
  return apiRequest<PortalOrderRecord>(`/v1/portal/orders/${encodeURIComponent(orderId)}/cancellations`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function recordPortalCuraleafCancellation(orderId: string, input: {
  organisationId: string;
  action: 'contacted' | 'confirmed';
  reference: string;
  note?: string;
}) {
  return apiRequest<PortalOrderRecord>(`/v1/portal/orders/${encodeURIComponent(orderId)}/curaleaf-cancellation`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function createPortalOrderRefund(orderId: string, input: {
  organisationId: string;
  reason?: 'patient_cancelled';
  resolution?: 'cancel';
  scope: 'full' | 'partial';
  amountPence: number;
  includedMedicineIds?: string[];
  dispensingPercent?: 0 | 25 | 50 | 75 | 100;
  deliveryPercent?: 0 | 25 | 50 | 75 | 100;
}) {
  return apiRequest<import('./contracts').OrderRefundState>(`/v1/portal/orders/${encodeURIComponent(orderId)}/refunds/manual`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function confirmPortalOrderRefund(orderId: string, refundId: string, input: { organisationId: string; externalReference: string }) {
  return apiRequest<import('./contracts').OrderRefundState>(`/v1/portal/orders/${encodeURIComponent(orderId)}/refunds/${encodeURIComponent(refundId)}/confirm`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function createPortalOrder(input: PortalOrderInput) {
  return apiRequest<PortalOrderRecord>('/v1/portal/orders', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

/** Only for an upload the user has just confirmed is redacted (the tick on the upload control). */
export async function uploadPrescriptionFile(input: PrescriptionUploadRequest, file: File) {
  const target = await apiRequest<PrescriptionUploadTarget>('/v1/portal/prescription-files/upload-url', {
    method: 'POST',
    body: JSON.stringify({ ...input, redactionConfirmed: true }),
  });
  const response = await fetch(target.uploadUrl, {
    method: 'PUT',
    headers: target.requiredHeaders,
    body: file,
  });
  if (!response.ok) throw new Error(`Prescription upload failed with status ${response.status}.`);
  await apiRequest(`/v1/portal/prescription-files/${encodeURIComponent(target.id)}/complete`, {
    method: 'POST',
    body: JSON.stringify({ organisationId: input.organisationId }),
  });
  return target;
}

export function recordPortalManualPayment(orderId: string, input: {
  organisationId: string;
  amountPence: number;
  tender: 'cash' | 'epos' | 'bank_transfer' | 'other';
  reference: string;
  notes?: string;
}) {
  return apiRequest<Record<string, unknown>>(`/v1/portal/orders/${encodeURIComponent(orderId)}/payments/manual`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function createWorldpaySession(orderId: string, input: {
  organisationId: string;
}) {
  return apiRequest<{ paymentId: string; transactionReference: string; provider: Record<string, unknown>; linkExpiresAt: string; reused?: boolean }>(`/v1/portal/orders/${encodeURIComponent(orderId)}/payments/worldpay-session`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function resendWorldpayPaymentLink(orderId: string, input: { organisationId: string }) {
  return apiRequest<{ paymentId: string; transactionReference: string; provider: Record<string, unknown>; linkExpiresAt: string }>(`/v1/portal/orders/${encodeURIComponent(orderId)}/payment-links/resend`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export type PublicPaymentStatusResponse = {
  status: 'paid' | 'pending' | 'failed' | 'cancelled';
  id?: string;
  orderId?: string;
  transactionReference?: string;
  amountPence?: number;
  currency?: string;
  createdAt?: string;
  updatedAt?: string;
  message?: string;
};

export function getPublicPaymentStatus(params: { ref?: string; receipt?: string; order?: string; success?: boolean }): Promise<PublicPaymentStatusResponse> {
  const query = new URLSearchParams();
  if (params.ref) query.set('ref', params.ref);
  if (params.receipt) query.set('receipt', params.receipt);
  if (params.order) query.set('order', params.order);
  if (params.success) query.set('success', 'true');
  return apiRequest<PublicPaymentStatusResponse>(`/v1/public/payments/status?${query.toString()}`, { skipGetCache: true });
}

export type PublicPaymentReceiptLine = {
  key: 'medicine' | 'dispensing' | 'pharmacyDelivery' | 'delivery';
  label: string;
  amountPence: number;
};

export type PublicPaymentReceiptResponse = {
  id: string;
  amountPence: number;
  currency: string;
  status: string;
  createdAt: string;
  updatedAt?: string | null;
  orderNumber?: string | null;
  refundedAmountPence?: number | null;
  partial?: boolean;
  breakdown?: PublicPaymentReceiptLine[];
};

export function getPublicPaymentReceipt(token: string) {
  return apiRequest<PublicPaymentReceiptResponse>(`/v1/public/receipts/${encodeURIComponent(token)}`, { skipGetCache: true });
}

export function attachPrescriptionRenewal(orderId: string, prescriptionId: string, input: { organisationId: string; renewedPrescription: Record<string, unknown> }) {
  return apiRequest(`/v1/portal/orders/${encodeURIComponent(orderId)}/prescriptions/${encodeURIComponent(prescriptionId)}/renewal`, { method: 'POST', body: JSON.stringify(input) });
}

export function placePrescriptionManually(orderId: string, prescriptionId: string, organisationId: string) {
  return apiRequest(`/v1/portal/orders/${encodeURIComponent(orderId)}/prescriptions/${encodeURIComponent(prescriptionId)}/place`, { method: 'POST', body: JSON.stringify({ organisationId }) });
}

export function scanCuraleafClinicPrescription(organisationId: string, fileId: string) {
  return apiRequest<CuraleafClinicScan>('/v1/portal/integrations/curaleaf/prescriptions/scan', {
    method: 'POST',
    body: JSON.stringify({ organisationId, fileId }),
  });
}

export function activateCuraleafPharmacy(input: CuraleafActivationInput) {
  return apiRequest<CuraleafConnectionStatus>('/v1/portal/integrations/curaleaf/credentials', {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export function refreshCuraleafConnection(organisationId: string) {
  return apiRequest<CuraleafConnectionStatus>('/v1/portal/integrations/curaleaf/refresh', {
    method: 'POST',
    body: JSON.stringify({ organisationId }),
  });
}

export function approveCuraleafPharmacy(organisationId: string) {
  return apiRequest<CuraleafConnectionStatus & { setup?: import('./contracts').PharmacySetupStatus }>(
    `/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/approve-curaleaf`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}

export function goLiveOrganisation(organisationId: string, input: { acknowledgedCuraleafTest?: boolean } = {}) {
  return apiRequest<GoLiveReadiness>(`/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/go-live`, { method: 'POST', body: JSON.stringify(input) });
}

export function getGoLiveReadiness(organisationId: string) {
  return apiRequest<GoLiveReadiness>(`/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/go-live-readiness`);
}

/** Go-live checklist (2.5). The pharmacy's own branch; ticks are for self-declared items only. */
export function getGoLiveChecklist() {
  return apiRequest<import('./goLiveChecklist').GoLiveChecklist>('/v1/portal/go-live-checklist', { skipGetCache: true });
}
export function setGoLiveChecklistItem(itemKey: string, done: boolean) {
  return apiRequest<import('./goLiveChecklist').GoLiveChecklist>(`/v1/portal/go-live-checklist/items/${encodeURIComponent(itemKey)}`, { method: 'POST', body: JSON.stringify({ done }) });
}
/** The first opening of the demo account ticks "Explore the demo account" for the branch. */
export function recordDemoOpened() {
  return apiRequest<import('./goLiveChecklist').GoLiveChecklist>('/v1/portal/go-live-checklist/demo-opened', { method: 'POST', body: '{}' });
}
export function getAdminGoLiveChecklist(organisationId: string) {
  return apiRequest<import('./goLiveChecklist').GoLiveChecklist>(`/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/go-live-checklist`, { skipGetCache: true });
}

/** Pharmacy portal footer links (brief 2.4): the Privacy Notice address and whether the sub-processors list is published. */
export interface PharmacyPortalLinks {
  privacyNoticeUrl: string | null;
  /** No address, but a Privacy Notice PDF is published for the login gate: the footer opens that. */
  privacyNoticePdf?: boolean;
  subprocessorsPublished: boolean;
}
export function getPharmacyPortalLinks() {
  return apiRequest<PharmacyPortalLinks>('/v1/portal/pharmacy/links', { skipGetCache: true });
}
export interface PharmacySubprocessors {
  updatedAt: string | null;
  entries: Array<{ name: string; purpose: string; dataLocation: string }>;
}
/** The published sub-processors list; 404 until admin publishes it. */
export function getPharmacySubprocessors() {
  return apiRequest<PharmacySubprocessors>('/v1/portal/pharmacy/subprocessors', { skipGetCache: true });
}

export function updateAdminPharmacySetupTask(
  organisationId: string,
  taskId: SetupTaskId,
  input: { completed: boolean; evidence?: string | null },
) {
  return apiRequest<import('./contracts').PharmacySetupStatus>(
    `/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/setup/${encodeURIComponent(taskId)}`,
    { method: 'PATCH', body: JSON.stringify(input) },
  );
}

export function revertLiveOrganisation(organisationId: string) {
  return apiRequest<GoLiveReadiness>(`/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/revert-live`, { method: 'POST', body: JSON.stringify({}) });
}

export function recordPharmacyGdprEvidenceReceived(organisationId: string) {
  return apiRequest<{ success: true; organisationId: string; companyId: string | null; gdprConfirmed: true; evidenceMethod: 'manual_receipt'; receivedAt: string }>(
    `/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/gdpr/record-received`,
    { method: 'POST', body: JSON.stringify({ received: true }) },
  );
}

export function recordCompanyGdprEvidenceReceived(companyId: string) {
  return apiRequest<{ success: true; companyId: string; gdprConfirmed: true; evidenceMethod: 'manual_receipt'; receivedAt: string; activatedOrganisationIds: string[] }>(
    `/v1/portal/admin/companies/${encodeURIComponent(companyId)}/gdpr/record-received`,
    { method: 'POST', body: JSON.stringify({ received: true }) },
  );
}

export function getOrderDrafts(organisationId: string) {
  return apiRequest<import('./contracts').OrderDraftRecord[]>(`/v1/portal/order-drafts?organisationId=${encodeURIComponent(organisationId)}`);
}

export function createOrderDraft(input: { organisationId: string; patientId?: string | null; payload?: Record<string, unknown> }) {
  return apiRequest<import('./contracts').OrderDraftRecord>('/v1/portal/order-drafts', { method: 'POST', body: JSON.stringify(input) });
}

export function updateOrderDraft(id: string, input: { organisationId: string; patientId?: string | null; payload?: Record<string, unknown> }) {
  return apiRequest<import('./contracts').OrderDraftRecord>(`/v1/portal/order-drafts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) });
}

export function deleteOrderDraft(id: string, organisationId: string) {
  return apiRequest<void>(`/v1/portal/order-drafts/${encodeURIComponent(id)}?organisationId=${encodeURIComponent(organisationId)}`, { method: 'DELETE' });
}

export function deletePrescriptionFile(id: string, organisationId: string) {
  return apiRequest<void>(`/v1/portal/prescription-files/${encodeURIComponent(id)}?organisationId=${encodeURIComponent(organisationId)}`, { method: 'DELETE' });
}

export function getPrescriptionFileDownloadUrl(id: string, organisationId: string) {
  return apiRequest<{ downloadUrl: string; expiresAt: string }>(
    `/v1/portal/prescription-files/${encodeURIComponent(id)}/download-url?organisationId=${encodeURIComponent(organisationId)}`,
    { skipGetCache: true },
  );
}

export function checkPrescriptionSerialAvailability(input: {
  organisationId: string;
  serialNumber?: string;
  issueDate?: string;
  sourceOrderId?: string | null;
  sourceSerial?: string | null;
  patientId?: string | null;
  clinicScanId?: string | null;
  curaleafPrescriptionId?: string | null;
}) {
  return apiRequest<PrescriptionSerialAvailability>('/v1/portal/prescription-serials/availability', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function getPrescriberDirectory(organisationId: string, query = '') {
  const search = new URLSearchParams({ organisationId });
  if (query.trim()) search.set('query', query.trim());
  return apiRequest<import('./contracts').PrescriberDirectoryRecord[]>(`/v1/portal/prescribers?${search}`);
}

export function createPrescriberDirectoryRecord(input: Omit<import('./contracts').PrescriberDirectoryRecord, 'id' | 'active' | 'curaleafIds' | 'createdAt' | 'updatedAt'> & { organisationId: string }) {
  return apiRequest<import('./contracts').PrescriberDirectoryRecord>('/v1/portal/prescribers', { method: 'POST', body: JSON.stringify(input) });
}

export function resolvePortalQuoteReview(orderId: string, input: {
  organisationId: string;
  action: 'absorb' | 'refresh';
}) {
  return apiRequest<{ action: string; order: import('./contracts').PortalOrderRecord }>(
    `/v1/portal/orders/${encodeURIComponent(orderId)}/quote-review/resolve`,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export function connectWorldpayPharmacy(input: WorldpayConnectionInput) {
  return apiRequest<WorldpayConnectionStatus>('/v1/portal/integrations/worldpay/credentials', {
    method: 'PUT',
    body: JSON.stringify(input),
  });
}

export function removeWorldpayConnection(organisationId: string) {
  return apiRequest<WorldpayConnectionStatus>(`/v1/portal/integrations/worldpay/credentials?organisationId=${encodeURIComponent(organisationId)}`, {
    method: 'DELETE',
    body: JSON.stringify({ organisationId }),
  });
}

export function getWorldpayConnectionStatus(organisationId: string) {
  return apiRequest<WorldpayConnectionStatus>(`/v1/portal/integrations/worldpay/status?organisationId=${encodeURIComponent(organisationId)}`);
}

export function refreshWorldpayConnection(organisationId: string) {
  return apiRequest<WorldpayConnectionStatus>('/v1/portal/integrations/worldpay/refresh', {
    method: 'POST',
    body: JSON.stringify({ organisationId }),
  });
}

export function createOrganisation(input: CreateOrganisationInput) {
  return apiRequest<CreatedOrganisation>('/v1/portal/admin/organisations', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function getAdminOrganisations() {
  return apiRequest<PortalOrganisation[]>('/v1/portal/admin/organisations');
}

export function getReferralLink(organisationId?: string) {
  const query = organisationId ? `?organisationId=${encodeURIComponent(organisationId)}` : '';
  return apiRequest<{ url: string }>(`/v1/portal/referral-link${query}`);
}

export function getAdminReferralFinance(filters: { from?: string; to?: string; organisationId?: string } = {}) {
  const query = new URLSearchParams();
  if (filters.from) query.set('from', filters.from);
  if (filters.to) query.set('to', filters.to);
  if (filters.organisationId) query.set('organisationId', filters.organisationId);
  const suffix = query.size ? `?${query.toString()}` : '';
  return apiRequest<AdminReferralFinanceReport>(`/v1/portal/admin/finance/referrals${suffix}`);
}

export function getPharmacyPrescriptionFinance(filters: { from?: string; to?: string } = {}) {
  const query = new URLSearchParams();
  if (filters.from) query.set('from', filters.from);
  if (filters.to) query.set('to', filters.to);
  const suffix = query.size ? `?${query.toString()}` : '';
  return apiRequest<PharmacyPrescriptionFinanceReport>(`/v1/portal/finance/prescriptions${suffix}`);
}

export function recordPatientRegisterExport(input: { query: string; organisationId: string; status: string; from: string | null; to: string | null; expectedScopeHash: string }) {
  return apiRequest<PatientRegisterExportResult>('/v1/portal/admin/patient-exports', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function getAdminPatientRegister(input: { query: string; organisationId: string; status: string; from: string | null; to: string | null }) {
  const query = new URLSearchParams({ query: input.query, organisationId: input.organisationId, status: input.status });
  if (input.from) query.set('from', input.from);
  if (input.to) query.set('to', input.to);
  return apiRequest<PatientRegisterExportResult>(`/v1/portal/admin/patient-register?${query.toString()}`);
}

/** The pharmacy's own choice; HHH admin only sees it. */
export function updatePatientEmailVisibility(showEmailToPatients: boolean) {
  return apiRequest<PortalOrganisation>('/v1/portal/organisation/patient-email', {
    method: 'PATCH',
    body: JSON.stringify({ showEmailToPatients }),
  });
}

export function updateOrganisation(organisationId: string, input: UpdateOrganisationInput) {
  return apiRequest<PortalOrganisation>(`/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}`, {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

/** FB-17: the pharmacy's own brand colour and approved website domains. */
export function updatePharmacyBrand(input: { primaryColour?: string; websiteDomains?: string[] }) {
  return apiRequest<PortalOrganisation & { rejectedDomains: string[] }>('/v1/portal/organisation/brand', {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

/* PharmSmart detail changes (Dec 2026): what PharmSmart's sign-in says about a branch, for a decision. */

export function listPharmsmartChanges() {
  return apiRequest<{ changes: PharmsmartChange[] }>('/v1/portal/organisation/pharmsmart-changes', { skipGetCache: true });
}

export function decidePharmsmartChange(changeId: string, decision: 'accept' | 'reject') {
  return apiRequest<{ change: PharmsmartChange; changes: PharmsmartChange[]; organisation: PortalOrganisation | null }>(
    `/v1/portal/organisation/pharmsmart-changes/${encodeURIComponent(changeId)}/${decision}`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}

export function acceptAllPharmsmartChanges() {
  return apiRequest<{ accepted: string[]; skipped: string[]; changes: PharmsmartChange[]; organisation: PortalOrganisation | null }>(
    '/v1/portal/organisation/pharmsmart-changes/accept-all',
    { method: 'POST', body: JSON.stringify({}) },
  );
}

const adminPharmsmartPath = (organisationId: string, rest = '') => `/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/pharmsmart-changes${rest}`;

export function listAdminPharmsmartChanges(organisationId: string) {
  return apiRequest<AdminPharmsmartChanges>(adminPharmsmartPath(organisationId), { skipGetCache: true });
}

export function decideAdminPharmsmartChange(organisationId: string, changeId: string, decision: 'accept' | 'reject' | 'reverse') {
  return apiRequest<AdminPharmsmartChanges & { change: PharmsmartChange; organisation: PortalOrganisation | null }>(
    adminPharmsmartPath(organisationId, `/${encodeURIComponent(changeId)}/${decision}`),
    { method: 'POST', body: JSON.stringify({}) },
  );
}

export function acceptAllAdminPharmsmartChanges(organisationId: string) {
  return apiRequest<AdminPharmsmartChanges & { accepted: string[]; skipped: string[]; organisation: PortalOrganisation | null }>(
    adminPharmsmartPath(organisationId, '/accept-all'),
    { method: 'POST', body: JSON.stringify({}) },
  );
}

export function updatePharmacyProfile(input: UpdatePharmacyProfileInput) {
  return apiRequest<PortalOrganisation>('/v1/portal/organisation/profile', {
    method: 'PATCH',
    body: JSON.stringify(input),
  });
}

export async function uploadOrganisationLogo(organisationId: string, file: File) {
  const target = await apiRequest<import('./contracts').OrganisationLogoUploadTarget>(`/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/logo/upload-url`, {
    method: 'POST',
    body: JSON.stringify({ filename: file.name, contentType: file.type, sizeBytes: file.size }),
  });
  const upload = await fetch(target.uploadUrl, { method: 'PUT', headers: target.requiredHeaders, body: file });
  if (!upload.ok) throw new Error(`Logo upload failed with status ${upload.status}.`);
  return apiRequest<PortalOrganisation>(`/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/logo/complete`, {
    method: 'POST',
    body: JSON.stringify({ storagePath: target.storagePath }),
  });
}

/** The signed-in pharmacy's own logo: a short-lived link, or nulls when there is none. */
export interface OwnLogoView {
  emailLogoUrl: string | null;
  emailLogoUpdatedAt: string | null;
}

export function getOwnLogo() {
  return apiRequest<OwnLogoView>('/v1/portal/organisation/logo');
}

/** Uploads the prepared PNG (see normalisePharmacyLogo) as the signed-in pharmacy's logo. */
export async function uploadOwnLogo(file: File) {
  const target = await apiRequest<import('./contracts').OrganisationLogoUploadTarget>('/v1/portal/organisation/logo/upload-url', {
    method: 'POST',
    body: JSON.stringify({ filename: file.name, contentType: file.type, sizeBytes: file.size }),
  });
  const upload = await fetch(target.uploadUrl, { method: 'PUT', headers: target.requiredHeaders, body: file });
  if (!upload.ok) throw new Error(`Logo upload failed with status ${upload.status}.`);
  return apiRequest<OwnLogoView>('/v1/portal/organisation/logo/complete', {
    method: 'POST',
    body: JSON.stringify({ storagePath: target.storagePath }),
  });
}

export function removeOwnLogo() {
  return apiRequest<OwnLogoView>('/v1/portal/organisation/logo', { method: 'DELETE' });
}

export function removeOrganisationLogo(organisationId: string) {
  return apiRequest<PortalOrganisation>(`/v1/portal/admin/organisations/${encodeURIComponent(organisationId)}/logo`, { method: 'DELETE' });
}

export function getPharmacyStaff(organisationId: string) {
  return apiRequest<PharmacyStaffAccount[]>(`/v1/portal/admin/staff?organisationId=${encodeURIComponent(organisationId)}`);
}

export function createPharmacyStaffInvitation(input: CreatePharmacyStaffInput) {
  return apiRequest<PharmacyStaffInvitation>('/v1/portal/admin/staff/invitations', {
    method: 'POST',
    body: JSON.stringify({ ...input, role: 'pharmacy_staff' }),
  });
}

export function resendPharmacyStaffInvitation(uid: string) {
  return apiRequest<StaffInvitationResend>(`/v1/portal/admin/staff/${encodeURIComponent(uid)}/invitation-resend`, {
    method: 'POST',
  });
}

export function removePharmacyStaff(uid: string) {
  return apiRequest<void>(`/v1/portal/admin/staff/${encodeURIComponent(uid)}`, { method: 'DELETE' });
}

export function assignPharmacyOwner(uid: string) {
  return apiRequest<PharmacyStaffAccount[]>(`/v1/portal/admin/staff/${encodeURIComponent(uid)}/owner`, {
    method: 'POST',
  });
}

export function getPlatformAdmins() {
  return apiRequest<PlatformAdminAccount[]>('/v1/portal/admin/platform-admins');
}

export function createPlatformAdminInvitation(input: CreatePlatformAdminInput) {
  return apiRequest<PlatformAdminInvitation>('/v1/portal/admin/platform-admins/invitations', {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export function resendPlatformAdminInvitation(uid: string) {
  return apiRequest<StaffInvitationResend>(`/v1/portal/admin/platform-admins/${encodeURIComponent(uid)}/invitation-resend`, {
    method: 'POST',
  });
}

export function removePlatformAdmin(uid: string) {
  return apiRequest<void>(`/v1/portal/admin/platform-admins/${encodeURIComponent(uid)}`, { method: 'DELETE' });
}

export function resetPharmacyStaffMfa(uid: string, input: { verifiedIdentity: true; reason: string }) {
  return apiRequest<{ uid: string; resetQueued: boolean }>(`/v1/portal/admin/staff/${encodeURIComponent(uid)}/mfa-reset`, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function requestStaffPasswordReset(email: string) {
  if (!csrfToken) await getAuthCsrf();
  return performApiRequest<{ accepted: true }>('/v1/auth/password-reset', {
    method: 'POST',
    body: JSON.stringify({ email: email.trim().toLowerCase() }),
  });
}

export async function notifyStaffMfaEnrolled(idToken: string) {
  if (!csrfToken) await getAuthCsrf();
  return performApiRequest<{ queued: true }>('/v1/auth/mfa-enrolled', {
    method: 'POST',
    body: JSON.stringify({}),
    headers: { Authorization: `Bearer ${idToken}` },
  });
}

export function getStaffAccessibilityPreferences() {
  return apiRequest<StaffAccessibilityPreferences>('/v1/portal/preferences');
}

export function getPortalSession() {
  return apiRequest<PortalSession>('/v1/portal/session');
}

/** The signed-in person's own job label. Grants nothing. Not sent from demo mode (a write). */
export function updateOwnJobRole(jobRole: string) {
  return apiRequest<{ jobRole: string }>('/v1/portal/me/job-role', {
    method: 'PATCH',
    body: JSON.stringify({ jobRole }),
  });
}

export function updateStaffAccessibilityPreferences(preferences: StaffAccessibilityPreferences) {
  return apiRequest<StaffAccessibilityPreferences>('/v1/portal/preferences', {
    method: 'PATCH',
    body: JSON.stringify(preferences),
  });
}

export function updatePaymentSettings(
  organisationId: string,
  settings: { defaultPaymentRoute?: 'manual' | 'worldpay'; pharmacyDeliveryEnabled?: boolean } | 'manual' | 'worldpay',
) {
  return apiRequest<PaymentSettings>('/v1/portal/payment-settings', {
    method: 'PUT',
    body: JSON.stringify({
      organisationId,
      ...(typeof settings === 'string' ? { defaultPaymentRoute: settings } : settings),
    }),
  });
}

export function getPrescriptionRefundPreview(orderId: string, prescriptionId: string) {
  return apiRequest<import('./contracts').PrescriptionRefundPreview>(`/v1/portal/orders/${encodeURIComponent(orderId)}/prescriptions/${encodeURIComponent(prescriptionId)}/refunds/preview`);
}
export function createPrescriptionRefund(orderId: string, prescriptionId: string, input: import('./contracts').PrescriptionRefundRequest) {
  return apiRequest<import('./contracts').OrderRefundState>(`/v1/portal/orders/${encodeURIComponent(orderId)}/prescriptions/${encodeURIComponent(prescriptionId)}/refunds`, { method: 'POST', body: JSON.stringify(input) });
}
export function confirmPrescriptionRefund(orderId: string, prescriptionId: string, refundId: string, externalReference: string) {
  return apiRequest<import('./contracts').OrderRefundState>(`/v1/portal/orders/${encodeURIComponent(orderId)}/prescriptions/${encodeURIComponent(prescriptionId)}/refunds/${encodeURIComponent(refundId)}/confirm`, { method: 'POST', body: JSON.stringify({ externalReference }) });
}
export function getPrescriptionReplacementPreview(orderId: string, prescriptionId: string) {
  return apiRequest<import('./contracts').PrescriptionReplacementPreview>(`/v1/portal/orders/${encodeURIComponent(orderId)}/prescriptions/${encodeURIComponent(prescriptionId)}/replacement-preview`, { skipGetCache: true });
}
