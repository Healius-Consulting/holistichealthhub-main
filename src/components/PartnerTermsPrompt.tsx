import { useCallback, useEffect, useRef, useState } from 'react';
import { FileSignature, LogOut } from 'lucide-react';
import { useAuth } from '../auth/useAuth';
import { PartnerTermsForm } from '../auth/PartnerTermsForm';
import { useApp } from '../context/AppContext';
import { isLocalPortalPreview } from '../dev/localPortalPreview';
import {
  acceptBranchPartnerTerms,
  ApiRequestError,
  getBranchOnboarding,
  getPortalSession,
  holdPartnerTermsGate,
  openPharmacyPartnerTerms,
  releasePartnerTermsGate,
} from '../shared/api';
import { GoLiveChecklistPrompt } from './GoLiveChecklist';
import '../styles/partner-terms-prompt.css';

/**
 * The Partner Terms login gate (brief v5, 2.1). When HHH has published a Partner Terms
 * or Privacy Notice version this branch has not signed, it covers the portal until
 * someone at the branch signs both. There is no skip, close or Escape: the only way out
 * is Log out. The server refuses every other call meanwhile (403 TERMS_ACCEPTANCE_REQUIRED),
 * and a refusal mid-session brings the gate back.
 *
 * One user at a time: the first holds the gate (a heartbeat every minute). Anyone else
 * sees who has it open and waits; the hold lapses after 5 idle minutes, at log out, or
 * when the holder's tab closes. The go-live checklist prompt waits behind it.
 */

type Owed = { documentId: string; version: string; privacyDocumentId: string; privacyVersion: string };
type Gate =
  | { phase: 'checking' }
  | { phase: 'held'; termsOpened: boolean; privacyOpened: boolean }
  | { phase: 'waiting'; holderName: string | null }
  | { phase: 'failed' };

const HEARTBEAT_MS = 60_000;
const WAIT_POLL_MS = 20_000;

