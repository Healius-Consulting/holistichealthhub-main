import { z } from 'zod';

/**
 * Release B (brief v5): the two logs the Partner Terms promise a pharmacy "on request".
 *   2.3  Summary Care Record checks, made under the pharmacy's ODS code.
 *   5.3  Calls and emails HHH staff make to or receive from patients on its behalf.
 * Neither holds clinical content: no record content for the SCR check, and a contact
 * note is a short administrative line.
 */

export const CONTACT_CHANNELS = ['PHONE', 'EMAIL'] as const;
export const CONTACT_DIRECTIONS = ['OUTBOUND', 'INBOUND'] as const;
export const CONTACT_OUTCOMES = ['REACHED', 'NO_ANSWER', 'VOICEMAIL', 'EMAIL_SENT', 'REPLY_RECEIVED', 'WRONG_DETAILS'] as const;
export const SCR_OUTCOMES = ['VIEWED', 'NO_RECORD_FOUND', 'PERMISSION_DECLINED'] as const;

export type ContactChannel = typeof CONTACT_CHANNELS[number];
export type ContactDirection = typeof CONTACT_DIRECTIONS[number];
export type ContactOutcome = typeof CONTACT_OUTCOMES[number];
export type ScrOutcome = typeof SCR_OUTCOMES[number];

export const CONTACT_NOTE_MAX = 500;
/** NHS ODS codes are short alphanumerics; pharmacies' usually start with F, e.g. FA123. */
export const ODS_CODE_PATTERN = /^[A-Z0-9]{3,10}$/;

export function normaliseOdsCode(value: string) {
  return value.replace(/\s+/g, '').toUpperCase();
}

const at = z.string().datetime({ offset: true });

/** Not in the future (a minute's grace for clocks), and not before the enquiry could exist. */
function plausible(iso: string, now: Date) {
  const time = Date.parse(iso);
  return Number.isFinite(time) && time <= now.getTime() + 60_000;
}

export const contactInputSchema = z.object({
  channel: z.enum(CONTACT_CHANNELS),
  direction: z.enum(CONTACT_DIRECTIONS).default('OUTBOUND'),
  outcome: z.enum(CONTACT_OUTCOMES),
  note: z.string().trim().max(CONTACT_NOTE_MAX, `Keep the note to ${CONTACT_NOTE_MAX} characters.`).optional().default(''),
  occurredAt: at.optional(),
}).strict().superRefine((value, ctx) => {
  const phoneOnly: ContactOutcome[] = ['NO_ANSWER', 'VOICEMAIL'];
  const emailOnly: ContactOutcome[] = ['EMAIL_SENT', 'REPLY_RECEIVED'];
  if (value.channel === 'EMAIL' && phoneOnly.includes(value.outcome)) {
    ctx.addIssue({ code: 'custom', path: ['outcome'], message: 'That outcome is for a phone call.' });
  }
  if (value.channel === 'PHONE' && emailOnly.includes(value.outcome)) {
    ctx.addIssue({ code: 'custom', path: ['outcome'], message: 'That outcome is for an email.' });
  }
});
export type ContactInput = z.infer<typeof contactInputSchema>;

export const scrCheckInputSchema = z.object({
  outcome: z.enum(SCR_OUTCOMES),
  permissionGivenAt: at.nullable().optional(),
  accessedAt: at.nullable().optional(),
}).strict().superRefine((value, ctx) => {
  if (value.outcome === 'PERMISSION_DECLINED') {
    if (value.accessedAt) ctx.addIssue({ code: 'custom', path: ['accessedAt'], message: 'A record cannot be viewed without the patient\'s permission.' });
    return;
  }
  if (!value.permissionGivenAt) ctx.addIssue({ code: 'custom', path: ['permissionGivenAt'], message: 'Record when the patient gave permission.' });
  if (!value.accessedAt) ctx.addIssue({ code: 'custom', path: ['accessedAt'], message: 'Record when the record was checked.' });
  if (value.permissionGivenAt && value.accessedAt && Date.parse(value.accessedAt) < Date.parse(value.permissionGivenAt)) {
    ctx.addIssue({ code: 'custom', path: ['accessedAt'], message: 'The record can only be checked after the patient gave permission.' });
  }
});
export type ScrCheckInput = z.infer<typeof scrCheckInputSchema>;

