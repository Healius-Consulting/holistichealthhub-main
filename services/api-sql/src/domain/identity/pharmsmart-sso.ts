import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

/**
 * What a PharmSmart SSO payload says about the pharmacy (Dec 2026 payload). Missing or
 * blank values are null: PharmSmart not sending a value is never a change. Defined here,
 * with the parser, so this file imports nothing else: the web app reads it through
 * `pharmacy-onboarding/request.ts`.
 */
export type PharmsmartDetails = {
  tradingName: string | null;
  address1: string | null;
  address2: string | null;
  address3: string | null;
  town: string | null;
  postcode: string | null;
  odsCode: string | null;
  gphcNumber: string | null;
};

/**
 * A PharmSmart login is `https://portal.holistichealthhub.live/login?token={TOKEN}`.
 * This server posts that opaque token to PharmSmart and reads the payload (Dec 2026):
 * `pharmacy_key` and `sso_user_key` identify the pharmacy and the signed-in person and
 * are the same string on every sign-in. `gphc` finds a branch that has no key yet, and
 * the key is then saved on it. Address, trading name and ODS describe the pharmacy:
 * they prefill onboarding, and for a branch already on HHH they go to review
 * (domain/organisation/pharmsmart-details.ts). PharmSmart no longer sends the person's
 * name or email, so a new person types them once.
 */

/** Curaleaf account form values PharmSmart can pass through. Only keys PharmSmart sent are present. */
export type PharmsmartPrefill = Partial<Record<'pharmacyName' | 'deliveryAddress', string>>;

export type PharmsmartPharmacyInfo =
  | {
    status: 'pharmacy';
    pharmacyKey: string;
    userKey: string;
    gphcNumber: string;
    odsCode: string | null;
    details: PharmsmartDetails;
    prefill: PharmsmartPrefill;
  }
  | { status: 'expired' }
  | { status: 'rejected' };

function responseText(value: unknown) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string') return value.trim();
  return '';
}

function optionalText(value: unknown) {
  return responseText(value) || null;
}

/** Keys are opaque; a key longer than this is not one PharmSmart issued. */
const MAX_KEY_LENGTH = 512;

/** Join address parts, dropping blanks and any part already included. */
function joinParts(parts: readonly string[]) {
  const kept: string[] = [];
  for (const part of parts) {
    if (!part) continue;
    if (kept.some(existing => existing.toLowerCase() === part.toLowerCase())) continue;
    kept.push(part);
  }
  return kept.join(', ').slice(0, 500);
}

/**
 * PharmSmart returns HTTP 200 for both results. The body's status_code is the result.
 * Their JSON may start with a byte-order mark. Both keys and the GPhC are required.
 */
export function parsePharmsmartPharmacyInfo(body: string): PharmsmartPharmacyInfo {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.replace(/^﻿/, '').trim());
  } catch {
    return { status: 'rejected' };
  }
  if (!parsed || typeof parsed !== 'object') return { status: 'rejected' };
  const record = parsed as { status_code?: unknown; data?: unknown };
  const statusCode = Number(record.status_code);
  if (statusCode === 401) return { status: 'expired' };
  if (statusCode !== 200 || !record.data || typeof record.data !== 'object') return { status: 'rejected' };
  const data = record.data as Record<string, unknown>;
  const pharmacyKey = responseText(data.pharmacy_key);
  const userKey = responseText(data.sso_user_key);
  const gphcNumber = responseText(data.gphc);
  if (!pharmacyKey || !userKey || !gphcNumber) return { status: 'rejected' };
  if (pharmacyKey.length > MAX_KEY_LENGTH || userKey.length > MAX_KEY_LENGTH) return { status: 'rejected' };
  const details: PharmsmartDetails = {
    tradingName: optionalText(data.trading_name),
    address1: optionalText(data.address1),
    address2: optionalText(data.address2),
    address3: optionalText(data.address3),
    town: optionalText(data.town),
    postcode: optionalText(data.postcode),
    odsCode: optionalText(data.ods),
    gphcNumber,
  };
  return {
    status: 'pharmacy',
    pharmacyKey,
    userKey,
    gphcNumber,
    odsCode: details.odsCode ? details.odsCode.replace(/\s+/g, '').toUpperCase().slice(0, 10) : null,
    details,
    prefill: pharmsmartPrefill(details),
  };
}

/**
 * Onboarding prefill: the pharmacy name and branch address. `country` is a UK nation;
 * neither form asks for it. Values are not checked: the form asks the pharmacy to review them.
 */
export function pharmsmartPrefill(details: PharmsmartDetails): PharmsmartPrefill {
  const prefill: PharmsmartPrefill = {};
  if (details.tradingName) prefill.pharmacyName = details.tradingName.slice(0, 160);
  const deliveryAddress = joinParts([details.address1, details.address2, details.address3, details.town, details.postcode]
    .map(part => part ?? ''));
  if (deliveryAddress) prefill.deliveryAddress = deliveryAddress;
  return prefill;
}

