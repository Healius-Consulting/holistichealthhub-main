import { randomUUID } from 'node:crypto';
import { HttpError } from '../../domain/common/errors.js';
import { normaliseGphcNumber } from '../../domain/identity/pharmsmart-sso.js';
import {
  compactGphcNumber,
  londonCalendarDate,
  type PharmacyOnboardingFields,
  type PharmacyOnboardingRequestRecord,
} from '../../domain/pharmacy-onboarding/request.js';
import type { SqlPharmacyOnboardingRepository } from '../../repositories/sql/pharmacy-onboarding.sql.js';
import { emailAliasDomain } from '../notifications/email-catalog.js';
import { CBPM_DECLARATION } from '../../domain/pharmacy-onboarding/cbpm-declaration.js';
import { fillCbpmDeclaration } from './fill-cbpm-declaration.js';
import { fillCuraleafAccountForm } from './fill-curaleaf-form.js';
import { licenceContentType, licenceStorageName, safeDownloadName } from './licence-file.js';

type FileStore = {
  saveObject(storagePath: string, bytes: Buffer, contentType: string): Promise<void>;
  deleteFile(storagePath: string): Promise<void>;
};

export const ALREADY_RECEIVED_MESSAGE = 'We already have the Curaleaf account form for this pharmacy. There is nothing more to send: we will email the pharmacy when its account is ready to use.';

/**
 * A new form for a GPhC whose application is on hold. Same heading and footer as the hold
 * page, but not the reason: this form is public, so whoever types the GPhC number may not
 * be the pharmacy. The pharmacy sees its reason on the hold page and in the Hold email.
 */
export function onHoldMessage() {
  return `Your application is on hold. We have kept it and will be in touch about what happens next, so you do not need to apply again. Questions? Email onboarding@${emailAliasDomain()}`;
}

export type SubmitPharmacyOnboardingInput = {
  fields: PharmacyOnboardingFields;
  licence?: { filename: string; declaredType: string | null; bytes: Buffer } | null;
  now?: Date;
};

/** The two PDFs made on submit. Replaceable in tests. */
export type OnboardingPdfMakers = {
  curaleafForm: typeof fillCuraleafAccountForm;
  cbpmDeclaration: typeof fillCbpmDeclaration;
};

const PDF_MAKERS: OnboardingPdfMakers = { curaleafForm: fillCuraleafAccountForm, cbpmDeclaration: fillCbpmDeclaration };

