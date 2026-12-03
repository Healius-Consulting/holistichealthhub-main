import '../styles/partner-terms-form.css';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { Check, ExternalLink } from 'lucide-react';
import { ApiRequestError, acceptPartnerTerms, describeApiError, type PartnerDocumentChoice } from '../shared/api';
import type { PharmsmartTermsRequest } from './types';
import { Field, FormBottom, FormIntro, FormTop, NeedMark, PillChoice, RequiredKey, Row, Section, Stepper, SummaryCard } from '../components/OnboardingFormParts';
import { openInNewTab } from './openInNewTab';

const ROLES = [
  { id: 'SUPERINTENDENT_PHARMACIST', label: 'Superintendent pharmacist', pharmacist: true },
  { id: 'PHARMACIST', label: 'Pharmacist', pharmacist: true },
  { id: 'DIRECTOR', label: 'Director', pharmacist: false },
  { id: 'PHARMACY_MANAGER', label: 'Pharmacy manager', pharmacist: false },
  { id: 'OTHER', label: 'Other', pharmacist: false },
] as const;

type RoleId = typeof ROLES[number]['id'];
type Person = { name: string; email: string };

/** The two documents signed together, and how to fetch each (the server logs every open). */
export type PartnerDocuments = {
  termsVersion: string | null;
  privacyVersion: string | null;
  /** One document as a URL to show in a new tab. The Privacy Notice is refused until the Terms are opened. */
  open: (kind: PartnerDocumentChoice) => Promise<string>;
  /** Already opened by this user (the login gate remembers across a reload). */
  opened?: { terms: boolean; privacy: boolean };
};

export type PartnerTermsSignature = {
  signerName: string;
  signerRole: string;
  signerRoleOther: string;
  signerEmail: string;
  signerGphcNumber: string;
  termsAccepted: true;
  privacyRead: true;
};

/**
 * Signing the Partner Terms and confirming the Privacy Notice for pharmacy users: at
 * sign-up (between the Curaleaf form and Worldpay, where accepting sends the Curaleaf
 * application), and at the portal's login gate for a new version. Each document opens in
 * its own browser tab, Terms first; its tick unlocks only once it has been opened, and one
 * typed-name signature covers both. `locked` is the login gate: no close, no Escape, no
 * backdrop, only Log out.
 */