export function LoginPrompts() {
  const { state: authState, signOutStaff } = useAuth();
  const { state, dispatch } = useApp();
  const staff = authState.phase === 'authenticated' ? authState.staff : null;
  const pharmacy = staff?.role === 'pharmacy_staff';
  const organisation = state.organisations.find(org => org.id === state.currentOrganisationId) ?? state.organisations[0];
  const [owed, setOwed] = useState<Owed | null | undefined>(undefined);
  const [gate, setGate] = useState<Gate>({ phase: 'checking' });
  const [company, setCompany] = useState('');
  const [check, setCheck] = useState(0);
  const holding = useRef(false);

  // What this branch owes, at login and whenever the server says the Terms are required.
  useEffect(() => {
    if (!pharmacy || isLocalPortalPreview) { setOwed(null); return; }
    let active = true;
    void getPortalSession()
      .then(session => { if (active) setOwed(session.partnerTerms ?? null); })
      // The server refuses everything else while the Terms are owed, so a failed check is shown, not skipped.
      .catch(() => { if (active) { setOwed(current => current ?? null); if (check > 0) setGate({ phase: 'failed' }); } });
    return () => { active = false; };
  }, [pharmacy, staff?.uid, check]);

  useEffect(() => {
    const recheck = () => setCheck(value => value + 1);
    window.addEventListener('hhh:terms-required', recheck);
    return () => window.removeEventListener('hhh:terms-required', recheck);
  }, []);

  const open = Boolean(pharmacy && owed && organisation);

  const claim = useCallback(async () => {
    try {
      const result = await holdPartnerTermsGate();
      if (!result.owed) {
        // Signed meanwhile (by a colleague): everything refetches.
        window.location.reload();
        return;
      }
      holding.current = result.held;
      setGate(result.held
        ? { phase: 'held', termsOpened: result.termsOpened, privacyOpened: result.privacyOpened }
        : { phase: 'waiting', holderName: result.holderName });
    } catch (cause) {
      holding.current = false;
      setGate(current => (current.phase === 'held' && !(cause instanceof ApiRequestError) ? current : { phase: 'failed' }));
    }
  }, []);

  // Claim at once; then a heartbeat while holding, or a poll while waiting.
  useEffect(() => {
    if (!open) return;
    void claim();
    void getBranchOnboarding().then(view => setCompany(view.registeredCompanyName)).catch(() => undefined);
  }, [open, owed?.documentId, owed?.privacyDocumentId, claim]);

  useEffect(() => {
    if (!open || gate.phase === 'checking' || gate.phase === 'failed') return;
    const timer = window.setInterval(() => void claim(), gate.phase === 'held' ? HEARTBEAT_MS : WAIT_POLL_MS);
    return () => window.clearInterval(timer);
  }, [open, gate.phase, claim]);

  // Closing the tab lets the next user in at once, without waiting for the hold to lapse.
  useEffect(() => {
    if (!open) return;
    const release = () => { if (holding.current) void releasePartnerTermsGate({ keepalive: true }).catch(() => undefined); };
    window.addEventListener('pagehide', release);
    return () => window.removeEventListener('pagehide', release);
  }, [open]);

  const logOut = useCallback(() => {
    holding.current = false;
    void signOutStaff('Signed out at the Partner Terms.');
  }, [signOutStaff]);

  // The checklist prompt only once there is no gate to show.
  if (owed === undefined && pharmacy && !isLocalPortalPreview) return null;
  if (!open || !owed || !organisation) return <GoLiveChecklistPrompt />;

  if (gate.phase === 'held') {
    return (
      <PartnerTermsForm
        open
        locked
        onLogOut={logOut}
        request={{ id: organisation.id, pharmacyName: organisation.name, registeredCompanyName: company || organisation.tradingName || organisation.name }}
        signer={{ name: staff?.name ?? '', email: staff?.email ?? '' }}
        intro={`Holistic Health Hub has published version ${owed.version} of its Partner Terms and version ${owed.privacyVersion} of its Privacy Notice for pharmacy users. They need signing for ${organisation.name} before the portal can be used. The superintendent pharmacist, or someone authorised to sign for the company, signs once for the branch. Not the right person? Log out and let them know.`}
        documents={{
          termsVersion: owed.version,
          privacyVersion: owed.privacyVersion,
          open: kind => openPharmacyPartnerTerms(kind),
          opened: { terms: gate.termsOpened, privacy: gate.privacyOpened },
        }}
        acceptNote="Accepting signs both for the pharmacy. A signed copy is emailed to you."
        send={input => acceptBranchPartnerTerms(input)}
        onAccepted={() => {
          holding.current = false;
          dispatch({ type: 'ADD_TOAST', toastType: 'success', message: `Partner Terms ${owed.version} signed. A signed copy is on its way by email, and on your Onboarding page.` });
          // Everything the gate held back loads again.
          window.setTimeout(() => window.location.reload(), 600);
        }}
      />
    );
  }

  return (
    <div className="terms-prompt__scrim">
      <section className="terms-prompt terms-prompt--gate" role="alertdialog" aria-modal="true" aria-labelledby="terms-prompt-title" aria-describedby="terms-prompt-body">
        <header className="terms-prompt__head">
          <span className="terms-prompt__icon" aria-hidden="true"><FileSignature size={20} /></span>
          <div>
            <small>Partner Terms {owed.version} · Privacy Notice {owed.privacyVersion}</small>
            <h3 id="terms-prompt-title">
              {gate.phase === 'waiting' ? 'Someone else is signing for this pharmacy' : gate.phase === 'failed' ? 'The Partner Terms could not be loaded' : 'Opening the Partner Terms…'}
            </h3>
            <p id="terms-prompt-body">
              {gate.phase === 'waiting'
                ? `${gate.holderName || 'Another user'} has these open at the moment. The portal opens for you once they have signed. If they stop without signing, you can take over after 5 minutes.`
                : gate.phase === 'failed'
                  ? 'The portal stays closed until the Partner Terms and Privacy Notice are signed. Try again, or log out.'
                  : 'New Partner Terms and a Privacy Notice need signing for this pharmacy before the portal can be used.'}
            </p>
          </div>
        </header>
        <footer className="terms-prompt__foot">
          <span />
          <span className="terms-prompt__actions">
            <button type="button" className="btn btn-sm" onClick={logOut}><LogOut size={14} aria-hidden="true" /> Log Out</button>
            {gate.phase === 'checking' ? null : (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => { setGate({ phase: 'checking' }); setCheck(value => value + 1); void claim(); }}>
                {gate.phase === 'waiting' ? 'Check Again' : 'Try Again'}
              </button>
            )}
          </span>
        </footer>
      </section>
    </div>
  );
}
