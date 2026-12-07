import { useCallback, useEffect, useState } from 'react';
import { Mail, Phone, PhoneCall, ShieldCheck } from 'lucide-react';
import {
  describeApiError,
  getIntakeContactLog,
  logPatientContact,
  logScrCheck,
  type IntakeContactLog as ContactLogView,
  type PatientContactChannel,
  type PatientContactDirection,
  type PatientContactEntry,
  type PatientContactInput,
  type PatientContactOutcome,
  type ScrCheckEntry,
  type ScrCheckOutcome,
} from '../../shared/api';
import { isLocalPortalPreview } from '../../dev/localPortalPreview';
import { formatUkDateTime } from '../../utils/ukDates';
import { RecordCard } from './RecordParts';
import '../../styles/intake-contact-log.css';

/**
 * Release B (brief v5). On an enquiry: the calls and emails HHH staff have had with the
 * patient (Partner Terms 5.3), and the Summary Care Record checks made for the pharmacy
 * (2.3). Both are logs only: no clinical detail, nothing from the record itself.
 */

export const CONTACT_NOTE_MAX = 500;

export const CONTACT_OUTCOME_LABEL: Record<PatientContactOutcome, string> = {
  REACHED: 'Spoke to the Patient',
  NO_ANSWER: 'No Answer',
  VOICEMAIL: 'Left a Voicemail',
  EMAIL_SENT: 'Email Sent',
  REPLY_RECEIVED: 'Reply Received',
  WRONG_DETAILS: 'Wrong Number or Address',
};

const OUTCOMES_FOR: Record<PatientContactChannel, PatientContactOutcome[]> = {
  PHONE: ['REACHED', 'NO_ANSWER', 'VOICEMAIL', 'WRONG_DETAILS'],
  EMAIL: ['EMAIL_SENT', 'REPLY_RECEIVED', 'WRONG_DETAILS'],
};

export const SCR_OUTCOME_LABEL: Record<ScrCheckOutcome, string> = {
  VIEWED: 'Record Viewed',
  NO_RECORD_FOUND: 'No Record Found',
  PERMISSION_DECLINED: 'Patient declined permission; not viewed',
};

/** Follow-up statuses that mean HHH tried to reach the patient: the attempt is logged with them. */
export const REVIEW_STATUSES_NEEDING_CONTACT = new Set(['attempted', 'unable_to_contact']);