export function pharmsmartDisplayName(person: { firstName: string | null; lastName: string | null }) {
  return [person.firstName, person.lastName].filter((part): part is string => Boolean(part)).join(' ').replace(/\s+/g, ' ').trim();
}

export function pharmsmartPersonEmail(value: string | null | undefined) {
  const email = value?.trim().toLowerCase() ?? '';
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

export type PharmsmartSetupGap = 'email' | 'name';

/** The person types a first name, a last name and their own email once. */
export function pharmsmartSetupGaps(person: { email: string | null; firstName: string | null; lastName: string | null }): PharmsmartSetupGap[] {
  const missing: PharmsmartSetupGap[] = [];
  if (!pharmsmartPersonEmail(person.email)) missing.push('email');
  if (!person.firstName?.trim() || !person.lastName?.trim()) missing.push('name');
  return missing;
}

export type PharmsmartStaffCandidate = {
  uid: string;
  organisationId?: string | null;
  email: string;
  displayName: string;
  role: 'HHH_ADMIN' | 'PHARMACY_STAFF';
  status: 'INVITED' | 'ACTIVE' | 'DISABLED' | 'REMOVED';
  disabled: boolean;
  pharmsmartUserKey?: string | null;
  /** The login carries the pharmsmartSso claim: the old PharmSmart sign-in made or adopted it. */
  pharmsmartSso?: boolean;
};

/**
 * A person PharmSmart has not keyed before types their email at setup. It reattaches their
 * existing login only when that login was made by the old PharmSmart sign-in (no password of
 * its own), belongs to this same pharmacy, is a live pharmacy login, and has no person key.
 * The email is not checked, so anything wider (a password account, an admin, another
 * pharmacy, a login keyed to someone else) is refused.
 */
export function canReattachByEmail(owner: PharmsmartStaffCandidate, organisationId: string): boolean {
  if (owner.pharmsmartSso !== true) return false;
  if (owner.role !== 'PHARMACY_STAFF') return false;
  if (!owner.organisationId || owner.organisationId !== organisationId) return false;
  if (owner.pharmsmartUserKey) return false;
  if (owner.disabled || owner.status === 'REMOVED' || owner.status === 'DISABLED') return false;
  return true;
}

export type PharmsmartAccountChoice =
  | { action: 'use'; uid: string }
  | { action: 'setup'; missing: PharmsmartSetupGap[] }
  | { action: 'blocked'; reason: 'OTHER_PHARMACY' | 'ACCOUNT_DISABLED' };

/**
 * The person is the account that holds their PharmSmart key. A person PharmSmart
 * has not signed in before types their name and email once (setup), and gets a new
 * account on this pharmacy. A typed email never opens an existing account.
 */
export function choosePharmsmartAccount(input: {
  organisationId: string;
  keyOwner: PharmsmartStaffCandidate | null;
}): PharmsmartAccountChoice {
  const owner = input.keyOwner;
  if (!owner) return { action: 'setup', missing: ['name', 'email'] };
  if (owner.disabled || owner.status === 'DISABLED' || owner.status === 'REMOVED') {
    return { action: 'blocked', reason: 'ACCOUNT_DISABLED' };
  }
  if (owner.role !== 'PHARMACY_STAFF' || owner.organisationId !== input.organisationId) {
    return { action: 'blocked', reason: 'OTHER_PHARMACY' };
  }
  return { action: 'use', uid: owner.uid };
}

const SETUP_TICKET_MS = 10 * 60 * 1000;

export type PharmsmartSetupClaims = {
  organisationId: string;
  pharmsmartUserKey: string;
  exp: number;
};

export function issuePharmsmartSetupTicket(claims: Omit<PharmsmartSetupClaims, 'exp'>, secret: string, now = Date.now()) {
  const payload: PharmsmartSetupClaims = { ...claims, exp: now + SETUP_TICKET_MS };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${signature}`;
}

export function readPharmsmartSetupTicket(ticket: string, secret: string, now = Date.now()): PharmsmartSetupClaims | null {
  const [body, signature, extra] = ticket.split('.');
  if (!body || !signature || extra) return null;
  const expected = createHmac('sha256', secret).update(body).digest('base64url');
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<PharmsmartSetupClaims>;
    if (!parsed.organisationId || !parsed.pharmsmartUserKey || typeof parsed.exp !== 'number' || parsed.exp < now) return null;
    return {
      organisationId: parsed.organisationId,
      pharmsmartUserKey: parsed.pharmsmartUserKey,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

const EMAIL_CODE_MS = 10 * 60 * 1000;

/** What a person typed at setup, held in a signed ticket until they enter the emailed code. */
export type PharmsmartEmailCodeClaims = {
  organisationId: string;
  pharmsmartUserKey: string;
  email: string;
  firstName: string;
  lastName: string;
  /** The job they picked on the setup form (job-role.ts). */
  jobRole?: string;
  exp: number;
};

/** A 6-digit code, zero-padded. */
export function newPharmsmartEmailCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

function emailCodeSignature(secret: string, body: string, code: string) {
  // Separate from the setup ticket's signature, so one can never be read as the other.
  return createHmac('sha256', secret).update(`pharmsmart-email-code.${body}.${code}`).digest('base64url');
}

/**
 * The code is never stored: it is mixed into the ticket's signature, so only the ticket and
 * the right code together verify. The ticket holds the typed name and email, not the code.
 */
export function issuePharmsmartEmailCodeTicket(
  claims: Omit<PharmsmartEmailCodeClaims, 'exp'>,
  code: string,
  secret: string,
  now = Date.now(),
) {
  const payload: PharmsmartEmailCodeClaims = { ...claims, exp: now + EMAIL_CODE_MS };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${emailCodeSignature(secret, body, code)}`;
}

export function readPharmsmartEmailCodeTicket(
  ticket: string,
  code: string,
  secret: string,
  now = Date.now(),
): PharmsmartEmailCodeClaims | null {
  const typed = code.replace(/\s+/g, '');
  if (!/^\d{6}$/.test(typed)) return null;
  const [body, signature, extra] = ticket.split('.');
  if (!body || !signature || extra) return null;
  const left = Buffer.from(signature);
  const right = Buffer.from(emailCodeSignature(secret, body, typed));
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<PharmsmartEmailCodeClaims>;
    if (!parsed.organisationId || !parsed.pharmsmartUserKey || !parsed.email || !parsed.firstName || !parsed.lastName) return null;
    if (typeof parsed.exp !== 'number' || parsed.exp < now) return null;
    return {
      organisationId: parsed.organisationId,
      pharmsmartUserKey: parsed.pharmsmartUserKey,
      email: parsed.email,
      firstName: parsed.firstName,
      lastName: parsed.lastName,
      ...(typeof parsed.jobRole === 'string' ? { jobRole: parsed.jobRole } : {}),
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

const PHARMSMART_SSO_MAX_AGE_MS = 5 * 60 * 1000;

/** PharmSmart already completed 2FA. A session from that redemption does not ask for TOTP again. */
export function isPharmsmartSsoSignIn(decoded: {
  pharmsmartSso?: unknown;
  auth_time?: number;
  firebase?: { sign_in_provider?: unknown };
}, now = Date.now()) {
  if (decoded.pharmsmartSso !== true) return false;
  if (decoded.firebase?.sign_in_provider !== 'custom') return false;
  if (typeof decoded.auth_time !== 'number' || !Number.isFinite(decoded.auth_time)) return false;
  const ageMs = now - decoded.auth_time * 1000;
  return ageMs >= 0 && ageMs <= PHARMSMART_SSO_MAX_AGE_MS;
}

/** Compact a GPhC so "123 4471" and "1234471" are the same premises number. */
export function normaliseGphcNumber(value: string | null | undefined) {
  const compact = value?.replace(/\s+/g, '').trim().toLowerCase();
  return compact || null;
}

export type PharmsmartBranch = {
  id: string;
  gphcNumber: string;
  pharmsmartPharmacyKey?: string | null;
};

export type PharmsmartPharmacyMatch =
  | { status: 'matched'; organisationId: string; via: 'key' | 'gphc'; linkKey: boolean }
  | { status: 'unmatched'; reason: 'NOT_FOUND' | 'KEY_CONFLICT' | 'AMBIGUOUS' };

/**
 * Find the HHH branch for a PharmSmart sign-in. The pharmacy key wins. A branch found
 * by GPhC that has no key yet gets this one saved (`linkKey`). A branch found by GPhC
 * that already holds a different key is refused: a key is never replaced at sign-in.
 */
export function resolvePharmsmartPharmacy(
  pharmacies: readonly PharmsmartBranch[],
  identity: { pharmacyKey: string; gphcNumber: string },
): PharmsmartPharmacyMatch {
  const byKey = pharmacies.filter(pharmacy => pharmacy.pharmsmartPharmacyKey && pharmacy.pharmsmartPharmacyKey === identity.pharmacyKey);
  if (byKey.length > 1) return { status: 'unmatched', reason: 'AMBIGUOUS' };
  if (byKey[0]) return { status: 'matched', organisationId: byKey[0].id, via: 'key', linkKey: false };

  const wanted = normaliseGphcNumber(identity.gphcNumber);
  if (!wanted) return { status: 'unmatched', reason: 'NOT_FOUND' };
  const byGphc = pharmacies.filter(pharmacy => normaliseGphcNumber(pharmacy.gphcNumber) === wanted);
  if (byGphc.length > 1) return { status: 'unmatched', reason: 'AMBIGUOUS' };
  const branch = byGphc[0];
  if (!branch) return { status: 'unmatched', reason: 'NOT_FOUND' };
  if (branch.pharmsmartPharmacyKey) return { status: 'unmatched', reason: 'KEY_CONFLICT' };
  return { status: 'matched', organisationId: branch.id, via: 'gphc', linkKey: true };
}
