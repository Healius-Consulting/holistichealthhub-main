import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { RefreshCw } from 'lucide-react';
import {
  acceptAllAdminPharmsmartChanges,
  acceptAllPharmsmartChanges,
  decideAdminPharmsmartChange,
  decidePharmsmartChange,
  describeApiError,
  listAdminPharmsmartChanges,
  listPharmsmartChanges,
} from '../shared/api';
import type { PharmsmartChange, PortalOrganisation } from '../shared/contracts';
import { useConfirmStep } from './ConfirmDialog';
import { isLocalPortalPreview } from '../dev/localPortalPreview';
import { localPharmsmartChanges } from '../dev/localPharmsmartChanges';
import './PharmsmartChangesCard.css';

type Decision = 'accept' | 'reject';
type Result = { organisation?: PortalOrganisation | null; changes?: PharmsmartChange[]; pending?: PharmsmartChange[]; decided?: PharmsmartChange[] };

/** The API, or in local preview an in-memory copy, so the card can be tried without a server. */
function sourceFor(mode: 'pharmacy' | 'admin', organisationId: string) {
  if (isLocalPortalPreview) {
    const by = mode === 'admin' ? 'hhh' : 'pharmacy';
    const shaped = (): Result => (mode === 'admin' ? localPharmsmartChanges.list() : { changes: localPharmsmartChanges.list().pending });
    return {
      list: async () => shaped(),
      decide: async (changeId: string, decision: Decision | 'reverse') => { localPharmsmartChanges.decide(changeId, decision, by); return shaped(); },
      acceptAll: async () => { localPharmsmartChanges.acceptAll(by); return shaped(); },
    };
  }
  if (mode === 'admin') {
    return {
      list: async (): Promise<Result> => listAdminPharmsmartChanges(organisationId),
      decide: async (changeId: string, decision: Decision | 'reverse'): Promise<Result> => decideAdminPharmsmartChange(organisationId, changeId, decision),
      acceptAll: async (): Promise<Result> => acceptAllAdminPharmsmartChanges(organisationId),
    };
  }
  return {
    list: async (): Promise<Result> => listPharmsmartChanges(),
    decide: async (changeId: string, decision: Decision | 'reverse'): Promise<Result> => {
      if (decision === 'reverse') throw new Error('Only HHH can undo a PharmSmart change.');
      return decidePharmsmartChange(changeId, decision);
    },
    acceptAll: async (): Promise<Result> => acceptAllPharmsmartChanges(),
  };
}

const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' });
const when = (iso: string | null) => (iso ? DATE.format(new Date(iso)) : '');

function decisionLine(change: PharmsmartChange) {
  const who = change.decidedBy === 'hhh' ? 'HHH' : change.decidedBy === 'pharmacy' ? 'the pharmacy' : 'someone';
  if (change.status === 'REVERSED') return `Accepted by ${who}, then undone by HHH on ${when(change.reversedAt)}`;
  return `${change.status === 'ACCEPTED' ? 'Accepted' : 'Rejected'} by ${who} on ${when(change.decidedAt)}`;
}

type Props = {
  /** pharmacy: the branch's own staff, pending changes only. admin: HHH, with recent decisions and undo. */
  mode: 'pharmacy' | 'admin';
  organisationId: string;
  /** The branch after a decision changed it. */
  onOrganisation: (organisation: PortalOrganisation) => void;
  onToast: (message: string, tone?: 'success' | 'error') => void;
  /** How many wait for a decision, each time that is known (the admin overview count). */
  onPendingCount?: (count: number) => void;
  /** Settings page anchor. */
  id?: string;
};

/**
 * What PharmSmart's sign-in says about the branch that differs from HHH (Dec 2026).
 * A field HHH had blank was already filled at sign-in; these are real differences.
 * Accept writes PharmSmart's value onto the branch; Reject keeps HHH's and PharmSmart
 * is not asked about that value again. On the pharmacy side the card shows only when
 * something is waiting.
 */
