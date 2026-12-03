import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { PdfPreview } from '../../components/PdfPreview';
import { isLocalPortalPreview } from '../../dev/localPortalPreview';
import {
  describeApiError,
  discardPartnerTermsDraft,
  getAdminPartnerTerms,
  openAdminPartnerTerms,
  publishPartnerTerms,
  setPartnerTermsEnabled,
  uploadPartnerTerms,
  withdrawPartnerTerms,
  type PartnerTermsAdminView,
  type PartnerTermsDocumentKind,
  type PartnerTermsDocumentView,
  type PartnerTermsPharmacyStatus,
} from '../../shared/api';

/**
 * HHH admin: the Partner Terms and the Privacy Notice for pharmacy users, as uploaded
 * PDFs signed together at the login gate. For each: upload a version (a draft you can
 * preview and download), discard a draft to replace it under the same version name,
 * publish it to make it current. Switch the gate on once both are published.
 * A new published version of either brings the gate back for every pharmacy.
 */

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');

const STATUS_LABEL: Record<PartnerTermsPharmacyStatus['status'], string> = {
  signed: 'Signed',
  open: 'Open now',
  viewed: 'Seen, not signed',
  not_seen: 'Not seen yet',
};

const KINDS: Array<{ kind: PartnerTermsDocumentKind; title: string; short: string }> = [
  { kind: 'PARTNER_TERMS', title: 'Partner Terms', short: 'Partner Terms' },
  { kind: 'PRIVACY_NOTICE', title: 'Privacy Notice for pharmacy users', short: 'Privacy Notice' },
];

const LOCAL_VIEW: PartnerTermsAdminView = {
  settings: { enabled: false, currentDocumentId: null, currentPrivacyDocumentId: null },
  currentDocumentId: null,
  currentPrivacyDocumentId: null,
  documents: [],
  pharmacies: [],
};

function docState(document: PartnerTermsDocumentView, currentId: string | null) {
  if (document.withdrawnAt) return { label: document.publishedAt ? 'Withdrawn' : 'Discarded', tone: 'is-muted' };
  if (document.id === currentId) return { label: 'Current', tone: 'is-green' };
  if (document.publishedAt) return { label: 'Replaced', tone: 'is-muted' };
  return { label: 'Draft', tone: 'is-amber' };
}

type Act = (label: string, work: () => Promise<PartnerTermsAdminView>, done: string) => Promise<boolean>;

