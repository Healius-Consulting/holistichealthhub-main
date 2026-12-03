import { useEffect, useRef, useState } from 'react';
import { Check, FileText, KeyRound } from 'lucide-react';
import {
  describeApiError,
  liftPharmacySuspension,
  suspendPharmacy,
  openPharmacyOnboardingFile,
  type PharmacyOnboardingRequestView,
} from '../../shared/api';
import { isLocalPortalPreview } from '../../dev/localPortalPreview';
import { CBPM_NOT_REQUIRED, cbpmDeclarationSummary, formatRequestDate } from './requestFormat';

/**
 * Every pharmacy is created as soon as its Curaleaf form arrives. The one step
 * left to activate it is entering the PHAR code and API key Curaleaf send HHH.
 */

type FileKind = 'filled-form' | 'licence' | 'cbpm-declaration';

function Step({ done, title, detail, children }: { done: boolean; title: string; detail: string; children?: React.ReactNode }) {
  return (
    <li className={done ? 'is-done' : 'is-next'}>
      <span className="admin-activation__mark" aria-hidden="true">{done ? <Check size={13} strokeWidth={3} /> : null}</span>
      <span className="admin-activation__text">
        <strong>{title}</strong>
        <small>{detail}</small>
      </span>
      {children ? <span className="admin-activation__step-actions">{children}</span> : null}
    </li>
  );
}

export function ActivationChecklist({
  pharmacyName,
  request,
  worldpaySubmittedAt,
  curaleafEnvironment,
  curaleafCode,
  onEnterCredentials,
}: {
  pharmacyName: string;
  request: PharmacyOnboardingRequestView | null;
  worldpaySubmittedAt: string | null;
  curaleafEnvironment: 'test' | 'production' | null;
  curaleafCode: string | null;
  onEnterCredentials: () => void;
}) {
  const onTest = Boolean(curaleafCode) && curaleafEnvironment !== 'production';
  const [preview, setPreview] = useState<{ url: string; kind: FileKind } | null>(null);
  const [busy, setBusy] = useState<FileKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const previewRef = useRef<string | null>(null);

  useEffect(() => {
    setPreview(null);
    setError(null);
    if (previewRef.current) URL.revokeObjectURL(previewRef.current);
    previewRef.current = null;
  }, [request?.id]);
  useEffect(() => () => { if (previewRef.current) URL.revokeObjectURL(previewRef.current); }, []);

  const showFile = async (kind: FileKind) => {
    if (!request) return;
    if (preview?.kind === kind) { setPreview(null); return; }
    if (isLocalPortalPreview) { setError('Files open on the live portal only.'); return; }
    setBusy(kind);
    setError(null);
    try {
      const url = await openPharmacyOnboardingFile(request.id, kind);
      if (previewRef.current) URL.revokeObjectURL(previewRef.current);
      previewRef.current = url;
      setPreview({ url, kind });
    } catch (cause) {
      setError(describeApiError(cause, 'The file could not be opened.'));
    } finally {
      setBusy(null);
    }
  };

  const licenceIsPdf = request?.licenceFilename.toLowerCase().endsWith('.pdf') ?? false;
  const declaration = request ? cbpmDeclarationSummary(request) : null;

  return (
    <section className="admin-activation" aria-labelledby="admin-activation-title">
      <header>
        <span className="admin-activation__icon" aria-hidden="true"><KeyRound size={18} /></span>
        <span>
          <small>One step to activate</small>
          <strong id="admin-activation-title">Waiting on Curaleaf for {pharmacyName}</strong>
        </span>
        <button type="button" className="btn btn-primary btn-sm" onClick={onEnterCredentials}>{onTest ? 'Add live credentials' : 'Enter PHAR code and API key'}</button>
      </header>
      <ol>
        <Step
          done={Boolean(request)}
          title="Curaleaf account form"
          detail={request ? `Received ${formatRequestDate(request.createdAt)} · signed by ${request.signatureName}` : 'Added by HHH, no form on file'}
        >
          {request ? (
            <>
              <button type="button" className="btn btn-sm" aria-pressed={preview?.kind === 'filled-form'} disabled={busy !== null} onClick={() => void showFile('filled-form')}>
                <FileText size={13} /> {preview?.kind === 'filled-form' ? 'Hide form' : 'View form'}
              </button>
              {request.licenceFilename ? (
                <button type="button" className="btn btn-sm" aria-pressed={preview?.kind === 'licence'} disabled={busy !== null} onClick={() => void showFile('licence')}>
                  <FileText size={13} /> {preview?.kind === 'licence' ? 'Hide licence' : 'Licence'}
                </button>
              ) : null}
            </>
          ) : null}
        </Step>
        {request ? (
          // Nothing waits on it: made with the form since December 2026, not needed before.
          <Step done title="CBPM declaration" detail={declaration ?? CBPM_NOT_REQUIRED}>
            {declaration ? (
              <button type="button" className="btn btn-sm" aria-pressed={preview?.kind === 'cbpm-declaration'} disabled={busy !== null} onClick={() => void showFile('cbpm-declaration')}>
                <FileText size={13} /> {preview?.kind === 'cbpm-declaration' ? 'Hide declaration' : 'View'}
              </button>
            ) : null}
          </Step>
        ) : null}
        <Step
          done={Boolean(worldpaySubmittedAt)}
          title="Worldpay form"
          detail={worldpaySubmittedAt ? `Sent ${formatRequestDate(worldpaySubmittedAt)} · emailed as a PDF, not stored` : 'Not sent yet. Card payments wait for it, activation does not.'}
        />
        <Step
          done={false}
          title="Live PHAR code and API key"
          detail={onTest
            ? `Connected to Curaleaf's test estate (${curaleafCode}). Test credentials do not activate a pharmacy: enter the live ones Curaleaf send.`
            : 'Curaleaf send these to Shaylen once they approve the account. Saving live credentials takes the pharmacy live and opens ordering and payments; its eligibility link is already on.'}
        />
      </ol>
      {error ? <p className="admin-activation__error" role="alert">{error}</p> : null}
      {preview && (preview.kind !== 'licence' || licenceIsPdf) ? (
        <iframe className="admin-request-preview" title={preview.kind === 'licence' ? 'Controlled drugs licence' : preview.kind === 'cbpm-declaration' ? 'Signed CBPM declaration' : 'Filled Curaleaf account form'} src={preview.url} />
      ) : null}
      {preview?.kind === 'licence' && !licenceIsPdf ? <img className="admin-request-preview" alt="Controlled drugs licence" src={preview.url} /> : null}
    </section>
  );
}

