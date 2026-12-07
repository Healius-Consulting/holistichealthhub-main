import { useEffect, useId, useRef, useState } from 'react';
import { AlertCircle, DoorClosed, Download, FileArchive } from 'lucide-react';
import {
  describeApiError,
  getExitExportLink,
  getPharmacyExit,
  makeExitExport,
  offboardPharmacy,
  reinstatePharmacy,
  type PharmacyExitView,
} from '../../shared/api';
import { isLocalPortalPreview } from '../../dev/localPortalPreview';
import { formatRequestDate } from './requestFormat';

/**
 * Exit (Partner Terms 6.3). Offboarding closes the branch at once. Admin makes the
 * exit export and sends it on request; 60 days on, the nightly job scrubs its patient
 * records, but only once an export exists. Six years on, the branch itself goes.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

function previewExit(offboardedAt: string, reason: string | null, exportAt: string | null = null): PharmacyExitView {
  return {
    status: 'offboarded',
    stage: exportAt ? 'awaiting_deletion' : 'awaiting_export',
    offboardedAt,
    offboardReason: reason,
    recordsDueAt: new Date(Date.parse(offboardedAt) + 60 * DAY_MS).toISOString(),
    exitExport: exportAt ? { createdAt: exportAt } : null,
  };
}

export function OffboardPharmacyPanel({
  organisationId,
  pharmacyName,
  onCancel,
  onDone,
}: {
  organisationId: string;
  pharmacyName: string;
  onCancel: () => void;
  onDone: (view: PharmacyExitView) => void;
}) {
  const id = useId();
  const [confirmName, setConfirmName] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  useEffect(() => { nameRef.current?.focus(); }, []);
  const squash = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
  const matches = squash(confirmName) === squash(pharmacyName);

  const submit = async () => {
    if (!matches) { setError(`Type ${pharmacyName} to confirm.`); return; }
    setBusy(true);
    setError(null);
    try {
      const view = isLocalPortalPreview
        ? previewExit(new Date().toISOString(), reason.trim() || null)
        : await offboardPharmacy(organisationId, { confirmName: confirmName.trim(), reason: reason.trim() || undefined });
      onDone(view);
    } catch (cause) {
      setError(describeApiError(cause, 'The pharmacy could not be offboarded.'));
      setBusy(false);
    }
  };

  return (
    <section className="admin-request-decline" aria-labelledby={`${id}-title`}>
      <h3 id={`${id}-title`}>Offboard {pharmacyName}</h3>
      <p>
        Use this when the pharmacy leaves Holistic Health Hub. Its staff are signed out and cannot sign in, its eligibility
        link stops taking patients and it leaves the pharmacy finder. Payments already in progress still complete.
      </p>
      <p>
        Make its exit export next. 60 days from today its patient, prescription and order details are deleted for good, once the
        export exists. You can reinstate the pharmacy until then.
      </p>
      <label className="admin-exit__field" htmlFor={`${id}-name`}>
        <span>Type the pharmacy&apos;s name to confirm</span>
        <input
          id={`${id}-name`}
          ref={nameRef}
          className="input"
          value={confirmName}
          autoComplete="off"
          onChange={event => setConfirmName(event.target.value)}
          placeholder={pharmacyName}
        />
      </label>
      <textarea className="input" rows={2} maxLength={500} value={reason} onChange={event => setReason(event.target.value)} aria-label="Reason for offboarding, kept in the audit log" placeholder="Reason, kept in the audit log (optional)" />
      {error ? <p className="admin-activation__error" role="alert">{error}</p> : null}
      <div className="admin-request-decline__actions">
        <button type="button" className="btn btn-sm" disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="button" className="btn btn-sm btn-danger" disabled={busy || !matches} onClick={() => void submit()}>
          {busy ? 'Offboarding…' : 'Offboard Pharmacy'}
        </button>
      </div>
    </section>
  );
}

function stageText(view: PharmacyExitView) {
  const due = formatRequestDate(view.recordsDueAt) || 'its due date';
  switch (view.stage) {
    case 'awaiting_export':
      return `Make the exit export before ${due}. The patient records are deleted on that date only once an export exists.`;
    case 'awaiting_deletion':
      return `The patient records are deleted on ${due}. Send the export to the pharmacy before then if it asks for it.`;
    case 'deletion_blocked':
      return `The records were due for deletion on ${due} but there is no exit export, so they are kept and an alert is raised each night. Make the export now.`;
    case 'records_deleted':
      return `Its patient records were deleted on ${formatRequestDate(view.recordsDeletedAt) || 'an earlier date'}. Payments and fees stay as anonymous totals. Its audit trail, signed Terms and onboarding papers are deleted, and its staff anonymised, on ${formatRequestDate(view.purgeDueAt) || 'the six-year date'}.`;
    case 'branch_purged':
      return `Its audit trail, signed Terms and onboarding papers were deleted and its staff anonymised on ${formatRequestDate(view.purgedAt) || 'an earlier date'}. Only HHH's anonymous finance records are kept.`;
    default:
      return '';
  }
}

export function PharmacyExitCard({
  organisationId,
  pharmacyName,
  initial,
  onReinstated,
  onError,
}: {
  organisationId: string;
  pharmacyName: string;
  /** Set straight after offboarding, so the card needs no fetch. */
  initial?: PharmacyExitView | null;
  onReinstated: () => void;
  /** A warning to show, such as copies missing from the export. */
  onError?: (message: string) => void;
}) {
  const id = useId();
  const [view, setView] = useState<PharmacyExitView | null>(initial ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<null | 'export' | 'download' | 'reinstate'>(null);
  const [confirmReinstate, setConfirmReinstate] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initial) { setView(initial); return; }
    let cancelled = false;
    setLoadError(null);
    if (isLocalPortalPreview) {
      setView(previewExit(new Date(Date.now() - 12 * DAY_MS).toISOString(), 'Closing the branch'));
      return;
    }
    getPharmacyExit(organisationId)
      .then(result => { if (!cancelled) setView(result); })
      .catch(cause => { if (!cancelled) setLoadError(describeApiError(cause, 'The exit details could not be loaded.')); });
    return () => { cancelled = true; };
  }, [initial, organisationId]);

  const run = async (kind: 'export' | 'download' | 'reinstate') => {
    setBusy(kind);
    setError(null);
    try {
      if (kind === 'export') {
        const next = isLocalPortalPreview && view
          ? previewExit(view.offboardedAt ?? new Date().toISOString(), view.offboardReason, new Date().toISOString())
          : await makeExitExport(organisationId);
        setView(next);
        if (next.made?.missingCopies) {
          onError?.(`${next.made.missingCopies} prescription ${next.made.missingCopies === 1 ? 'copy' : 'copies'} could not be read from storage and ${next.made.missingCopies === 1 ? 'is' : 'are'} missing from the export.`);
        }
      } else if (kind === 'download') {
        if (isLocalPortalPreview) { setError('Downloads are not available in the local preview.'); return; }
        const { url } = await getExitExportLink(organisationId);
        window.location.assign(url);
      } else {
        if (!isLocalPortalPreview) await reinstatePharmacy(organisationId);
        onReinstated();
      }
    } catch (cause) {
      setError(describeApiError(cause, kind === 'export'
        ? 'The exit export could not be made.'
        : kind === 'download'
          ? 'The exit export could not be downloaded.'
          : 'The pharmacy could not be reinstated.'));
    } finally {
      setBusy(null);
    }
  };

  if (loadError) return <p className="admin-activation__error" role="alert">{loadError}</p>;
  if (!view) return <p className="admin-exit__loading">Loading exit details…</p>;

  const deleted = view.stage === 'records_deleted' || view.stage === 'branch_purged';
  const blocked = view.stage === 'deletion_blocked';
  return (
    <section className={`admin-activation admin-activation--stopped onb-hold-card admin-exit${blocked ? ' admin-exit--blocked' : ''}`} aria-labelledby={`${id}-title`}>
      <header>
        <span className="admin-activation__icon" aria-hidden="true">{blocked ? <AlertCircle size={18} /> : <DoorClosed size={18} />}</span>
        <span>
          <small>Offboarded {formatRequestDate(view.offboardedAt) || ''}</small>
          <strong id={`${id}-title`}>{view.stage === 'branch_purged' ? 'Finance records only' : deleted ? 'Patient records deleted' : blocked ? 'Deletion waiting for the exit export' : 'Left Holistic Health Hub'}</strong>
        </span>
        {!deleted && !confirmReinstate ? (
          <span className="onb-hold-card__actions">
            <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => setConfirmReinstate(true)}>Reinstate</button>
          </span>
        ) : null}
      </header>
      <p className="admin-activation__body">{stageText(view)}</p>
      {view.offboardReason ? <p className="admin-activation__body"><strong>Reason:</strong> {view.offboardReason}</p> : null}
      {!deleted ? (
        <div className="admin-exit__export">
          <span>
            <FileArchive size={16} aria-hidden="true" />
            {view.exitExport
              ? `Exit export made ${formatRequestDate(view.exitExport.createdAt) || ''}. It holds patient details: send it only to the pharmacy, securely.`
              : 'No exit export yet.'}
          </span>
          <span className="onb-hold-card__actions">
            {view.exitExport ? (
              <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => void run('download')}>
                <Download size={13} aria-hidden="true" /> {busy === 'download' ? 'Preparing…' : 'Download'}
              </button>
            ) : null}
            <button type="button" className={`btn btn-sm${view.exitExport ? '' : ' btn-primary'}`} disabled={busy !== null} onClick={() => void run('export')}>
              {busy === 'export' ? 'Making the export…' : view.exitExport ? 'Make It Again' : 'Make Exit Export'}
            </button>
          </span>
        </div>
      ) : null}
      {confirmReinstate ? (
        <div className="admin-exit__confirm">
          <p>
            Reinstate {pharmacyName}? It comes back suspended, with its records as they were. The exit export is deleted. Lift the
            suspension when it should take patients again.
          </p>
          <div className="admin-request-decline__actions">
            <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => setConfirmReinstate(false)}>Cancel</button>
            <button type="button" className="btn btn-sm btn-primary" disabled={busy !== null} onClick={() => void run('reinstate')}>
              {busy === 'reinstate' ? 'Reinstating…' : 'Reinstate Pharmacy'}
            </button>
          </div>
        </div>
      ) : null}
      {error ? <p className="admin-activation__error" role="alert">{error}</p> : null}
    </section>
  );
}
