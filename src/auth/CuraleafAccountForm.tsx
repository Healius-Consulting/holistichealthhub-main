import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ApiRequestError, getCbpmDeclaration, submitCuraleafAccountForm, type CbpmDeclarationText, type CompanyLookup } from '../shared/api';
import type { PharmsmartWelcome } from './types';
import { Answered, NeedMark, RequiredKey, Field, FormBottom, FormIntro, FormTop, Section, Stepper } from '../components/OnboardingFormParts';
import { curaleafFieldsFromCompany } from './company-prefill';
import {
  CURALEAF_FIELD_LABELS,
  curaleafDeclarationGate,
  curaleafFormProblems,
  curaleafProblemsFromServer,
  curaleafStepFor,
  describeCuraleafProblems,
  type CuraleafFieldProblem,
} from './curaleafFormRules';

const LABELS: Record<keyof Fields, string> = CURALEAF_FIELD_LABELS;

export type CuraleafFormValues = Fields;

type Fields = {
  pharmacistName: string;
  /** The signer's position at the pharmacy, for the CBPM declaration. */
  signerPosition: string;
  pharmacyName: string;
  registeredCompanyName: string;
  invoiceAddress: string;
  deliveryAddress: string;
  gphcNumber: string;
  pharmacyEmail: string;
  accountsEmail: string;
  pharmacyPhone: string;
  accountsPhone: string;
};

/**
 * PharmSmart sends the pharmacy's name, address and GPhC (Dec 2026 payload), and no person.
 * The signer is whoever is signed in on the portal, else typed. The invoice address starts
 * as the delivery address. A field left empty stays blank.
 */
function blank(welcome: PharmsmartWelcome): Fields {
  const name = [welcome.firstName, welcome.lastName].filter(Boolean).join(' ').trim();
  const prefill = welcome.prefill ?? {};
  const deliveryAddress = prefill.deliveryAddress?.trim() ?? '';
  return {
    pharmacistName: name,
    signerPosition: '',
    pharmacyName: prefill.pharmacyName?.trim() ?? '',
    registeredCompanyName: '',
    invoiceAddress: deliveryAddress,
    deliveryAddress,
    gphcNumber: welcome.gphcNumber?.trim() ?? '',
    pharmacyEmail: '',
    accountsEmail: '',
    pharmacyPhone: '',
    accountsPhone: '',
  };
}

/** A value PharmSmart holds for the premises: shown, not edited here. */
function FromPharmsmart({ label, value }: { label: string; value: string }) {
  return (
    <div className="wpa-answered">
      <div className="wpa-answered__row">
        <span className="wpa-answered__label">{label}</span>
        <span className="wpa-tiny">From PharmSmart</span>
      </div>
      <div className="wpa-answered__value">{value}</div>
    </div>
  );
}