/**
 * Suspend stops a live pharmacy using the platform until HHH lifts it: staff are
 * signed out and refused, the eligibility link stops taking patients and the
 * pharmacy leaves the finder. Records are kept and payments in flight still settle.
 */
export function SuspendPharmacyPanel({
  organisationId,
  pharmacyName,
  suspended,
  onCancel,
  onDone,
}: {
  organisationId: string;
  pharmacyName: string;
  suspended: boolean;
  onCancel: () => void;
  onDone: (status: 'paused' | 'live' | 'onboarding') => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { reasonRef.current?.focus(); }, []);

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      if (suspended) {
        const result = isLocalPortalPreview ? { status: 'live' as const } : await liftPharmacySuspension(organisationId);
        onDone(result.status);
      } else {
        if (!isLocalPortalPreview) await suspendPharmacy(organisationId, reason.trim() || undefined);
        onDone('paused');
      }
    } catch (cause) {
      setError(describeApiError(cause, suspended ? 'The suspension could not be lifted.' : 'The pharmacy could not be suspended.'));
      setBusy(false);
    }
  };

  return (
    <section className="admin-request-decline" aria-labelledby="admin-suspend-title">
      <h3 id="admin-suspend-title">{suspended ? `Lift the suspension on ${pharmacyName}` : `Suspend ${pharmacyName}`}</h3>
      {suspended ? (
        <p>
          Staff can sign in again and the eligibility link takes patients again. The pharmacy goes back to live if its live
          Curaleaf credentials are still saved, otherwise it waits for them.
        </p>
      ) : (
        <>
          <p>
            Its staff are signed out and cannot sign in, its eligibility link stops taking patients and it leaves the pharmacy
            finder. Its records are kept and payments already in progress still complete. You can lift this at any time.
          </p>
          <textarea ref={reasonRef} className="input" rows={2} value={reason} onChange={event => setReason(event.target.value)} aria-label="Reason for suspending, kept in the audit log" placeholder="Reason, kept in the audit log (optional)" />
        </>
      )}
      {error ? <p className="admin-activation__error" role="alert">{error}</p> : null}
      <div className="admin-request-decline__actions">
        <button type="button" className="btn btn-sm" disabled={busy} onClick={onCancel}>Cancel</button>
        <button type="button" className={`btn btn-sm ${suspended ? 'btn-primary' : 'btn-danger'}`} disabled={busy} onClick={() => void submit()}>
          {busy ? (suspended ? 'Lifting…' : 'Suspending…') : (suspended ? 'Lift suspension' : 'Suspend pharmacy')}
        </button>
      </div>
    </section>
  );
}