/** A datetime-local value (browser time) for now, to the minute. */
function localNow() {
  const now = new Date();
  now.setSeconds(0, 0);
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function toIso(local: string) {
  const time = new Date(local);
  return Number.isNaN(time.getTime()) ? undefined : time.toISOString();
}

export type ContactDraft = {
  channel: PatientContactChannel;
  direction: PatientContactDirection;
  outcome: PatientContactOutcome | '';
  note: string;
  occurredAt: string;
};

export function emptyContactDraft(): ContactDraft {
  return { channel: 'PHONE', direction: 'OUTBOUND', outcome: '', note: '', occurredAt: localNow() };
}

/** The draft as the server takes it, or a sentence saying what is missing. */
export function contactDraftInput(draft: ContactDraft): PatientContactInput | string {
  if (!draft.outcome) return 'Choose what happened on the call or email.';
  if (draft.note.trim().length > CONTACT_NOTE_MAX) return `Keep the note to ${CONTACT_NOTE_MAX} characters.`;
  const occurredAt = toIso(draft.occurredAt);
  if (!occurredAt) return 'Enter when it happened.';
  if (Date.parse(occurredAt) > Date.now() + 60_000) return 'The time cannot be in the future.';
  return { channel: draft.channel, direction: draft.direction, outcome: draft.outcome, note: draft.note.trim(), occurredAt };
}

export function ContactFields({ draft, onChange, idPrefix }: { draft: ContactDraft; onChange: (draft: ContactDraft) => void; idPrefix: string }) {
  const set = (patch: Partial<ContactDraft>) => onChange({ ...draft, ...patch });
  const setChannel = (channel: PatientContactChannel) => set({ channel, outcome: OUTCOMES_FOR[channel].includes(draft.outcome as PatientContactOutcome) ? draft.outcome : '' });
  const setOutcome = (outcome: PatientContactOutcome | '') => set({
    outcome,
    ...(outcome === 'EMAIL_SENT' ? { direction: 'OUTBOUND' as const } : outcome === 'REPLY_RECEIVED' ? { direction: 'INBOUND' as const } : {}),
  });
  return (
    <div className="intake-contact__fields">
      <label htmlFor={`${idPrefix}-channel`}>How
        <select id={`${idPrefix}-channel`} className="input" value={draft.channel} onChange={event => setChannel(event.target.value as PatientContactChannel)}>
          <option value="PHONE">Phone Call</option>
          <option value="EMAIL">Email</option>
        </select>
      </label>
      <label htmlFor={`${idPrefix}-direction`}>Who started it
        <select id={`${idPrefix}-direction`} className="input" value={draft.direction} onChange={event => set({ direction: event.target.value as PatientContactDirection })}>
          <option value="OUTBOUND">HHH Contacted the Patient</option>
          <option value="INBOUND">The Patient Contacted HHH</option>
        </select>
      </label>
      <label htmlFor={`${idPrefix}-outcome`}>What happened
        <select id={`${idPrefix}-outcome`} className="input" value={draft.outcome} onChange={event => setOutcome(event.target.value as PatientContactOutcome | '')} required>
          <option value="">Choose…</option>
          {OUTCOMES_FOR[draft.channel].map(outcome => <option key={outcome} value={outcome}>{CONTACT_OUTCOME_LABEL[outcome]}</option>)}
        </select>
      </label>
      <label htmlFor={`${idPrefix}-when`}>When
        <input id={`${idPrefix}-when`} className="input" type="datetime-local" value={draft.occurredAt} max={localNow()} onChange={event => set({ occurredAt: event.target.value })} required />
      </label>
      <label htmlFor={`${idPrefix}-note`} className="is-wide"><span>Note <em>Optional</em></span>
        <textarea id={`${idPrefix}-note`} className="input" rows={2} maxLength={CONTACT_NOTE_MAX} value={draft.note} onChange={event => set({ note: event.target.value })} />
        <small>No clinical detail: say what was arranged, not what the patient said about their health. {draft.note.length}/{CONTACT_NOTE_MAX}</small>
      </label>
    </div>
  );
}

type Entry =
  | { kind: 'contact'; at: string; item: PatientContactEntry }
  | { kind: 'scr'; at: string; item: ScrCheckEntry };

function entries(log: ContactLogView): Entry[] {
  return [
    ...log.contacts.map(item => ({ kind: 'contact' as const, at: item.occurredAt, item })),
    ...log.scrChecks.map(item => ({ kind: 'scr' as const, at: item.accessedAt ?? item.permissionGivenAt ?? item.createdAt, item })),
  ].sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
}

const when = (value: string | null) => formatUkDateTime(value, 'Not recorded');

function EntryRow({ entry }: { entry: Entry }) {
  if (entry.kind === 'contact') {
    const { item } = entry;
    const Icon = item.channel === 'EMAIL' ? Mail : Phone;
    return (
      <li className="intake-contact__entry">
        <span className="intake-contact__icon" aria-hidden="true"><Icon size={13} /></span>
        <span>
          <strong>{CONTACT_OUTCOME_LABEL[item.outcome]}</strong>
          <small>{item.channel === 'EMAIL' ? 'Email' : 'Phone'}, {item.direction === 'INBOUND' ? 'from the patient' : 'to the patient'} · {when(item.occurredAt)} · {item.staffName}</small>
          {item.note ? <p>{item.note}</p> : null}
        </span>
      </li>
    );
  }
  const { item } = entry;
  return (
    <li className="intake-contact__entry is-scr">
      <span className="intake-contact__icon" aria-hidden="true"><ShieldCheck size={13} /></span>
      <span>
        <strong>Summary Care Record: {SCR_OUTCOME_LABEL[item.outcome]}</strong>
        <small>
          ODS {item.odsCode} · {item.permissionGivenAt ? `permission ${when(item.permissionGivenAt)}` : 'no permission'}
          {item.accessedAt ? ` · checked ${when(item.accessedAt)}` : ''} · {item.accessedByName}
        </small>
      </span>
    </li>
  );
}

type ScrDraft = { outcome: ScrCheckOutcome | ''; permissionGivenAt: string; accessedAt: string };
const emptyScrDraft = (): ScrDraft => ({ outcome: '', permissionGivenAt: localNow(), accessedAt: localNow() });

function scrDraftInput(draft: ScrDraft) {
  if (!draft.outcome) return 'Choose the outcome of the check.';
  if (draft.outcome === 'PERMISSION_DECLINED') return { outcome: draft.outcome, permissionGivenAt: null, accessedAt: null };
  const permissionGivenAt = toIso(draft.permissionGivenAt);
  const accessedAt = toIso(draft.accessedAt);
  if (!permissionGivenAt || !accessedAt) return 'Enter when permission was given and when the record was checked.';
  if (Date.parse(accessedAt) < Date.parse(permissionGivenAt)) return 'The record can only be checked after the patient gave permission.';
  if (Math.max(Date.parse(accessedAt), Date.parse(permissionGivenAt)) > Date.now() + 60_000) return 'Times cannot be in the future.';
  return { outcome: draft.outcome, permissionGivenAt, accessedAt };
}

const previewLog = (pharmacyName: string | null): ContactLogView => ({
  organisation: pharmacyName ? { id: 'preview-pharmacy', name: pharmacyName, odsCode: 'FA123' } : null,
  contacts: [],
  scrChecks: [],
});

export function IntakeContactLog({ caseId, pharmacyName, refreshKey, onToast }: {
  caseId: string;
  /** The assigned pharmacy, for the preview and the empty state. */
  pharmacyName: string | null;
  /** Bumped by the parent when it logs a contact itself (a follow-up status change). */
  refreshKey: number;
  onToast: (message: string) => void;
}) {
  const [log, setLog] = useState<ContactLogView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<'contact' | 'scr' | null>(null);
  const [contact, setContact] = useState<ContactDraft>(emptyContactDraft);
  const [scr, setScr] = useState<ScrDraft>(emptyScrDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (isLocalPortalPreview) { setLog(current => current ?? previewLog(pharmacyName)); return; }
    try {
      setLog(await getIntakeContactLog(caseId));
      setLoadError(null);
    } catch (cause) {
      setLoadError(describeApiError(cause, 'The contact history could not be loaded.'));
    }
  }, [caseId, pharmacyName]);

  useEffect(() => { setLog(null); setMode(null); setError(null); }, [caseId]);
  useEffect(() => { void load(); }, [load, refreshKey]);

  const open = (next: 'contact' | 'scr') => {
    setMode(next);
    setError(null);
    if (next === 'contact') setContact(emptyContactDraft());
    else setScr(emptyScrDraft());
  };

  const save = async () => {
    const input = mode === 'contact' ? contactDraftInput(contact) : scrDraftInput(scr);
    if (typeof input === 'string') { setError(input); return; }
    setBusy(true);
    setError(null);
    try {
      if (isLocalPortalPreview) {
        const now = new Date().toISOString();
        setLog(current => {
          const base = current ?? previewLog(pharmacyName);
          return mode === 'contact'
            ? { ...base, contacts: [{ ...(input as PatientContactInput), id: `preview-${now}`, organisationId: null, eligibilitySubmissionId: caseId, note: (input as PatientContactInput).note || null, staffUid: 'preview', staffName: 'You', occurredAt: (input as PatientContactInput).occurredAt ?? now, createdAt: now }, ...base.contacts] }
            : { ...base, scrChecks: [{ id: `preview-${now}`, organisationId: 'preview-pharmacy', eligibilitySubmissionId: caseId, odsCode: base.organisation?.odsCode ?? 'FA123', accessedByUid: 'preview', accessedByName: 'You', permissionGivenAt: null, accessedAt: null, ...(input as { outcome: ScrCheckOutcome }), createdAt: now }, ...base.scrChecks] };
        });
      } else if (mode === 'contact') {
        await logPatientContact(caseId, input as PatientContactInput);
        await load();
      } else {
        await logScrCheck(caseId, input as { outcome: ScrCheckOutcome; permissionGivenAt: string | null; accessedAt: string | null });
        await load();
      }
      onToast(mode === 'contact' ? 'Contact logged.' : 'Summary Care Record check logged.');
      setMode(null);
    } catch (cause) {
      setError(describeApiError(cause, 'This could not be saved.'));
    } finally {
      setBusy(false);
    }
  };

  const organisation = log?.organisation ?? null;
  const scrBlocked = !organisation
    ? 'Send this enquiry to a pharmacy first. The check is made, and logged, under that pharmacy\'s ODS code.'
    : !organisation.odsCode
      ? `${organisation.name} has no ODS code yet. Add it in the pharmacy's details first.`
      : null;
  const list = log ? entries(log) : [];

  return (
    <RecordCard icon={PhoneCall} title="Calls, Emails and Records Checks" subtitle="HHH staff only. The pharmacy gets these logs on request.">
      {loadError ? <p className="admin-intake-note" role="alert">{loadError}</p> : null}
      {log === null && !loadError ? <p className="admin-intake-note">Loading…</p> : null}
      {log && !list.length ? <p className="admin-intake-note">No calls, emails or records checks logged yet.</p> : null}
      {list.length ? <ol className="intake-contact__list">{list.map(entry => <EntryRow key={`${entry.kind}-${entry.item.id}`} entry={entry} />)}</ol> : null}

      {mode === 'contact' ? (
        <div className="intake-contact__form">
          <ContactFields draft={contact} onChange={setContact} idPrefix="intake-contact-add" />
          {error ? <p className="admin-field-error" role="alert">{error}</p> : null}
          <div className="admin-intake-actions">
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setMode(null)}>Cancel</button>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void save()}>Log Contact</button>
          </div>
        </div>
      ) : mode === 'scr' ? (
        <div className="intake-contact__form">
          <p className="admin-intake-note">
            Checked under {organisation?.name}&rsquo;s ODS code <strong>{organisation?.odsCode}</strong>. Log only that the check was made: nothing from the record goes here.
          </p>
          <div className="intake-contact__fields">
            <label htmlFor="intake-scr-outcome">Outcome
              <select id="intake-scr-outcome" className="input" value={scr.outcome} onChange={event => setScr(current => ({ ...current, outcome: event.target.value as ScrCheckOutcome | '' }))} required>
                <option value="">Choose…</option>
                {(Object.keys(SCR_OUTCOME_LABEL) as ScrCheckOutcome[]).map(outcome => <option key={outcome} value={outcome}>{SCR_OUTCOME_LABEL[outcome]}</option>)}
              </select>
            </label>
            {scr.outcome === 'PERMISSION_DECLINED' ? null : (
              <>
                <label htmlFor="intake-scr-permission">Patient gave permission
                  <input id="intake-scr-permission" className="input" type="datetime-local" value={scr.permissionGivenAt} max={localNow()} onChange={event => setScr(current => ({ ...current, permissionGivenAt: event.target.value }))} required />
                </label>
                <label htmlFor="intake-scr-accessed">Record checked
                  <input id="intake-scr-accessed" className="input" type="datetime-local" value={scr.accessedAt} max={localNow()} onChange={event => setScr(current => ({ ...current, accessedAt: event.target.value }))} required />
                </label>
              </>
            )}
          </div>
          {error ? <p className="admin-field-error" role="alert">{error}</p> : null}
          <div className="admin-intake-actions">
            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setMode(null)}>Cancel</button>
            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void save()}>Log Records Check</button>
          </div>
        </div>
      ) : log ? (
        <div className="admin-intake-review__footer">
          <p className="admin-intake-note">{scrBlocked ?? 'Log each call or email with the patient, and each Summary Care Record check.'}</p>
          <div className="admin-intake-actions">
            <button type="button" className="btn btn-sm" onClick={() => open('contact')}>Add Contact</button>
            <button type="button" className="btn btn-sm" disabled={Boolean(scrBlocked)} onClick={() => open('scr')}>Log Records Check</button>
          </div>
        </div>
      ) : null}
    </RecordCard>
  );
}
