import { useEffect, useState } from 'react';
import { useApp } from '../context/AppContext';
import { useAuth } from '../auth/useAuth';
import PharmacyAccountStatus from '../components/PharmacyAccountStatus';
import GoLiveChecklist from '../components/GoLiveChecklist';
import { PartnerTermsForm } from '../auth/PartnerTermsForm';
import { WorldpayApplicationForm } from '../worldpay/WorldpayApplicationForm';
import { acceptBranchPartnerTerms, getBranchOnboardingDocuments, getPartnerTermsHistory, openBranchOnboardingDocument, openPharmacyPartnerTerms, openSignedPartnerTerms, type BranchOnboardingDocument, type BranchOnboardingDocumentKind, type SignedPartnerTerms } from '../shared/api';
import { isLocalPortalPreview } from '../dev/localPortalPreview';
import { formatOnboardingDate, pharmacyAccountState } from '../onboarding/branchOnboarding';
import { useBranchOnboarding } from '../onboarding/useBranchOnboarding';

/**
 * The pharmacy's Onboarding page: its account status, then the one onboarding list (the
 * go-live checklist), then its signed Terms and documents.
 */
export default function PharmacyOnboarding() {
  const { state, dispatch } = useApp();
  const { state: authState } = useAuth();
  const organisation = state.organisations.find(org => org.id === state.currentOrganisationId) ?? state.organisations[0];
  const pharmacyStaff = state.staffSession?.role === 'pharmacy';
  const { view, error, update } = useBranchOnboarding(organisation?.id, pharmacyStaff);
  const [termsOpen, setTermsOpen] = useState(false);
  // The Terms were opened on the way to the Worldpay form: only then does the form follow them.
  const [worldpayAfterTerms, setWorldpayAfterTerms] = useState(false);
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
  const staff = authState.staff;
  // Demo mode refuses every write, and the forms here are the real account's.
  const formsBlocked = state.demoMode || !pharmacyStaff || !view;
  // Worldpay is optional and never opens by itself. The server refuses it until the
  // Partner Terms are in, so a branch without them signs those first, then goes on to it.
  const openWorldpay = () => {
    if (view?.termsAccepted) { setWorldpayOpen(true); return; }
    setWorldpayAfterTerms(true);
    setTermsOpen(true);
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

      <section className="card pharmacy-onboarding__checklist" aria-labelledby="pharmacy-onboarding-checklist-title">
        <header>
          <h2 id="pharmacy-onboarding-checklist-title">Go-Live Checklist</h2>
          <p>What is done, what we are waiting on, and what you can do next. Tick your items as you do them; some tick themselves. Nothing on the platform waits on this list.</p>
        </header>
        {error ? <p className="pharmacy-onboarding__error" role="alert">{error}</p> : null}
        {state.demoMode ? <p className="pharmacy-onboarding__note">You are in demo mode. Return to live to send the Partner Terms or the Worldpay form.</p> : null}
        <GoLiveChecklist key={checklistVersion} onOpenWorldpayForm={formsBlocked ? undefined : openWorldpay} />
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
            <button type="button" className="btn btn-primary btn-sm" disabled={formsBlocked} onClick={() => { setWorldpayAfterTerms(false); setTermsOpen(true); }}>Read and Sign</button>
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
        intro={`Sign${view?.currentTerms ? ` version ${view.currentTerms.version} of` : ''} the Partner Terms, and confirm the Privacy Notice, for your pharmacy.${worldpayAfterTerms ? ' The Worldpay form opens straight after.' : ''}`}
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
        onClose={() => { setTermsOpen(false); setWorldpayAfterTerms(false); }}
        onAccepted={() => {
          setTermsOpen(false);
          update({ termsAccepted: true, termsAcceptedAt: new Date().toISOString() });
          setChecklistVersion(version => version + 1);
          setHistoryVersion(version => version + 1);
          // On to Worldpay only when the pharmacy asked for it; signing the Terms alone opens nothing.
          if (worldpayAfterTerms) setWorldpayOpen(true);
          setWorldpayAfterTerms(false);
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
            setChecklistVersion(version => version + 1);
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