export function CuraleafAccountForm({
  open,
  welcome,
  company: startCompany = null,
  onClose,
  onSubmitted,
}: {
  open: boolean;
  welcome: PharmsmartWelcome;
  /** The company looked up on "Before you start": fills the registered name and invoice address. */
  company?: CompanyLookup | null;
  onClose: () => void;
  /**
   * The form is in; the request it made is where the Partner Terms are accepted next.
   * `company` is the Companies House record when the pharmacy looked one up.
   */
  onSubmitted: (values: CuraleafFormValues, requestId: string, company: CompanyLookup | null) => void;
}) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const idempotencyKey = useRef(crypto.randomUUID());
  const welcomeRef = useRef(welcome);
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(false);
  welcomeRef.current = welcome;
  onCloseRef.current = onClose;
  const [fields, setFields] = useState<Fields>(() => blank(welcome));
  const company = startCompany;
  const companyRef = useRef(startCompany);
  companyRef.current = startCompany;
  const [fromCompany, setFromCompany] = useState<Array<keyof Fields>>([]);
  const pharmsmartStart = blank(welcome);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<CuraleafFieldProblem[]>([]);
  const [step, setStep] = useState<1 | 2>(1);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [alreadyReceived, setAlreadyReceived] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  busyRef.current = busy;
  // Curaleaf's CBPM declaration: the server's wording, signed on step 1 before the pharmacy details.
  const [declaration, setDeclaration] = useState<CbpmDeclarationText | null>(null);
  const [declarationFailed, setDeclarationFailed] = useState(false);
  const [declarationAttempt, setDeclarationAttempt] = useState(0);
  const [declared, setDeclared] = useState(false);
  const [declareProblem, setDeclareProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setDeclarationFailed(false);
    getCbpmDeclaration()
      .then(text => { if (active) setDeclaration(text); })
      .catch(() => { if (active) setDeclarationFailed(true); });
    return () => { active = false; };
  }, [open, declarationAttempt]);

  useEffect(() => {
    if (!open) return;
    const start = blank(welcomeRef.current);
    const looked = companyRef.current ? curaleafFieldsFromCompany(start, start, companyRef.current) : null;
    setFields(looked ? looked.fields : start);
    setFromCompany(looked ? looked.filled : []);
    setError(null);
    setProblems([]);
    setStep(1);
    setAlreadyReceived(null);
    setBusy(false);
    setDeclared(false);
    setDeclareProblem(null);
    idempotencyKey.current = crypto.randomUUID();
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !busyRef.current) onCloseRef.current();
    };
    document.addEventListener('keydown', onKey);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  if (!open) return null;

  const set = (key: keyof Fields) => (event: { target: { value: string } }) => {
    setFields(current => ({ ...current, [key]: event.target.value }));
    // The declaration names the signer and the company: a change to either needs a fresh tick.
    if (key === 'pharmacistName' || key === 'registeredCompanyName') setDeclared(false);
  };


  const scrollTop = () => bodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' });

  /** Back to the step with the first field that needs fixing, opened and named. */
  const showProblems = (found: CuraleafFieldProblem[]) => {
    setProblems(found);
    setError(describeCuraleafProblems(found));
    setStep(found.some(problem => curaleafStepFor(problem.field) === 1) ? 1 : 2);
    scrollTop();
  };

  /** Step 1 is Curaleaf's CBPM declaration: the pharmacy details open only once it is signed. */
  const toDetails = () => {
    if (!declaration) return;
    const gate = curaleafDeclarationGate(fields, declared);
    if (gate.problems.length) { showProblems(gate.problems); return; }
    setProblems([]);
    setError(null);
    if (gate.needsTick) {
      setDeclareProblem('Tick the box to make the CBPM declaration.');
      return;
    }
    setDeclareProblem(null);
    setStep(2);
    scrollTop();
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (step === 1) { toDetails(); return; }
    const found = curaleafFormProblems(fields);
    if (found.length) { showProblems(found); return; }
    if (!declaration || !declared) {
      setStep(1);
      setDeclareProblem('Tick the box to make the CBPM declaration.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await submitCuraleafAccountForm({
        ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, value.trim()])),
        signerPosition: fields.signerPosition.trim(),
        signatureName: fields.pharmacistName.trim(),
        cbpmDeclaration: true,
        idempotencyKey: idempotencyKey.current,
      });
      onSubmitted(fields, created.id, company);
    } catch (cause) {
      // A second form for a pharmacy we already have is not a failure: say so plainly.
      if (cause instanceof ApiRequestError && cause.code === 'ONBOARDING_ALREADY_RECEIVED') {
        setAlreadyReceived(cause.message);
        setBusy(false);
        return;
      }
      const named = cause instanceof ApiRequestError && cause.details.length ? curaleafProblemsFromServer(cause.details, fields) : [];
      setBusy(false);
      // The tick is not a field: refused, it goes back to the declaration step.
      const fieldProblems = named.filter(problem => (problem.field as string) !== 'cbpmDeclaration');
      if (fieldProblems.length) { showProblems(fieldProblems); return; }
      if (named.length) {
        setDeclared(false);
        setStep(1);
        setDeclareProblem('Tick the box to make the CBPM declaration.');
        return;
      }
      setError(cause instanceof ApiRequestError ? cause.message : 'The form could not be submitted. Try again.');
    }
  };

  const problemFor = (key: keyof Fields) => {
    const found = problems.find(problem => problem.field === key);
    return found ? `${LABELS[key]} ${found.problem}.` : null;
  };
  /** Filled in for the pharmacy (PharmSmart or Companies House): shown as a read row with Change. */
  const filledFor = (key: keyof Fields) => Boolean(pharmsmartStart[key]) || fromCompany.includes(key);
  /** PharmSmart's GPhC is the premises it signed in from: shown, not edited. The public page types it. */
  const gphcFromPharmsmart = Boolean(pharmsmartStart.gphcNumber);
  const odsCode = welcome.odsCode?.trim() ?? '';
  const INPUT: Record<keyof Fields, Record<string, unknown>> = {
    pharmacyName: { required: true, autoComplete: 'organization' },
    registeredCompanyName: { required: true },
    gphcNumber: { required: true, inputMode: 'numeric', autoComplete: 'off' },
    pharmacistName: { required: true, autoComplete: 'name' },
    signerPosition: { required: true, autoComplete: 'organization-title', maxLength: 80 },
    invoiceAddress: { required: true, autoComplete: 'billing street-address' },
    deliveryAddress: { required: true, autoComplete: 'shipping street-address' },
    pharmacyEmail: { required: true, type: 'email', autoComplete: 'email' },
    pharmacyPhone: { required: true, type: 'tel', autoComplete: 'tel' },
    accountsEmail: { required: true, type: 'email', autoComplete: 'email' },
    accountsPhone: { required: true, type: 'tel', autoComplete: 'tel' },
  };
  const HINTS: Partial<Record<keyof Fields, string>> = {
    registeredCompanyName: 'The company that owns the pharmacy, as on Companies House. The declaration is made on its behalf.',
    pharmacistName: 'Your full name. It is your signature on the declaration and the account form.',
    signerPosition: 'Your position at the pharmacy, for example Superintendent Pharmacist.',
    invoiceAddress: 'Starts as the delivery address. Change it if invoices go elsewhere.',
    accountsEmail: 'Main contact for invoices.',
    accountsPhone: 'Main contact for invoices.',
  };
  const control = (key: keyof Fields, label?: string) => (key === 'invoiceAddress' || key === 'deliveryAddress'
    ? <textarea className="input" name={key} aria-label={label} value={fields[key]} onChange={set(key)} rows={3} {...INPUT[key]} />
    : <input className="input" name={key} aria-label={label} value={fields[key]} onChange={set(key)} {...INPUT[key]} />);

  /** A card of questions: filled-in answers first as read rows, then boxes for the rest. */
  const group = (title: string, keys: Array<keyof Fields>, before?: ReactNode) => {
    const filled = keys.filter(filledFor);
    const open = keys.filter(key => !filledFor(key));
    return (
      <Section title={title}>
        {before}
        {filled.map(key => (
          <Answered key={key} label={LABELS[key]} value={fields[key] || '—'} problem={problemFor(key)} optional={!INPUT[key].required}>
            {control(key, LABELS[key])}
            {HINTS[key] ? <span className="wpa-field__hint">{HINTS[key]}</span> : null}
          </Answered>
        ))}
        {open.length ? (
          <div className={filled.length || before ? 'wpa-grid has-rows-above' : 'wpa-grid'}>
            {open.map(key => (
              <Field key={key} label={LABELS[key]} hint={HINTS[key]} problem={problemFor(key)} optional={!INPUT[key].required} wide={key === 'invoiceAddress' || key === 'deliveryAddress' ? open.length === 1 : false}>
                {control(key)}
              </Field>
            ))}
          </div>
        ) : null}
      </Section>
    );
  };

  const detailKeys: Array<keyof Fields> = ['pharmacyName', 'gphcNumber', 'deliveryAddress', 'invoiceAddress'];
  const filledCount = detailKeys.filter(filledFor).length;
  const signature = fields.pharmacistName.trim();
  const position = fields.signerPosition.trim();
  const companyName = fields.registeredCompanyName.trim() || 'the registered company';
  const pharmacyKeys: Array<keyof Fields> = gphcFromPharmsmart ? ['pharmacyName'] : ['pharmacyName', 'gphcNumber'];
  const premises = gphcFromPharmsmart || odsCode ? (
    <>
      {gphcFromPharmsmart ? <FromPharmsmart label={LABELS.gphcNumber} value={fields.gphcNumber} /> : null}
      {odsCode ? <FromPharmsmart label="ODS code" value={odsCode} /> : null}
    </>
  ) : undefined;

  return createPortal(
    <div className="onboarding-dialog" role="presentation">
      <button className="onboarding-dialog__backdrop" type="button" aria-label="Close Form" onClick={onClose} disabled={busy} />
      <form className="onboarding-dialog__panel wpa" role="dialog" aria-modal="true" aria-labelledby={titleId} onSubmit={event => void submit(event)} noValidate>
        <FormTop
          eyebrow="Curaleaf Account"
          title={fields.pharmacyName.trim() || 'Your Pharmacy'}
          titleId={titleId}
          onClose={onClose}
          closeLabel="Close Form"
          disabled={busy}
          closeRef={closeRef}
        >
          <Stepper steps={['Declaration', 'Pharmacy Details']} current={step} onGo={index => (index === 1 ? setStep(1) : toDetails())} locked={busy || Boolean(alreadyReceived)} />
        </FormTop>
        <div className="wpa-body" ref={bodyRef}>
          <div className="wpa-content">
            {alreadyReceived ? <p className="wpa-banner is-green" role="status"><strong>Already received.</strong> {alreadyReceived}</p> : null}
            {error ? <p className="wpa-alert" role="alert">{error}</p> : null}

            {step === 1 ? (
              <>
                <FormIntro title="Declaration">Curaleaf Laboratories needs this declaration before it opens an account for cannabis-based medicines. Sign it first. The pharmacy details come next.</FormIntro>
                <RequiredKey />
                {group('Who is Signing', ['registeredCompanyName', 'pharmacistName', 'signerPosition'])}
                <h4>CBPM Declaration</h4>
                {declaration ? (
                  <div className="wpa-card cbpm-declaration" aria-label="Customer CBPM Order Declaration">
                    <p className="cbpm-declaration__title">{declaration.title}</p>
                    <p>{declaration.intro}</p>
                    <ul>{declaration.principles.map(item => <li key={item}>{item}</li>)}</ul>
                    <p className="cbpm-declaration__heading">{declaration.declarationsHeading}</p>
                    <p>
                      {declaration.opening.beforeName}<strong>{signature || 'the pharmacist / contact'}</strong>
                      {declaration.opening.beforeCompany}<strong>{companyName}</strong>
                      {declaration.opening.afterCompany}
                    </p>
                    <ul>{declaration.declarations.map(item => <li key={item}>{item}</li>)}</ul>
                    <p className="cbpm-declaration__heading">{declaration.acknowledgmentHeading}</p>
                    <p>{declaration.acknowledgment}</p>
                    <label className="wpa-check">
                      <input
                        type="checkbox"
                        name="cbpmDeclaration"
                        checked={declared}
                        onChange={event => { setDeclared(event.target.checked); if (event.target.checked) setDeclareProblem(null); }}
                        disabled={busy}
                      />
                      <span>I make this declaration on behalf of <strong>{companyName}</strong>.<NeedMark /></span>
                    </label>
                    {declareProblem ? <span className="wpa-field__problem" role="alert">{declareProblem}</span> : null}
                  </div>
                ) : declarationFailed ? (
                  <div className="wpa-card">
                    <p className="wpa-alert" role="alert">The CBPM declaration could not be loaded, so the form cannot continue yet.</p>
                    <button type="button" className="btn btn-sm" onClick={() => setDeclarationAttempt(attempt => attempt + 1)}>Try Again</button>
                  </div>
                ) : (
                  <div className="wpa-card"><p className="wpa-muted" role="status">Loading the CBPM declaration…</p></div>
                )}
                <div className="wpa-card">
                  <p className="curaleaf-account-form__sign"><strong className={signature ? undefined : 'is-empty'}>{signature || 'Add your full name'}</strong></p>
                  <small className="wpa-tiny">Your signature, on the declaration and the account form. The date is added when you submit.</small>
                </div>
              </>
            ) : (
              <>
                <FormIntro title="Pharmacy Details">These go onto the Curaleaf account form, so you can order stock from Curaleaf Laboratories.</FormIntro>
                <p className="wpa-banner is-green" role="status">
                  <span>
                    <strong>Declaration signed</strong> by {signature}{position ? `, ${position},` : ''} for {companyName}.{' '}
                    <button type="button" className="wpa-link" onClick={() => { setStep(1); scrollTop(); }} disabled={busy}>Change</button>
                  </span>
                </p>
                <RequiredKey />
                {filledCount ? (
                  <p className="wpa-note">We filled in {filledCount === 1 ? 'one detail' : `${filledCount} details`} from PharmSmart. Check each one is right for your pharmacy, and use Change to correct it.</p>
                ) : null}
                {group('The Pharmacy', pharmacyKeys, premises)}
                {group('Addresses', ['deliveryAddress', 'invoiceAddress'])}
                {group('Contact Details', ['pharmacyEmail', 'pharmacyPhone', 'accountsEmail', 'accountsPhone'])}
                <h4>What Happens Next</h4>
                <div className="wpa-card is-soft">
                  <ol>
                    <li>You accept the Partner Terms on the next screen.</li>
                    <li>Accepting sends this form to Curaleaf Laboratories to open your account.</li>
                  </ol>
                </div>
              </>
            )}
          </div>
        </div>
        <FormBottom status={<span className="wpa-save">{step === 1 ? 'Nothing is sent until you submit.' : 'The date is added when you submit.'}</span>}>
          {alreadyReceived ? (
            <button className="btn btn-primary wpa-next" type="button" onClick={onClose}>Close</button>
          ) : (
            <>
              {step === 2 ? <button type="button" className="wpa-back" onClick={() => { setStep(1); scrollTop(); }} disabled={busy}>Back</button> : null}
              <button className="btn btn-primary wpa-next" type="submit" disabled={busy || !declaration}>
                {step === 1 ? 'Continue' : busy ? 'Submitting…' : 'Submit'} <span aria-hidden="true">→</span>
              </button>
            </>
          )}
        </FormBottom>
      </form>
    </div>,
    document.body,
  );
}