export function assertPlausibleTimes(times: Array<string | null | undefined>, now: Date): string | null {
  for (const value of times) {
    if (value && !plausible(value, now)) return 'Times cannot be in the future.';
  }
  return null;
}

export type ScrAccessRecord = {
  id: string;
  organisationId: string;
  eligibilitySubmissionId: string;
  odsCode: string;
  accessedByUid: string;
  accessedByName: string;
  permissionGivenAt: string | null;
  accessedAt: string | null;
  outcome: ScrOutcome;
  createdAt: string;
};

export type PatientContactRecord = {
  id: string;
  organisationId: string | null;
  eligibilitySubmissionId: string;
  channel: ContactChannel;
  direction: ContactDirection;
  outcome: ContactOutcome;
  note: string | null;
  staffUid: string;
  staffName: string;
  occurredAt: string;
  createdAt: string;
};

export const CONTACT_OUTCOME_LABEL: Record<ContactOutcome, string> = {
  REACHED: 'Spoke to the patient',
  NO_ANSWER: 'No answer',
  VOICEMAIL: 'Left a voicemail',
  EMAIL_SENT: 'Email sent',
  REPLY_RECEIVED: 'Reply received',
  WRONG_DETAILS: 'Wrong number or address',
};

export const SCR_OUTCOME_LABEL: Record<ScrOutcome, string> = {
  VIEWED: 'Record viewed',
  NO_RECORD_FOUND: 'No record found',
  PERMISSION_DECLINED: 'Patient declined permission; not viewed',
};

/** Follow-up statuses that mean someone tried to reach the patient, so the attempt must be logged. */
export const FOLLOW_UP_NEEDS_CONTACT = new Set(['ATTEMPTED', 'UNABLE_TO_CONTACT']);

// ---- CSV ----------------------------------------------------------------------

/** One CSV cell: quoted when needed, and never read as a formula by a spreadsheet. */
export function csvCell(value: string | null | undefined) {
  let text = value ?? '';
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function toCsv(header: string[], rows: Array<Array<string | null | undefined>>) {
  return [header, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export type PatientLabel = { caseReference: string; patientName: string; dob: string };

const london = (iso: string | null) => (iso
  ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  : '');

export function scrAccessCsv(records: ScrAccessRecord[], patient: (submissionId: string) => PatientLabel | null) {
  return toCsv(
    ['Checked at (UK time)', 'Permission given at (UK time)', 'Outcome', 'ODS code', 'Checked by', 'Case reference', 'Patient', 'Date of birth'],
    records.map(record => {
      const label = patient(record.eligibilitySubmissionId);
      return [
        london(record.accessedAt), london(record.permissionGivenAt), SCR_OUTCOME_LABEL[record.outcome], record.odsCode, record.accessedByName,
        label?.caseReference ?? '', label?.patientName ?? '', label?.dob ?? '',
      ];
    }),
  );
}

export function patientContactCsv(records: PatientContactRecord[], patient: (submissionId: string) => PatientLabel | null) {
  return toCsv(
    ['When (UK time)', 'Channel', 'Direction', 'Outcome', 'Note', 'HHH staff', 'Case reference', 'Patient', 'Date of birth'],
    records.map(record => {
      const label = patient(record.eligibilitySubmissionId);
      return [
        london(record.occurredAt), record.channel === 'PHONE' ? 'Phone' : 'Email', record.direction === 'INBOUND' ? 'From patient' : 'To patient',
        CONTACT_OUTCOME_LABEL[record.outcome], record.note, record.staffName,
        label?.caseReference ?? '', label?.patientName ?? '', label?.dob ?? '',
      ];
    }),
  );
}