export async function submitPharmacyOnboardingRequest(
  repo: Pick<SqlPharmacyOnboardingRepository, 'listOrganisationGphcNumbers' | 'findByIdempotencyKey' | 'findOpenByGphc' | 'insert'>,
  files: FileStore,
  input: SubmitPharmacyOnboardingInput,
  pdfs: OnboardingPdfMakers = PDF_MAKERS,
): Promise<PharmacyOnboardingRequestRecord> {
  const gphcNumber = compactGphcNumber(input.fields.gphcNumber);
  if (!gphcNumber) {
    throw new HttpError(400, 'Enter the GPhC number.', 'INVALID_INPUT');
  }
  const fields = { ...input.fields, gphcNumber };
  // The router's schema requires both; checked again here so no path stores a form without them.
  const signerPosition = typeof fields.signerPosition === 'string' ? fields.signerPosition.trim() : '';
  if (!signerPosition || signerPosition.length > 80) {
    throw new HttpError(400, 'Enter your position at the pharmacy (up to 80 characters).', 'INVALID_INPUT', [{ path: 'signerPosition', message: 'Required' }]);
  }
  if (fields.cbpmDeclaration !== true) {
    throw new HttpError(400, 'Tick the CBPM declaration to make it.', 'INVALID_INPUT', [{ path: 'cbpmDeclaration', message: 'Required' }]);
  }
  const existing = await repo.findByIdempotencyKey(fields.idempotencyKey);
  if (existing) return existing;

  const organisations = await repo.listOrganisationGphcNumbers();
  const onPlatform = organisations.find(organisation => normaliseGphcNumber(organisation.gphcNumber) === gphcNumber);
  if (onPlatform?.status === 'LIVE') {
    throw new HttpError(409, 'This pharmacy is already on Holistic Health Hub. Sign in with the pharmacy account.', 'GPHC_ALREADY_ON_PLATFORM');
  }
  // A branch whose onboarding is on hold: it has been told why, and applying again changes nothing.
  if (onPlatform?.status === 'ON_HOLD') {
    throw new HttpError(409, onHoldMessage(), 'ONBOARDING_ON_HOLD');
  }
  // An activated pharmacy still waiting on Curaleaf: a second form is a repeat.
  if (onPlatform) {
    throw new HttpError(409, ALREADY_RECEIVED_MESSAGE, 'ONBOARDING_ALREADY_RECEIVED');
  }
  const open = await repo.findOpenByGphc(gphcNumber);
  if (open && open.idempotencyKey !== fields.idempotencyKey) {
    if (open.status === 'ON_HOLD') throw new HttpError(409, onHoldMessage(), 'ONBOARDING_ON_HOLD');
    throw new HttpError(409, ALREADY_RECEIVED_MESSAGE, 'ONBOARDING_ALREADY_RECEIVED');
  }
  // One open request per GPhC (above). A group may apply for several branches from the same inbox.

  const licence = input.licence && input.licence.bytes.length > 0 ? input.licence : null;
  const contentType = licence ? licenceContentType(licence.bytes, licence.declaredType) : null;
  const now = input.now ?? new Date();
  const id = randomUUID();
  const licenceStoragePath = contentType ? `pharmacy-onboarding/${id}/${licenceStorageName(contentType)}` : '';
  const filledFormStoragePath = `pharmacy-onboarding/${id}/curaleaf-account.pdf`;
  const cbpmDeclarationPath = `pharmacy-onboarding/${id}/cbpm-declaration.pdf`;
  const signedOn = londonCalendarDate(now);
  // Both PDFs are made before anything is stored: if either fails, nothing is kept or sent.
  const pdf = await pdfs.curaleafForm(fields, now);
  const declaration = await pdfs.cbpmDeclaration({
    signerName: fields.pharmacistName.trim(),
    registeredCompanyName: fields.registeredCompanyName.trim(),
    signerPosition,
    declaredAt: now,
  });
  const saved: string[] = [];
  const removeSaved = async () => {
    for (const path of saved) await files.deleteFile(path);
  };
  try {
    if (licence && contentType) {
      await files.saveObject(licenceStoragePath, licence.bytes, contentType);
      saved.push(licenceStoragePath);
    }
    await files.saveObject(filledFormStoragePath, pdf, 'application/pdf');
    saved.push(filledFormStoragePath);
    await files.saveObject(cbpmDeclarationPath, declaration, 'application/pdf');
    saved.push(cbpmDeclarationPath);
  } catch (error) {
    await removeSaved();
    throw error;
  }

  const record: PharmacyOnboardingRequestRecord = {
    id,
    status: 'PENDING',
    pharmacistName: fields.pharmacistName,
    pharmacyName: fields.pharmacyName,
    registeredCompanyName: fields.registeredCompanyName,
    invoiceAddress: fields.invoiceAddress,
    deliveryAddress: fields.deliveryAddress,
    gphcNumber,
    pharmacyEmail: fields.pharmacyEmail,
    accountsEmail: fields.accountsEmail,
    pharmacyPhone: fields.pharmacyPhone,
    accountsPhone: fields.accountsPhone,
    faxNumber: fields.faxNumber?.trim() || null,
    signatureName: fields.pharmacistName.trim(),
    signedOn,
    licenceStoragePath,
    licenceContentType: contentType ?? '',
    licenceFilename: licence && contentType ? safeDownloadName(licence.filename, licenceStorageName(contentType)) : '',
    filledFormStoragePath,
    signerPosition,
    cbpmDeclarationRevision: CBPM_DECLARATION.revision,
    cbpmDeclaredAt: now.toISOString(),
    cbpmDeclarationPath,
    organisationId: null,
    holdReason: null,
    heldAt: null,
    decidedAt: null,
    decidedByUid: null,
    idempotencyKey: fields.idempotencyKey,
    createdAt: now.toISOString(),
  };

  try {
    await repo.insert({
      id: record.id,
      pharmacistName: record.pharmacistName,
      pharmacyName: record.pharmacyName,
      registeredCompanyName: record.registeredCompanyName,
      invoiceAddress: record.invoiceAddress,
      deliveryAddress: record.deliveryAddress,
      gphcNumber: record.gphcNumber,
      pharmacyEmail: record.pharmacyEmail,
      accountsEmail: record.accountsEmail,
      pharmacyPhone: record.pharmacyPhone,
      accountsPhone: record.accountsPhone,
      faxNumber: record.faxNumber,
      signatureName: record.signatureName,
      signedOn: record.signedOn,
      licenceStoragePath: record.licenceStoragePath,
      licenceContentType: record.licenceContentType,
      licenceFilename: record.licenceFilename,
      filledFormStoragePath: record.filledFormStoragePath,
      signerPosition: record.signerPosition,
      cbpmDeclarationRevision: record.cbpmDeclarationRevision,
      cbpmDeclaredAt: record.cbpmDeclaredAt,
      cbpmDeclarationPath: record.cbpmDeclarationPath,
      idempotencyKey: record.idempotencyKey,
    });
  } catch (error) {
    await removeSaved();
    throw error;
  }
  return record;
}