export function PartnerTermsForm({
  open,
  request,
  pharmsmartTicket,
  signer,
  onClose,
  onAccepted,
  send,
  intro = 'Your Curaleaf account form is in. Accept the Partner Terms to send it to Curaleaf Laboratories.',
  people,
  documents,
  acceptNote = 'Accepting sends your Curaleaf form to Curaleaf Laboratories.',
  locked = false,
  onLogOut,
}: {
  open: boolean;
  request: PharmsmartTermsRequest | null;
  pharmsmartTicket?: string | null;
  /** Who signed in from PharmSmart, as a starting point. */
  signer: { name: string; email: string };
  onClose?: () => void;
  onAccepted: () => void;
  /** The portal accepts for the signed-in branch instead of an onboarding request. */
  send?: (input: PartnerTermsSignature) => Promise<unknown>;
  intro?: string;
  /** Who PharmSmart says the superintendent and manager are, so choosing that role fills them in. */
  people?: { superintendent?: Person | null; manager?: Person | null };
  documents: PartnerDocuments;
  /** The line beside the accept button on the last step. */
  acceptNote?: string;
  /** The login gate: it cannot be closed. */
  locked?: boolean;
  /** Shown while locked, for someone who should not be the one signing. */
  onLogOut?: () => void;
}) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(false);
  onCloseRef.current = locked ? undefined : onClose;
  const [name, setName] = useState(signer.name);
  const [email, setEmail] = useState(signer.email);
  const [role, setRole] = useState<RoleId | ''>('');
  const [roleOther, setRoleOther] = useState('');
  /** The name and email the last role choice filled in, so a later choice only replaces those, never typing. */
  const filledBy = useRef<{ name: string; email: string } | null>(null);
  const [gphc, setGphc] = useState('');
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [privacyRead, setPrivacyRead] = useState(false);
  const [opened, setOpened] = useState({ terms: documents.opened?.terms ?? false, privacy: documents.opened?.privacy ?? false });
  const [opening, setOpening] = useState<PartnerDocumentChoice | null>(null);
  /** When the browser blocked the new tab: a link to open it by hand. */
  const [blocked, setBlocked] = useState<{ kind: PartnerDocumentChoice; url: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [step, setStep] = useState<1 | 2>(1);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  busyRef.current = busy;
  const openedTerms = documents.opened?.terms ?? false;
  const openedPrivacy = documents.opened?.privacy ?? false;

  // What the server already recorded as opened (the gate, after a reload) counts.
  useEffect(() => {
    if (openedTerms || openedPrivacy) setOpened(current => ({ terms: current.terms || openedTerms, privacy: current.privacy || openedPrivacy }));
  }, [openedTerms, openedPrivacy]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setProblems({});
    setStep(1);
    setBusy(false);
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyRef.current) onCloseRef.current?.();
    };
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  if (!open || !request) return null;
  const company = request.registeredCompanyName || request.pharmacyName;
  const pharmacist = ROLES.find(option => option.id === role)?.pharmacist ?? false;

  const scrollTop = () => bodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' });

  const signerProblems = () => {
    const found: Record<string, string> = {};
    if (!role) found.role = 'Choose your role.';
    if (role === 'OTHER' && !roleOther.trim()) found.roleOther = 'Type your role.';
    if (name.trim().length < 2) found.name = 'Enter your full name.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) found.email = 'Enter your email address.';
    if (pharmacist && !/^\s*(\d\s*){7}$/.test(gphc)) found.gphc = 'Enter your 7-digit GPhC registration number.';
    return found;
  };

  const toSign = () => {
    const found = signerProblems();
    setProblems(found);
    if (Object.keys(found).length) { setStep(1); scrollTop(); return; }
    setStep(2);
    scrollTop();
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (step === 1) { toSign(); return; }
    const found = signerProblems();
    if (Object.keys(found).length || !role) { setProblems(found); setStep(1); scrollTop(); return; }
    const signProblems: Record<string, string> = {};
    if (!opened.terms) signProblems.termsAccepted = 'Open the Partner Terms first.';
    else if (!termsAccepted) signProblems.termsAccepted = 'Tick to confirm you are authorised to accept, and that you accept the Partner Terms.';
    if (!opened.privacy) signProblems.privacyRead = 'Open the Privacy Notice first.';
    else if (!privacyRead) signProblems.privacyRead = 'Tick to confirm you have read the Privacy Notice.';
    setProblems(signProblems);
    if (Object.keys(signProblems).length) return;
    setBusy(true);
    setError(null);
    try {
      const signed: PartnerTermsSignature = {
        signerName: name.trim(),
        signerRole: role,
        signerRoleOther: role === 'OTHER' ? roleOther.trim() : '',
        signerEmail: email.trim(),
        signerGphcNumber: pharmacist ? gphc.trim() : '',
        termsAccepted: true,
        privacyRead: true,
      };
      if (send) await send(signed);
      else await acceptPartnerTerms({ onboardingRequestId: request.id, ...signed, ...(pharmsmartTicket ? { pharmsmartTicket } : {}) });
      onAccepted();
    } catch (cause) {
      setError(cause instanceof ApiRequestError ? describeApiError(cause, 'The terms could not be accepted. Try again.') : 'The terms could not be accepted. Try again.');
      setBusy(false);
    }
  };

  const openDocument = async (kind: PartnerDocumentChoice) => {
    if (opening) return;
    setOpening(kind);
    setError(null);
    setBlocked(null);
    try {
      const result = await openInNewTab(() => documents.open(kind));
      setOpened(current => ({ ...current, [kind]: true }));
      if (result.blocked) setBlocked({ kind, url: result.url });
    } catch (cause) {
      setError(cause instanceof ApiRequestError
        ? describeApiError(cause, 'The document could not be opened. Try again.')
        : 'The document could not be opened. Try again.');
    } finally {
      setOpening(null);
    }
  };

  const documentCard = (kind: PartnerDocumentChoice) => {
    const terms = kind === 'terms';
    const title = terms ? 'The Partner Terms' : 'The Privacy Notice for pharmacy users';
    const version = terms ? documents.termsVersion : documents.privacyVersion;
    const waiting = !terms && !opened.terms;
    return (
      <div className={`partner-terms-form__doc${opened[kind] ? ' is-opened' : ''}`}>
        <span className="partner-terms-form__doc-step" aria-hidden="true">{opened[kind] ? <Check size={14} /> : terms ? '1' : '2'}</span>
        <span className="partner-terms-form__doc-text">
          <strong>{title}</strong>
          <small>{version ? `Version ${version}` : null}{opened[kind] ? `${version ? ' · ' : ''}Opened` : waiting ? `${version ? ' · ' : ''}Open the Partner Terms first` : null}</small>
        </span>
        <button
          type="button"
          className={`btn btn-sm${opened[kind] ? '' : ' btn-primary'}`}
          onClick={() => void openDocument(kind)}
          disabled={busy || waiting || opening !== null}
        >
          {opening === kind ? 'Opening…' : opened[kind] ? 'Open again' : 'Open in a new tab'} <ExternalLink size={13} aria-hidden="true" />
        </button>
        {blocked?.kind === kind ? (
          <p className="partner-terms-form__doc-blocked">
            Your browser blocked the new tab. <a className="wpa-link" href={blocked.url} target="_blank" rel="noopener noreferrer">Open {terms ? 'the Partner Terms' : 'the Privacy Notice'}</a>
          </p>
        ) : null}
      </div>
    );
  };

  const roleLabel = role === 'OTHER' ? roleOther.trim() || 'Other' : ROLES.find(option => option.id === role)?.label ?? '';
  const personFor = (choice: RoleId | '') => (choice === 'SUPERINTENDENT_PHARMACIST' ? people?.superintendent : choice === 'PHARMACY_MANAGER' ? people?.manager : null) ?? null;
  const known = personFor(role);
  const filledNow = Boolean(known && filledBy.current && name === filledBy.current.name && email === filledBy.current.email);

  /** Choosing the superintendent or manager fills in who PharmSmart says they are; another choice puts back what was there. */
  const chooseRole = (choice: RoleId) => {
    setRole(choice);
    const untouched = !filledBy.current || (name === filledBy.current.name && email === filledBy.current.email);
    if (!untouched) return;
    const person = personFor(choice);
    if (person) {
      const next = { name: person.name || name, email: person.email || email };
      filledBy.current = next;
      setName(next.name);
      setEmail(next.email);
    } else if (filledBy.current) {
      filledBy.current = null;
      setName(signer.name);
      setEmail(signer.email);
    }
  };

  return createPortal(
    <div className="onboarding-dialog" role="presentation">
      {locked
        ? <div className="onboarding-dialog__backdrop" aria-hidden="true" />
        : <button className="onboarding-dialog__backdrop" type="button" aria-label="Close terms" onClick={onClose} disabled={busy} />}
      <form className="onboarding-dialog__panel wpa" role="dialog" aria-modal="true" aria-labelledby={titleId} onSubmit={event => void submit(event)} noValidate>
        <FormTop eyebrow="Partner Terms and Privacy Notice" title={company} titleId={titleId} onClose={locked ? undefined : onClose} closeLabel="Close terms" disabled={busy} closeRef={closeRef}>
          <Stepper steps={['Who is signing', 'Read and sign']} current={step} onGo={index => (index === 1 ? setStep(1) : toSign())} locked={busy} />
        </FormTop>
        <div className="wpa-body" ref={bodyRef}>
          <div className="wpa-content">
            {error ? <p className="wpa-alert" role="alert">{error}</p> : null}
            {step === 1 ? (
              <>
                <FormIntro title="Who is signing">{intro}</FormIntro>
                <RequiredKey />
                <Section title="About you" description={`The person accepting the terms on behalf of ${company}.`}>
                  <span className="wpa-field__label">Your role<NeedMark /></span>
                  <PillChoice name="Your role" value={role} options={ROLES.map(option => ({ value: option.id, label: option.label }))} onChange={chooseRole} />
                  {problems.role ? <span className="wpa-field__problem">{problems.role}</span> : null}
                  {role === 'OTHER' ? (
                    <div className="wpa-grid has-gap-above">
                      <Field label="What is your role?" hint="For example, company secretary or area manager." problem={problems.roleOther}>
                        <input className="input" name="signerRoleOther" value={roleOther} onChange={event => setRoleOther(event.target.value)} maxLength={80} autoComplete="organization-title" />
                      </Field>
                    </div>
                  ) : null}
                  {filledNow && known ? (
                    <p className="wpa-note has-gap-above">Filled in from PharmSmart: {known.name}, the pharmacy’s {role === 'SUPERINTENDENT_PHARMACIST' ? 'superintendent pharmacist' : 'manager'}. Change the details below if someone else is signing.</p>
                  ) : null}
                  <div className="wpa-grid has-gap-above">
                    <Field label="Your full name" hint="This is the name your signature is made from." problem={problems.name}>
                      <input className="input" name="signerName" value={name} onChange={event => setName(event.target.value)} maxLength={160} autoComplete="name" />
                    </Field>
                    <Field label="Your email" problem={problems.email}>
                      <input className="input" name="signerEmail" type="email" value={email} onChange={event => setEmail(event.target.value)} autoComplete="email" />
                    </Field>
                    {pharmacist ? (
                      <Field label="Your GPhC registration number" hint="7 digits. Your own number, not the premises number." problem={problems.gphc}>
                        <input className="input" name="signerGphcNumber" value={gphc} onChange={event => setGphc(event.target.value)} inputMode="numeric" autoComplete="off" />
                      </Field>
                    ) : null}
                  </div>
                </Section>
              </>
            ) : (
              <>
                <FormIntro title="Read and sign">
                  Open the Partner Terms, then the Privacy Notice. Each opens in a new tab. Tick each one once you have read it, then sign once for both on behalf of {company}.
                </FormIntro>
                <Section title="The documents" tone="quiet">
                  <div className="partner-terms-form__docs">
                    {documentCard('terms')}
                    {documentCard('privacy')}
                  </div>
                </Section>
                <SummaryCard title="Signing as" step={1} onEdit={() => setStep(1)}>
                  <Row label="Name" value={name.trim()} />
                  <Row label="Role" value={roleLabel} />
                  <Row label="Email" value={email} />
                  {pharmacist ? <Row label="GPhC registration number" value={gphc} /> : null}
                </SummaryCard>
                <Section title="Sign">
                  <label className={`wpa-check${opened.terms ? '' : ' is-locked'}`}>
                    <input type="checkbox" name="termsAccepted" checked={termsAccepted} disabled={!opened.terms} onChange={event => setTermsAccepted(event.target.checked)} />
                    <span>I confirm I am authorised to accept on behalf of <strong>{company}</strong>, and I accept the Holistic Health Hub Partner Terms{documents.termsVersion ? ` (version ${documents.termsVersion})` : ''}.<NeedMark /></span>
                  </label>
                  {problems.termsAccepted ? <span className="wpa-field__problem">{problems.termsAccepted}</span> : null}
                  <label className={`wpa-check${opened.privacy ? '' : ' is-locked'}`}>
                    <input type="checkbox" name="privacyRead" checked={privacyRead} disabled={!opened.privacy} onChange={event => setPrivacyRead(event.target.checked)} />
                    <span>I confirm I have read the Holistic Health Hub Privacy Notice for pharmacy users{documents.privacyVersion ? ` (version ${documents.privacyVersion})` : ''}.<NeedMark /></span>
                  </label>
                  {problems.privacyRead ? <span className="wpa-field__problem">{problems.privacyRead}</span> : null}
                  <div className="wpa-signature">
                    <p className="curaleaf-account-form__sign"><strong>{name.trim()}</strong></p>
                    <small className="wpa-tiny">Your signature, from the name you gave. Ticking both boxes and accepting signs for both documents, with today’s date.</small>
                  </div>
                </Section>
              </>
            )}
          </div>
        </div>
        <FormBottom status={<span className="wpa-save">{step === 1 ? 'Nothing is sent until you accept.' : acceptNote}</span>}>
          {locked && onLogOut ? <button type="button" className="wpa-back" onClick={onLogOut} disabled={busy}>Log out</button> : null}
          {step === 2 ? <button type="button" className="wpa-back" onClick={() => { setStep(1); scrollTop(); }} disabled={busy}>Back</button> : null}
          <button className="btn btn-primary wpa-next" type="submit" disabled={busy}>
            {step === 1 ? 'Continue' : busy ? 'Accepting…' : 'Accept and continue'} <span aria-hidden="true">→</span>
          </button>
        </FormBottom>
      </form>
    </div>,
    document.body,
  );
}