export default function PharmsmartChangesCard({ mode, organisationId, onOrganisation, onToast, onPendingCount, id }: Props) {
  const [pending, setPending] = useState<PharmsmartChange[] | null>(null);
  const [decided, setDecided] = useState<PharmsmartChange[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const confirm = useConfirmStep();
  const onOrganisationRef = useRef(onOrganisation);
  onOrganisationRef.current = onOrganisation;

  const source = useMemo(() => sourceFor(mode, organisationId), [mode, organisationId]);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      apply(await source.list());
    } catch {
      setFailed(true);
    }
    // apply only sets state and calls the latest onOrganisation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source]);

  useEffect(() => {
    setPending(null);
    setDecided([]);
    void load();
  }, [load]);

  const pendingCount = pending?.length ?? null;
  const reportCount = useRef(onPendingCount);
  reportCount.current = onPendingCount;
  useEffect(() => {
    if (pendingCount !== null) reportCount.current?.(pendingCount);
  }, [pendingCount]);

  function apply(result: Result) {
    if (result.changes) setPending(result.changes);
    if (result.pending) setPending(result.pending);
    if (result.decided) setDecided(result.decided);
    if (result.organisation) onOrganisationRef.current(result.organisation);
  }

  const run = async (key: string, action: () => Promise<Result>, done: string) => {
    if (busy) return;
    setBusy(key);
    try {
      apply(await action());
      onToast(done);
    } catch (error) {
      onToast(describeApiError(error, 'That could not be saved. Try again.'), 'error');
      void load();
    } finally {
      setBusy(null);
    }
  };

  const decide = (change: PharmsmartChange, decision: 'accept' | 'reject') => {
    const go = () => void run(
      `${change.id}:${decision}`,
      () => source.decide(change.id, decision),
      decision === 'accept' ? `${change.label} updated from PharmSmart.` : `Kept HHH's ${change.label.toLowerCase()}.`,
    );
    // The GPhC is the branch's regulatory identity and how PharmSmart finds a branch with no key.
    if (decision === 'accept' && change.field === 'gphcNumber') {
      confirm.ask({ body: `This will change the GPhC premises number from ${change.current} to ${change.proposed}.`, onConfirm: go });
      return;
    }
    go();
  };

  const reverse = (change: PharmsmartChange) => void run(
    `${change.id}:reverse`,
    () => source.decide(change.id, 'reverse'),
    change.status === 'ACCEPTED' ? `${change.label} put back.` : `${change.label} is waiting for a decision again.`,
  );

  const acceptAll = () => void run(
    'all',
    () => source.acceptAll(),
    'PharmSmart details accepted.',
  );

  const waiting = pending ?? [];
  if (mode === 'pharmacy' && !waiting.length) return null;
  const decidable = waiting.filter(change => mode === 'admin' || change.pharmacyMayDecide);

  return (
    <section id={id} className="pharmacy-details__card is-wide pharmsmart-changes" aria-labelledby={`${id ?? 'pharmsmart-changes'}-heading`}>
      <header>
        <span className="pharmacy-details__icon" aria-hidden="true"><RefreshCw size={16} /></span>
        <h4 id={`${id ?? 'pharmsmart-changes'}-heading`}>{mode === 'admin' ? 'PharmSmart Changes' : 'PharmSmart Has Newer Details'}</h4>
      </header>
      <p className="pharmacy-details__note">
        {mode === 'admin'
          ? 'Details PharmSmart sent at sign-in that differ from HHH. The pharmacy can decide these too; only HHH decides a GPhC number.'
          : 'PharmSmart holds different details for your pharmacy. Accept to use PharmSmart’s, or Reject to keep what HHH has.'}
      </p>
      {failed ? (
        <p className="pharmsmart-changes__empty" role="alert">PharmSmart changes could not be loaded. <button type="button" className="btn btn-sm" onClick={() => void load()}>Try Again</button></p>
      ) : pending === null ? (
        <p className="pharmsmart-changes__empty" role="status">Loading…</p>
      ) : !waiting.length ? (
        <p className="pharmsmart-changes__empty">Nothing waiting.</p>
      ) : (
        <ul className="pharmsmart-changes__list">
          {waiting.map(change => (
            <li key={change.id} className="pharmsmart-changes__item">
              <strong className="pharmsmart-changes__label">{change.label}</strong>
              <dl className="pharmsmart-changes__values">
                <div><dt>On HHH</dt><dd>{change.current || <span className="pharmacy-details__empty">Not given</span>}</dd></div>
                <div><dt>In PharmSmart</dt><dd>{change.proposed}</dd></div>
              </dl>
              {mode === 'pharmacy' && !change.pharmacyMayDecide ? (
                <p className="pharmsmart-changes__note">HHH will review this.</p>
              ) : (
                <div className="pharmsmart-changes__actions">
                  <button type="button" className="btn btn-sm btn-primary" disabled={busy !== null} onClick={() => decide(change, 'accept')}>
                    {busy === `${change.id}:accept` ? 'Accepting…' : 'Accept'}
                  </button>
                  <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => decide(change, 'reject')}>
                    {busy === `${change.id}:reject` ? 'Rejecting…' : 'Reject'}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {decidable.length > 1 ? (
        <div className="pharmsmart-changes__footer">
          <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={acceptAll}>{busy === 'all' ? 'Accepting…' : 'Accept All'}</button>
          {decidable.some(change => change.field === 'gphcNumber') ? <small>The GPhC number is accepted on its own.</small> : null}
        </div>
      ) : null}
      {mode === 'admin' && decided.length ? (
        <details className="pharmsmart-changes__history">
          <summary>Recent Decisions ({decided.length})</summary>
          <ul className="pharmsmart-changes__list">
            {decided.map(change => (
              <li key={change.id} className="pharmsmart-changes__item is-decided">
                <strong className="pharmsmart-changes__label">{change.label}</strong>
                <dl className="pharmsmart-changes__values">
                  <div><dt>Was</dt><dd>{change.current || <span className="pharmacy-details__empty">Not given</span>}</dd></div>
                  <div><dt>PharmSmart</dt><dd>{change.proposed}</dd></div>
                </dl>
                <p className="pharmsmart-changes__note">{decisionLine(change)}</p>
                {change.status === 'ACCEPTED' || change.status === 'REJECTED' ? (
                  <div className="pharmsmart-changes__actions">
                    <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => reverse(change)}>
                      {busy === `${change.id}:reverse` ? 'Saving…' : change.status === 'ACCEPTED' ? 'Undo' : 'Reopen'}
                    </button>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {confirm.dialog}
    </section>
  );
}

/**
 * The pharmacy home page's one-line pointer to the card in Settings, shown only while
 * PharmSmart has details waiting for the pharmacy to decide.
 */
export function PharmsmartChangesNotice({ href, onOpen }: { href: string; onOpen: (event: MouseEvent<HTMLAnchorElement>) => void }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let active = true;
    sourceFor('pharmacy', '').list()
      .then(result => { if (active) setCount((result.changes ?? []).filter(change => change.pharmacyMayDecide).length); })
      .catch(() => undefined);
    return () => { active = false; };
  }, []);
  if (!count) return null;
  return (
    <p className="banner banner-amber pharmsmart-changes-notice" role="status">
      <RefreshCw size={15} aria-hidden="true" />
      <span>PharmSmart has {count === 1 ? 'a newer detail' : `${count} newer details`} for your pharmacy. <a href={href} onClick={onOpen}>Review in Settings</a></span>
    </p>
  );
}
