import { useEffect, useState } from 'react';
import { Check, Clock3, ExternalLink } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { useAuth } from '../auth/useAuth';
import PharmacyAccountStatus from '../components/PharmacyAccountStatus';
import GoLiveChecklist from '../components/GoLiveChecklist';
import { useDemoMode } from '../components/useDemoMode';
import { PartnerTermsForm } from '../auth/PartnerTermsForm';
import { WorldpayApplicationForm } from '../worldpay/WorldpayApplicationForm';
import { PORTAL_ONBOARDING_QUEUE_UTM, pharmsmartOnboardingBookingUrl } from '../auth/pharmsmart-login';
import { acceptBranchPartnerTerms, getBranchOnboardingDocuments, getPartnerTermsHistory, openBranchOnboardingDocument, openPharmacyPartnerTerms, openSignedPartnerTerms, type BranchOnboardingDocument, type BranchOnboardingDocumentKind, type SignedPartnerTerms } from '../shared/api';
import { isLocalPortalPreview } from '../dev/localPortalPreview';
import { formatOnboardingDate, onboardingQueueItems, pharmacyAccountState, type OnboardingQueueItem } from '../onboarding/branchOnboarding';
import { useBranchOnboarding } from '../onboarding/useBranchOnboarding';

/** The pharmacy's Onboarding page: its account status, then the onboarding queue. */
export default function PharmacyOnboarding() {
  const { state, dispatch } = useApp();
  const { state: authState } = useAuth();
  const demo = useDemoMode();
  const organisation = state.organisations.find(org => org.id === state.currentOrganisationId) ?? state.organisations[0];
  const pharmacyStaff = state.staffSession?.role === 'pharmacy';
  const { view, error, update } = useBranchOnboarding(organisation?.id, pharmacyStaff);
  const [termsOpen, setTermsOpen] = useState(false);
  const [worldpayOpen, setWorldpayOpen] = useState(false);
  // Sending the Terms or the Worldpay form changes the checklist's own ticks, so it reloads.
  const [checklistVersion, setChecklistVersion] = useState(0);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [signedTerms, setSignedTerms] = useState<SignedPartnerTerms[]>([]);
  useEffect(() => {
    if (!pharmacyStaff || isLocalPortalPreview) return;
    let active = true;
    void getPartnerTermsHistory().then(result => { if (active) setSignedTerms(result.signed); }).catch(() => undefined);
    return () => { active = false; };
  }, [pharmacyStaff, historyVersion]);
  // The Curaleaf account form and CBPM declaration this branch signed.
  const [documents, setDocuments] = useState<BranchOnboardingDocument[]>([]);
  useEffect(() => {
    if (!pharmacyStaff || isLocalPortalPreview) return;
    let active = true;
    void getBranchOnboardingDocuments().then(result => { if (active) setDocuments(result.documents); }).catch(() => undefined);
    return () => { active = false; };
  }, [pharmacyStaff]);
  const openDocument = async (kind: BranchOnboardingDocumentKind) => {
    try {
      window.open(await openBranchOnboardingDocument(kind), '_blank', 'noopener');
    } catch {
      dispatch({ type: 'ADD_TOAST', toastType: 'error', message: 'The document could not be opened. Try again.' });
    }
  };
  const openSigned = async (id: string) => {
    try {
      window.open(await openSignedPartnerTerms(id), '_blank', 'noopener');
    } catch {
      dispatch({ type: 'ADD_TOAST', toastType: 'error', message: 'The signed copy could not be opened. Try again.' });
    }
  };

  if (!organisation) return null;
  const live = view?.live ?? organisation.status === 'live';
  const accountState = live ? null : pharmacyAccountState(organisation.status);
  const items = onboardingQueueItems({
    live,
    termsAccepted: view?.termsAccepted ?? false,
    worldpaySubmittedAt: view?.worldpaySubmittedAt ?? null,
    worldpayConnected: organisation.worldpay.status === 'connected',
    demoActive: state.demoMode,
  });
  const staff = authState.staff;
  const bookingUrl = pharmsmartOnboardingBookingUrl(
    { firstName: staff?.name ?? null, lastName: null, email: staff?.email ?? null },
    { utm: PORTAL_ONBOARDING_QUEUE_UTM },
  );
  // Demo mode refuses every write, and the forms here are the real account's.
  const formsBlocked = state.demoMode || !pharmacyStaff || !view;

  const act = (item: OnboardingQueueItem) => {
    const kind = item.action?.kind;
    if (kind === 'terms') setTermsOpen(true);
    if (kind === 'worldpay') setWorldpayOpen(true);
    if (kind === 'demo') demo.turnOn();
  };

  const renderAction = (item: OnboardingQueueItem) => {
    if (!item.action) return item.status ? <span className="pharmacy-onboarding__status">{item.status}</span> : null;
    if (item.action.kind === 'book') {
      return (
        <a className="btn btn-sm" href={bookingUrl} target="_blank" rel="noopener noreferrer">
          {item.action.label} <ExternalLink size={13} aria-hidden="true" />
        </a>
      );
    }
    const isForm = item.action.kind === 'terms' || item.action.kind === 'worldpay';
    const disabled = (isForm && formsBlocked) || (item.action.kind === 'demo' && !demo.available);
    return (
      <button type="button" className="btn btn-primary btn-sm" disabled={disabled} onClick={() => act(item)}>
        {item.action.label}
      </button>
    );
  };

  return (
    <div className="page-body pharmacy-onboarding" data-tour="onboarding">
      {accountState ? (
        <PharmacyAccountStatus state={accountState}>
          {accountState === 'being_set_up'
            ? <button type="button" className="btn btn-sm" onClick={() => dispatch({ type: 'SET_SCREEN', screen: 'patients' })}>Open Patients</button>
            : null}
        </PharmacyAccountStatus>
      ) : null}

      <section className="card pharmacy-onboarding__queue" aria-labelledby="pharmacy-onboarding-queue-title">
        <header>
          <h2 id="pharmacy-onboarding-queue-title">Onboarding</h2>
          <p>What is done, what we are waiting on, and what you can do next.</p>
        </header>
        {error ? <p className="pharmacy-onboarding__error" role="alert">{error}</p> : null}
        {state.demoMode ? <p className="pharmacy-onboarding__note">You are in demo mode. Return to live to send the Partner Terms or the Worldpay form.</p> : null}
        <ol className="pharmacy-onboarding__items">
          {items.map(item => (
            <li key={item.id} className={`pharmacy-onboarding__item is-${item.state}`} data-item={item.id}>
              <span className="pharmacy-onboarding__mark" aria-hidden="true">
                {item.state === 'done' ? <Check size={13} strokeWidth={3} /> : item.state === 'waiting' ? <Clock3 size={13} /> : null}
              </span>
              <span className="pharmacy-onboarding__text">
                <strong>{item.title}</strong>
                <small>{item.detail}</small>
              </span>
              <span className="pharmacy-onboarding__action">{renderAction(item)}</span>
            </li>
          ))}
        </ol>
      </section>

      <section className="card pharmacy-onboarding__checklist" aria-labelledby="pharmacy-onboarding-checklist-title">
        <header>
          <h2 id="pharmacy-onboarding-checklist-title">Go-Live Checklist</h2>
          <p>Tick what your pharmacy has done. Nothing on the platform waits on this list.</p>
        </header>
        <GoLiveChecklist
          key={checklistVersion}
          onOpenWorldpayForm={formsBlocked ? undefined : () => (view?.termsAccepted ? setWorldpayOpen(true) : setTermsOpen(true))}
        />
      </section>

      {view?.termsRequired || signedTerms.length ? (
        <section className="card pharmacy-onboarding__terms" aria-labelledby="pharmacy-onboarding-terms-title">
          <header>
            <h2 id="pharmacy-onboarding-terms-title">Partner Terms and Privacy Notice</h2>
            <p>{view?.termsRequired && !view.termsAccepted
              ? `Partner Terms ${view.currentTerms?.version ?? ''}${view.currentPrivacy ? ` and Privacy Notice ${view.currentPrivacy.version}` : ''} are waiting to be signed by the superintendent pharmacist or someone authorised to sign for the company.`
              : 'The versions your pharmacy has signed. Each signed copy includes a signature page recording both.'}</p>
          </header>
          {view?.termsRequired && !view.termsAccepted ? (
            <button type="button" className="btn btn-primary btn-sm" disabled={formsBlocked} onClick={() => setTermsOpen(true)}>Read and Sign</button>
          ) : null}
          {signedTerms.length ? (
            <ul className="pharmacy-onboarding__signed">
              {signedTerms.map(row => (
                <li key={row.id}>
                  <span><strong>Partner Terms {row.version}{row.privacyVersion ? ` · Privacy Notice ${row.privacyVersion}` : ''}</strong><small>Signed by {row.signerName}, {formatOnboardingDate(row.signedAt)}</small></span>
                  {row.hasCopy ? <button type="button" className="btn btn-sm" onClick={() => void openSigned(row.id)}>Download Signed Copy</button> : <small>Signed copy being prepared</small>}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {documents.length ? (
        <section className="card pharmacy-onboarding__terms pharmacy-onboarding__documents" aria-labelledby="pharmacy-onboarding-documents-title">
          <header>
            <h2 id="pharmacy-onboarding-documents-title">Documents</h2>
            <p>What your pharmacy signed with its Curaleaf account application.</p>
          </header>
          <ul className="pharmacy-onboarding__signed">
            {documents.map(item => (
              <li key={item.kind}>
                <span>
                  <strong>{item.title}</strong>
                  <small>{documentDetail(item)}</small>
                </span>
                {item.available ? <button type="button" className="btn btn-sm" onClick={() => void openDocument(item.kind)}>View</button> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <PartnerTermsForm
        open={termsOpen}
        request={{ id: organisation.id, pharmacyName: organisation.name, registeredCompanyName: view?.registeredCompanyName ?? organisation.tradingName }}
        signer={{ name: staff?.name ?? '', email: staff?.email ?? '' }}
        intro={`Sign${view?.currentTerms ? ` version ${view.currentTerms.version} of` : ''} the Partner Terms, and confirm the Privacy Notice, for your pharmacy. The Worldpay form opens straight after.`}
        documents={{
          termsVersion: view?.currentTerms?.version ?? null,
          privacyVersion: view?.currentPrivacy?.version ?? null,
          open: kind => openPharmacyPartnerTerms(kind),
        }}
        acceptNote="Accepting signs both for the pharmacy. A signed copy is emailed to you."
        send={async input => {
          if (isLocalPortalPreview) return;
          await acceptBranchPartnerTerms(input);
        }}
        onClose={() => setTermsOpen(false)}
        onAccepted={() => {
          setTermsOpen(false);
          update({ termsAccepted: true, termsAcceptedAt: new Date().toISOString() });
          setChecklistVersion(version => version + 1);
          setHistoryVersion(version => version + 1);
          // Straight on to Worldpay, which the pharmacy can close to do later.
          setWorldpayOpen(true);
        }}
      />
      <WorldpayApplicationForm
        open={worldpayOpen}
        owner={{ kind: 'branch' }}
        onClose={() => {
          setWorldpayOpen(false);
          setChecklistVersion(version => version + 1);
        }}
        onChanged={change => {
          if (change.status && change.status !== 'DRAFT') {
            update({ worldpaySubmittedAt: new Date().toISOString() });
            dispatch({ type: 'ADD_TOAST', message: 'Worldpay application sent. Worldpay will contact you about the next steps.', toastType: 'success' });
          }
        }}
      />
    </div>
  );
}

function documentDetail(item: BranchOnboardingDocument) {
  if (item.kind === 'cbpm-declaration') {
    if (!item.available) return 'Not required: your application was made before December 2026.';
    const parts = ['Declared', formatOnboardingDate(item.declaredAt), item.revision ? `(${item.revision})` : ''];
    return parts.filter(Boolean).join(' ');
  }
  return item.signedOn ? `Signed ${formatOnboardingDate(item.signedOn)}` : 'Signed with your application';
}