export function PartnerTermsPanel() {
  const [view, setView] = useState<PartnerTermsAdminView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmingEnable, setConfirmingEnable] = useState(false);

  const load = useCallback(() => {
    setError(null);
    if (isLocalPortalPreview) { setView(LOCAL_VIEW); return; }
    getAdminPartnerTerms().then(setView).catch(cause => setError(describeApiError(cause, 'The Partner Terms could not be loaded.')));
  }, []);
  useEffect(() => { load(); }, [load]);

  const act: Act = async (label, work, done) => {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      setView(await work());
      setNotice(done);
      setConfirmingEnable(false);
      return true;
    } catch (cause) {
      setError(describeApiError(cause, 'That did not work. Try again.'));
      return false;
    } finally {
      setBusy(null);
    }
  };

  if (!view) return error ? <><p className="wpa-banner is-red" role="alert">{error}</p><button type="button" className="btn btn-sm" onClick={load}>Try again</button></> : <p className="wpa-muted">Loading…</p>;

  const current = view.documents.find(document => document.id === view.currentDocumentId) ?? null;
  const currentPrivacy = view.documents.find(document => document.id === view.currentPrivacyDocumentId) ?? null;
  const both = Boolean(current && currentPrivacy);
  const prompted = view.pharmacies.length;
  const signed = view.pharmacies.filter(row => row.status === 'signed').length;

  return (
    <div className="onb-settings__panel terms-admin">
      {notice ? <p className="wpa-banner is-green" role="status">{notice}</p> : null}
      {error ? <p className="wpa-banner is-red" role="alert">{error}</p> : null}

      <section className="terms-admin__switch">
        <div>
          <strong>Ask pharmacies to sign the Partner Terms and Privacy Notice</strong>
          <p>
            {view.settings.enabled
              ? `On. New pharmacies sign ${current ? `Partner Terms ${current.version}` : 'the current Partner Terms'} and confirm ${currentPrivacy ? `Privacy Notice ${currentPrivacy.version}` : 'the current Privacy Notice'} before their Curaleaf application goes. Every activated pharmacy is held at a login gate, with no way round it, until someone at the branch signs.`
              : 'Off. Sign-up has no Terms step, the Curaleaf form goes to Curaleaf straight away, and nobody is asked to sign.'}
          </p>
          {!both ? <p className="wpa-field__hint">Publish a Partner Terms version and a Privacy Notice version below before switching this on.</p> : null}
        </div>
        <label className={`terms-admin__toggle${view.settings.enabled ? ' is-on' : ''}`}>
          <input
            type="checkbox"
            role="switch"
            checked={view.settings.enabled}
            disabled={busy !== null || (!both && !view.settings.enabled)}
            onChange={event => {
              if (event.target.checked) setConfirmingEnable(true);
              else void act('switch', () => setPartnerTermsEnabled(false), 'Switched off. Nobody is asked to sign until you switch it on again.');
            }}
          />
          <span aria-hidden="true" />
          <span className="sr-only">Ask pharmacies to sign the Partner Terms and Privacy Notice</span>
        </label>
      </section>
      {confirmingEnable ? (
        <div className="wpa-banner is-amber terms-admin__confirm" role="alert">
          <span>
            Switch the gate on? New pharmacies will sign Partner Terms {current?.version} and confirm Privacy Notice {currentPrivacy?.version} at sign-up,
            and {prompted || 'every'} activated pharmac{prompted === 1 ? 'y is' : 'ies are'} locked out of the portal at their next login until someone there signs.
          </span>
          <span className="wpa-inline">
            <button type="button" className="btn btn-sm" onClick={() => setConfirmingEnable(false)} disabled={busy !== null}>Cancel</button>
            <button type="button" className="btn btn-sm btn-primary" onClick={() => void act('switch', () => setPartnerTermsEnabled(true), 'Switched on. Pharmacies are held at the gate until they sign.')} disabled={busy !== null}>{busy === 'switch' ? 'Switching on…' : 'Yes, switch on'}</button>
          </span>
        </div>
      ) : null}

      {KINDS.map(({ kind, title, short }) => (
        <DocumentKindSection
          key={kind}
          kind={kind}
          title={title}
          short={short}
          view={view}
          busy={busy}
          act={act}
          setError={setError}
          prompted={prompted}
        />
      ))}

      {both ? (
        <section>
          <h4>Pharmacies for Partner Terms {current!.version} and Privacy Notice {currentPrivacy!.version}</h4>
          <p className="onb-settings__when">{signed} of {prompted} signed. A pharmacy that has seen the gate and not signed after 7 days gets one reminder email; a pharmacy that has not logged in is never emailed.</p>
          {view.pharmacies.length ? (
            <table className="terms-admin__table">
              <thead><tr><th>Pharmacy</th><th>Status</th><th>Details</th></tr></thead>
              <tbody>
                {view.pharmacies.map(row => (
                  <tr key={row.organisationId}>
                    <td>{row.name}{row.test ? <small>Test pharmacy</small> : null}</td>
                    <td><span className={`wpa-pill ${row.status === 'signed' ? 'is-green' : row.status === 'not_seen' ? 'is-muted' : 'is-amber'}`}>{STATUS_LABEL[row.status]}</span></td>
                    <td>
                      {row.signedAt ? <small>{row.signerName}, {day(row.signedAt)}{row.termsVersion ? ` · Terms ${row.termsVersion}` : ''}{row.privacyVersion ? ` · Privacy ${row.privacyVersion}` : ''}</small> : null}
                      {row.holderName ? <small>{row.holderName} has it open</small> : null}
                      {!row.signedAt && row.firstViewedAt ? <small>First seen {day(row.firstViewedAt)}</small> : null}
                      {row.reminderSentAt ? <small>Reminder sent {day(row.reminderSentAt)}</small> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="wpa-muted">No activated pharmacies yet.</p>}
        </section>
      ) : null}
    </div>
  );
}

function DocumentKindSection({ kind, title, short, view, busy, act, setError, prompted }: {
  kind: PartnerTermsDocumentKind;
  title: string;
  short: string;
  view: PartnerTermsAdminView;
  busy: string | null;
  act: Act;
  setError: (message: string | null) => void;
  prompted: number;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [version, setVersion] = useState('');
  const [confirming, setConfirming] = useState<{ kind: 'publish' | 'withdraw' | 'discard'; id: string } | null>(null);
  const [preview, setPreview] = useState<{ id: string; url: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const currentId = kind === 'PRIVACY_NOTICE' ? view.currentPrivacyDocumentId : view.currentDocumentId;
  const documents = view.documents.filter(document => (document.kind ?? 'PARTNER_TERMS') === kind);
  const busyKey = (label: string) => `${kind}:${label}`;

  const upload = () => {
    if (!file) { setError(`Choose the ${short} PDF.`); return; }
    if (!version.trim()) { setError('Name the version, for example v1.0.'); return; }
    void act(busyKey('upload'), () => uploadPartnerTerms(file, version.trim(), kind), `${short} ${version.trim()} uploaded as a draft. Preview it, then publish it when it is final.`).then(ok => {
      if (!ok) return;
      setFile(null);
      setVersion('');
      if (fileInput.current) fileInput.current.value = '';
    });
  };

  const showPreview = async (id: string) => {
    if (preview?.id === id) { setPreview(null); return; }
    try {
      setPreview({ id, url: await openAdminPartnerTerms(id) });
    } catch (cause) {
      setError(describeApiError(cause, 'The PDF could not be opened.'));
    }
  };

  const download = async (document: PartnerTermsDocumentView) => {
    try {
      const url = await openAdminPartnerTerms(document.id);
      const link = window.document.createElement('a');
      link.href = url;
      link.download = document.filename;
      link.click();
    } catch (cause) {
      setError(describeApiError(cause, 'The PDF could not be downloaded.'));
    }
  };

  const finish = (label: string, work: () => Promise<PartnerTermsAdminView>, done: string) => {
    void act(busyKey(label), work, done).then(ok => { if (ok) setConfirming(null); });
  };

  return (
    <section className="terms-admin__kind">
      <h4>{title}</h4>
      <div className="terms-admin__upload">
        <p className="onb-settings__when">
          Upload a new version: a PDF, up to 10 MB. It is saved as a draft, and nothing changes for pharmacies until you publish it.
          To change a draft, download it, edit it, discard the draft and upload the new file under the same version name.
        </p>
        <div className="terms-admin__upload-row">
          <label className="wpa-field">
            <span className="wpa-field__label">Version name</span>
            <input className="input" value={version} maxLength={60} placeholder="v1.0" onChange={event => setVersion(event.target.value)} />
          </label>
          <label className="wpa-field">
            <span className="wpa-field__label">PDF</span>
            <input ref={fileInput} className="input" type="file" accept="application/pdf,.pdf" onChange={event => setFile(event.target.files?.[0] ?? null)} />
          </label>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null} onClick={upload}>
            <Upload size={13} aria-hidden="true" /> {busy === busyKey('upload') ? 'Uploading…' : 'Upload draft'}
          </button>
        </div>
      </div>

      {documents.length === 0 ? <p className="wpa-muted">No {short} versions uploaded yet.</p> : (
        <ul className="terms-admin__versions">
          {documents.map(document => {
            const state = docState(document, currentId);
            return (
              <li key={document.id}>
                <div className="terms-admin__version">
                  <span>
                    <strong>{document.version}</strong> <span className={`wpa-pill ${state.tone}`}>{state.label}</span>
                    <small>{document.filename} · uploaded {day(document.uploadedAt)}{document.publishedAt ? ` · published ${day(document.publishedAt)}` : ''}{document.withdrawnAt ? ` · withdrawn ${day(document.withdrawnAt)}` : ''}</small>
                  </span>
                  <span className="wpa-inline">
                    <button type="button" className="btn btn-sm" onClick={() => void showPreview(document.id)}>{preview?.id === document.id ? 'Hide preview' : 'Preview'}</button>
                    <button type="button" className="btn btn-sm" onClick={() => void download(document)}><Download size={13} aria-hidden="true" /> Download</button>
                    {!document.publishedAt && !document.withdrawnAt ? <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => setConfirming({ kind: 'discard', id: document.id })}>Discard</button> : null}
                    {!document.publishedAt && !document.withdrawnAt ? <button type="button" className="btn btn-sm btn-primary" disabled={busy !== null} onClick={() => setConfirming({ kind: 'publish', id: document.id })}>Publish</button> : null}
                    {document.id === currentId && !document.signed ? <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => setConfirming({ kind: 'withdraw', id: document.id })}>Withdraw</button> : null}
                  </span>
                </div>
                {confirming?.id === document.id && confirming.kind === 'publish' ? (
                  <div className="wpa-banner is-amber terms-admin__confirm" role="alert">
                    <span>
                      Publish {short} {document.version}? It becomes the current version
                      {view.settings.enabled ? `, and ${prompted || 'every'} activated pharmac${prompted === 1 ? 'y is' : 'ies are'} held at the login gate until someone there signs again` : '. Pharmacies are asked to sign once you switch the gate on'}.
                      Once someone signs it, it can no longer be withdrawn.
                    </span>
                    <span className="wpa-inline">
                      <button type="button" className="btn btn-sm" onClick={() => setConfirming(null)} disabled={busy !== null}>Cancel</button>
                      <button type="button" className="btn btn-sm btn-primary" onClick={() => finish('publish', () => publishPartnerTerms(document.id), `${short} ${document.version} published.`)} disabled={busy !== null}>{busy === busyKey('publish') ? 'Publishing…' : 'Yes, publish'}</button>
                    </span>
                  </div>
                ) : null}
                {confirming?.id === document.id && confirming.kind === 'discard' ? (
                  <div className="wpa-banner is-amber terms-admin__confirm" role="alert">
                    <span>Discard the {short} {document.version} draft? It was never published, so nothing changes for pharmacies. You can then upload a corrected file as {document.version}.</span>
                    <span className="wpa-inline">
                      <button type="button" className="btn btn-sm" onClick={() => setConfirming(null)} disabled={busy !== null}>Cancel</button>
                      <button type="button" className="btn btn-sm btn-danger" onClick={() => finish('discard', () => discardPartnerTermsDraft(document.id), `${short} ${document.version} draft discarded. Upload the corrected file when it is ready.`)} disabled={busy !== null}>{busy === busyKey('discard') ? 'Discarding…' : 'Yes, discard'}</button>
                    </span>
                  </div>
                ) : null}
                {confirming?.id === document.id && confirming.kind === 'withdraw' ? (
                  <div className="wpa-banner is-amber terms-admin__confirm" role="alert">
                    <span>Withdraw {short} {document.version}? Nobody has signed it yet. The previous published version, if any, becomes current again.</span>
                    <span className="wpa-inline">
                      <button type="button" className="btn btn-sm" onClick={() => setConfirming(null)} disabled={busy !== null}>Cancel</button>
                      <button type="button" className="btn btn-sm btn-danger" onClick={() => finish('withdraw', () => withdrawPartnerTerms(document.id), `${short} ${document.version} withdrawn.`)} disabled={busy !== null}>{busy === busyKey('withdraw') ? 'Withdrawing…' : 'Yes, withdraw'}</button>
                    </span>
                  </div>
                ) : null}
                {preview?.id === document.id ? <div className="terms-admin__preview"><PdfPreview href={preview.url} /></div> : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
