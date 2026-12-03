import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { normaliseGphcNumber } from '../identity/pharmsmart-sso.js';
import { uuidInput } from '../common/uuid.js';

export const PARTNER_TERMS_SIGNER_ROLES = [
  'SUPERINTENDENT_PHARMACIST',
  'PHARMACIST',
  'DIRECTOR',
  'PHARMACY_MANAGER',
  'OTHER',
] as const;

export type PartnerTermsSignerRole = (typeof PARTNER_TERMS_SIGNER_ROLES)[number];

/** A pharmacist signs with their own GPhC registration number. */
export function signerRoleIsPharmacist(role: PartnerTermsSignerRole) {
  return role === 'SUPERINTENDENT_PHARMACIST' || role === 'PHARMACIST';
}

const signerFields = {
  /** The typed-name e-signature. */
  signerName: z.string().trim().min(2).max(160),
  signerRole: z.enum(PARTNER_TERMS_SIGNER_ROLES),
  /** The role in the signer's words, when they chose Other. */
  signerRoleOther: z.string().trim().max(80).optional().or(z.literal('')),
  signerEmail: z.string().trim().toLowerCase().email().max(254),
  signerGphcNumber: z.string().trim().max(40).optional().or(z.literal('')),
  /**
   * "I confirm I am authorised to accept on behalf of [registered company name], and I
   * accept the Holistic Health Hub Partner Terms." (brief v5, 2.2). Ticked only after the
   * Terms were opened.
   */
  termsAccepted: z.literal(true, { message: 'Confirm you are authorised to accept, and that you accept the Partner Terms.' }),
  /** "I have read the Privacy Notice for pharmacy users." Ticked only after it was opened. */
  privacyRead: z.literal(true, { message: 'Confirm you have read the Privacy Notice.' }),
};

function requirePharmacistGphc(input: { signerRole: PartnerTermsSignerRole; signerGphcNumber?: string; signerRoleOther?: string }, context: z.RefinementCtx) {
  if (input.signerRole === 'OTHER' && !input.signerRoleOther?.trim()) {
    context.addIssue({ code: 'custom', path: ['signerRoleOther'], message: 'Type your role.' });
  }
  if (!signerRoleIsPharmacist(input.signerRole)) return;
  const gphc = normaliseGphcNumber(input.signerGphcNumber ?? '');
  if (!gphc || !/^\d{7}$/.test(gphc)) {
    context.addIssue({ code: 'custom', path: ['signerGphcNumber'], message: 'Enter your 7-digit GPhC registration number.' });
  }
}

export const partnerTermsAcceptanceSchema = z.object({
  onboardingRequestId: uuidInput,
  ...signerFields,
  /** Signed by the PharmSmart welcome; carries PharmSmart's names for the soft check. */
  pharmsmartTicket: z.string().max(4000).optional().or(z.literal('')),
}).superRefine(requirePharmacistGphc);

/** The same declaration and signature, from an activated branch's own portal. The branch comes from the session. */
export const branchPartnerTermsAcceptanceSchema = z.object(signerFields).strict().superRefine(requirePharmacistGphc);

export type BranchPartnerTermsAcceptanceInput = z.infer<typeof branchPartnerTermsAcceptanceSchema>;

export type PartnerTermsAcceptanceInput = z.infer<typeof partnerTermsAcceptanceSchema>;

export type PartnerTermsAcceptanceRecord = {
  id: string;
  /** Null only for a branch that accepted from its portal with no onboarding request behind it. */
  onboardingRequestId: string | null;
  organisationId: string | null;
  termsVersion: string;
  signerName: string;
  signerRole: string;
  /** The typed role when `signerRole` is OTHER. */
  signerRoleOther: string | null;
  signerEmail: string;
  signerGphcNumber: string | null;
  registeredCompanyName: string;
  acceptedAt: string;
  ipAddress: string | null;
  source: 'signup' | 'reacceptance';
  nameMatchesPharmsmart: boolean | null;
  /** The uploaded Terms version signed (PartnerTermsDocument). Absent for acceptances from before the Terms were a file. */
  documentId?: string | null;
  /** The stored signed copy (the Terms PDF plus a stamped signature page), once made. */
  signedCopyPath?: string | null;
  /** The Privacy Notice version confirmed with the same signature. Absent before Release A. */
  privacyDocumentId?: string | null;
  privacyVersion?: string | null;
  /** The signed-in user who signed, from the portal. Null at sign-up. */
  signerUid?: string | null;
  /** When the signer opened each document before signing. */
  termsOpenedAt?: string | null;
  privacyOpenedAt?: string | null;
};

function nameTokens(value: string) {
  return value
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z\s'-]/g, ' ')
    .split(/[\s'-]+/)
    .filter(Boolean);
}

/**
 * Soft check only: does the signer's typed name carry the first and last name of
 * PharmSmart's superintendent or manager? Null when PharmSmart gave no names, so
 * admin can tell "not checked" from "did not match". Never blocks the acceptance.
 */
export function signerMatchesPharmsmart(
  signerName: string,
  people: Array<{ firstName?: string | null; lastName?: string | null }>,
): boolean | null {
  const known = people
    .map(person => ({ first: nameTokens(person.firstName ?? ''), last: nameTokens(person.lastName ?? '') }))
    .filter(person => person.first.length > 0 && person.last.length > 0);
  if (known.length === 0) return null;
  const signer = new Set(nameTokens(signerName));
  return known.some(person => signer.has(person.first[0]!) && person.last.every(part => signer.has(part)));
}

/**
 * PharmSmart's superintendent and manager names, signed by the server when it builds
 * the welcome page, so the Terms step can run the soft check without trusting the
 * browser and without storing PharmSmart's response.
 */
export type PharmsmartNamesClaims = {
  gphcNumber: string;
  people: Array<{ firstName: string | null; lastName: string | null }>;
  exp: number;
};

const NAMES_TICKET_MS = 24 * 60 * 60 * 1000;

export function issuePharmsmartNamesTicket(
  claims: Omit<PharmsmartNamesClaims, 'exp'>,
  secret: string,
  now = Date.now(),
) {
  const body = Buffer.from(JSON.stringify({ ...claims, kind: 'terms-names', exp: now + NAMES_TICKET_MS })).toString('base64url');
  const signature = createHmac('sha256', secret).update(body).digest('base64url');
  return `${body}.${signature}`;
}

export function readPharmsmartNamesTicket(ticket: string, secret: string, now = Date.now()): PharmsmartNamesClaims | null {
  const [body, signature, extra] = ticket.split('.');
  if (!body || !signature || extra) return null;
  const expected = createHmac('sha256', secret).update(body).digest('base64url');
  const left = Buffer.from(signature);
  const right = Buffer.from(expected);
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<PharmsmartNamesClaims> & { kind?: string };
    if (parsed.kind !== 'terms-names' || typeof parsed.exp !== 'number' || parsed.exp < now) return null;
    if (typeof parsed.gphcNumber !== 'string' || !Array.isArray(parsed.people)) return null;
    return {
      gphcNumber: parsed.gphcNumber,
      people: parsed.people.map(person => ({ firstName: person?.firstName ?? null, lastName: person?.lastName ?? null })),
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}
