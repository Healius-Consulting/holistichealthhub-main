import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { CheckCircle2, Circle, Clock3, ExternalLink, FlaskConical, Lock, X } from 'lucide-react';
import { useAuth } from '../auth/useAuth';
import { useApp } from '../context/AppContext';
import { describeApiError, getGoLiveChecklist, loadWorldpayApplication, setGoLiveChecklistItem } from '../shared/api';
import { settingsHref, contentPackGroupElementId, type SettingsLinkTarget } from '../routing/settingsLink';
import { appPathPrefix } from '../auth/surface-path';
import {
  CHECKLIST_GROUPS,
  checklistDetailSegments,
  checklistGroupOf,
  goLivePromptDue,
  ownerLabel,
  sectionSummary,
  type GoLiveChecklist as Checklist,
  type GoLiveChecklistItem,
} from '../shared/goLiveChecklist';
import { useDemoMode } from './useDemoMode';
import { goLiveChecklistSource } from '../training/demoChecklist';
import { isDemoActive } from '../training/demoMode';
import { isLocalPortalPreview } from '../dev/localPortalPreview';
import './GoLiveChecklist.css';
import { GO_LIVE_SNOOZE_DAYS, goLiveSnoozedFor, snoozeGoLiveChecklist } from '../onboarding/goLiveSnooze';

/**
 * The go-live checklist (brief 2.5) for the pharmacy's own branch: the one onboarding list,
 * on the portal Onboarding page and in the login prompt below. Nothing is gated by it.
 * In Demo mode it reads and ticks the local demo store, never the server.
 */
export function useGoLiveChecklist() {
  const { state } = useApp();
  const organisationId = state.currentOrganisationId;
  const demo = state.demoMode;
  const source = useMemo(() => goLiveChecklistSource({
    organisationId,
    // Local preview has no API, so it ticks the local demo store too.
    demoActive: () => demo || isDemoActive() || isLocalPortalPreview,
    server: { load: getGoLiveChecklist, setItem: setGoLiveChecklistItem },
  }), [demo, organisationId]);
  const [checklist, setChecklist] = useState<Checklist | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);

  useEffect(() => {
    if (!organisationId) return;
    let cancelled = false;
    setChecklist(null);
    setError(null);
    source.load()
      .then(view => { if (!cancelled) setChecklist(view); })
      .catch(reason => { if (!cancelled) setError(describeApiError(reason, 'The go-live checklist could not be loaded.')); });
    return () => { cancelled = true; };
  }, [organisationId, source]);

  const toggle = useCallback(async (itemKey: string, done: boolean) => {
    setSaving(itemKey);
    setError(null);
    try {
      setChecklist(await source.setItem(itemKey, done));
    } catch (reason) {
      setError(describeApiError(reason, 'That item could not be saved.'));
    } finally {
      setSaving(null);
    }
  }, [source]);

  return { checklist, error, saving, toggle, demo };
}


function formatDate(value: string | null) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * A helper line, with its links (FB-12 to FB-16). Settings links open Settings at that
 * card, in this tab; the training link opens in a new tab. A link with nowhere to go
 * (no training page set) is left out rather than shown dead.
 */
function ChecklistDetail({ detail, trainingUrl, onNavigate }: { detail: string; trainingUrl: string | null; onNavigate?: () => void }) {
  const { dispatch } = useApp();
  const openSettings = (target: SettingsLinkTarget) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    window.history.pushState(null, '', settingsHref(target, appPathPrefix));
    onNavigate?.();
    dispatch({ type: 'SET_SCREEN', screen: 'settings' });
    // Already on Settings (the prompt can sit over it): tell it to go to the new place.
    window.dispatchEvent(new CustomEvent('hhh:settings-link', { detail: target }));
  };
  return (
    <small>
      {checklistDetailSegments(detail).map((segment, index) => {
        const target = segment.target;
        if (!target) return <span key={index}>{segment.text}</span>;
        if (target.kind === 'training') {
          return trainingUrl
            ? <a key={index} href={trainingUrl} target="_blank" rel="noopener noreferrer">{segment.text} <ExternalLink size={11} aria-hidden="true" /></a>
            : null;
        }
        const place: SettingsLinkTarget = target.kind === 'pack'
          ? { section: 'assets', focus: contentPackGroupElementId(target.group) }
          : { section: target.section, focus: target.anchor };
        return <a key={index} href={settingsHref(place, appPathPrefix)} onClick={openSettings(place)}>{segment.text}</a>;
      })}
    </small>
  );
}

/** What a not-done item is waiting on: "Under process", or "In progress since 3 Dec 2026". */
function statusLine(item: GoLiveChecklistItem) {
  if (item.done || !item.status) return null;
  const since = formatDate(item.statusAt ?? null);
  return since ? `${item.status} since ${since}` : item.status;
}

function ItemMark({ item }: { item: GoLiveChecklistItem }) {
  if (item.done) return <CheckCircle2 size={16} />;
  if (item.status) return <Clock3 size={15} />;
  // Only HHH or Curaleaf can tick it: a lock. The pharmacy's own auto items get an open circle.
  if (!item.owners.includes('Pharmacy')) return <Lock size={14} />;
  return <Circle size={16} />;
}

type RowActions = {
  /** Opens the Worldpay form (or the Terms first). Not given where the form can't be sent. */
  onOpenWorldpayForm?: () => void;
  /** A Worldpay application is saved but not sent: the button reads Continue. */
  worldpayDraft?: boolean;
  /** Switches to the demo account. Not given where demo can't be opened. */
  onOpenDemo?: () => void;
};

function ItemAction({ item, demo, actions }: { item: GoLiveChecklistItem; demo: boolean; actions: RowActions }) {
  if (item.link === 'demo') {
    if (demo) return <small className="go-live-checklist__hint">Demo mode is on</small>;
    return actions.onOpenDemo ? (
      <button type="button" className="btn btn-sm" onClick={actions.onOpenDemo}>
        <FlaskConical size={13} aria-hidden="true" /> Open Demo Account
      </button>
    ) : null;
  }
  if (item.link === 'worldpay_form') {
    // Done, or started (sent, or an account of its own): nothing more to send from here.
    if (item.done || item.status) return null;
    if (demo) return <small className="go-live-checklist__hint">Not sent from demo mode.</small>;
    return actions.onOpenWorldpayForm ? (
      <button type="button" className="btn btn-sm" onClick={actions.onOpenWorldpayForm}>
        {actions.worldpayDraft ? 'Continue' : 'Open Form'} <ExternalLink size={12} aria-hidden="true" />
      </button>
    ) : <small className="go-live-checklist__hint">Send it from the Onboarding page.</small>;
  }
  return null;
}

function ItemRow({ item, saving, demo, onToggle, actions, trainingUrl, onNavigate }: {
  item: GoLiveChecklistItem;
  trainingUrl: string | null;
  onNavigate?: () => void;
  saving: boolean;
  demo: boolean;
  onToggle: (done: boolean) => void;
  actions: RowActions;
}) {
  const id = `go-live-item-${item.key}`;
  const doneOn = item.done ? formatDate(item.doneAt) : null;
  const status = statusLine(item);
  return (
    <li className={`go-live-checklist__item${item.done ? ' is-done' : ''}${status ? ' is-waiting' : ''}`} data-item={item.key}>
      {item.kind === 'self' ? (
        <input
          id={id}
          type="checkbox"
          checked={item.done}
          disabled={saving}
          onChange={event => onToggle(event.target.checked)}
        />
      ) : (
        <span className="go-live-checklist__mark" aria-hidden="true"><ItemMark item={item} /></span>
      )}
      <span className="go-live-checklist__text">
        {item.kind === 'self' ? <label htmlFor={id}>{item.label}</label> : <strong>{item.label}</strong>}
        {status ? <small className="go-live-checklist__status">{status}</small> : null}
        {item.detail ? <ChecklistDetail detail={item.detail} trainingUrl={trainingUrl} onNavigate={onNavigate} /> : null}
        <small className="go-live-checklist__meta">
          Owner: {ownerLabel(item.owners)}
          {item.kind === 'auto' ? ' · Ticks itself' : ''}
          {doneOn ? ` · Done ${doneOn}` : ''}
        </small>
      </span>
      <ItemAction item={item} demo={demo} actions={actions} />
    </li>
  );
}

export function GoLiveChecklistView({ checklist, saving, demo, onToggle, onOpenWorldpayForm, worldpayDraft, onOpenDemo, onNavigate }: {
  checklist: Checklist;
  /** A helper line's link moved to another screen (the login prompt closes). */
  onNavigate?: () => void;
  saving: string | null;
  demo: boolean;
  onToggle: (itemKey: string, done: boolean) => void;
} & RowActions) {
  const required = sectionSummary(checklist, 'required');
  const actions: RowActions = { onOpenWorldpayForm, worldpayDraft, onOpenDemo };
  return (
    <div className="go-live-checklist">
      <div className="go-live-checklist__summary">
        <header>
          <h4 id="go-live-required">Required to Go Live</h4>
          <span className="go-live-checklist__percent">{required.done} of {required.total} done</span>
        </header>
        <div className="go-live-checklist__bar" role="progressbar" aria-labelledby="go-live-required" aria-valuemin={0} aria-valuemax={100} aria-valuenow={required.percent}>
          <span style={{ width: `${required.percent}%` }} />
        </div>
      </div>
      {CHECKLIST_GROUPS.map(({ group, title }) => {
        const items = checklist.items.filter(item => checklistGroupOf(item) === group);
        if (!items.length) return null;
        const done = items.filter(item => item.done).length;
        return (
          <section key={group} className={`go-live-checklist__group is-${group}`} aria-labelledby={`go-live-${group}`}>
            <header>
              <h5 id={`go-live-${group}`}>{title}</h5>
              <span className="go-live-checklist__count">{done} of {items.length}</span>
            </header>
            {group === 'extras' ? <p className="go-live-checklist__intro">Do these when it suits you. Nothing waits on them.</p> : null}
            <ul>
              {items.map(item => (
                <ItemRow
                  key={item.key}
                  item={item}
                  saving={saving === item.key}
                  demo={demo}
                  onToggle={value => onToggle(item.key, value)}
                  actions={actions}
                  trainingUrl={checklist.links?.trainingBookingUrl ?? null}
                  onNavigate={onNavigate}
                />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** The checklist with its own loading and saving, for embedding (e.g. the portal Onboarding page). */
/** Whether the branch has a Worldpay application saved but not yet sent. */
function useWorldpayDraft(enabled: boolean) {
  const [draft, setDraft] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    loadWorldpayApplication({ kind: 'branch' })
      .then(view => { if (!cancelled) setDraft(view.status === 'DRAFT' && Boolean(view.id)); })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [enabled]);
  return draft;
}

export default function GoLiveChecklist({ onOpenWorldpayForm }: { onOpenWorldpayForm?: () => void }) {
  const { checklist, error, saving, toggle, demo } = useGoLiveChecklist();
  const demoMode = useDemoMode();
  const worldpayDraft = useWorldpayDraft(Boolean(onOpenWorldpayForm) && !demo);
  if (!checklist) {
    return error ? <p className="go-live-checklist__error" role="alert">{error}</p> : <p className="go-live-checklist__loading">Loading the go-live checklist…</p>;
  }
  return (
    <>
      {error ? <p className="go-live-checklist__error" role="alert">{error}</p> : null}
      <GoLiveChecklistView
        checklist={checklist}
        saving={saving}
        demo={demo}
        onToggle={(key, done) => void toggle(key, done)}
        onOpenWorldpayForm={onOpenWorldpayForm}
        worldpayDraft={worldpayDraft}
        onOpenDemo={demoMode.available ? demoMode.turnOn : undefined}
      />
    </>
  );
}

const PROMPT_DISMISSED_KEY = 'hhh_go_live_checklist_dismissed';

/** Dismissal lasts for this login only: the key is the staff uid plus the session's fixed expiry. */
function loginKey(staff: { uid: string; absoluteExpiresAt?: string | null }) {
  return `${staff.uid}:${staff.absoluteExpiresAt ?? ''}`;
}

function dismissedFor(key: string) {
  try {
    return globalThis.sessionStorage?.getItem(PROMPT_DISMISSED_KEY) === key;
  } catch {
    return false;
  }
}

function rememberDismissed(key: string) {
  try {
    globalThis.sessionStorage?.setItem(PROMPT_DISMISSED_KEY, key);
  } catch {
    // Storage blocked: the prompt comes back on refresh, which is harmless.
  }
}

/**
 * Shown at login to every user of a live branch until its Required items are done (see
 * goLivePromptDue): never before go-live, which waits on HHH and Curaleaf, and never for
 * Worldpay, which is optional. "Remind me next time" hides it for this login; it comes
 * back at the next sign-in. "Remind me in 3 days" hides it for that person on this
 * computer for three days.
 */
export function GoLiveChecklistPrompt({ onOpenWorldpayForm }: { onOpenWorldpayForm?: () => void }) {
  const { state: authState } = useAuth();
  const staff = authState.phase === 'authenticated' ? authState.staff : null;
  const key = staff ? loginKey(staff) : null;
  const uid = staff?.uid ?? null;
  const hidden = useCallback(() => (key && uid ? dismissedFor(key) || goLiveSnoozedFor(uid) : true), [key, uid]);
  const [dismissed, setDismissed] = useState(hidden);
  const { checklist, error, saving, toggle, demo } = useGoLiveChecklist();
  const demoMode = useDemoMode();
  const closeButton = useRef<HTMLButtonElement | null>(null);
  const open = Boolean(staff?.role === 'pharmacy_staff' && key && !dismissed && checklist && goLivePromptDue(checklist));

  useEffect(() => { setDismissed(hidden()); }, [hidden]);
  useEffect(() => { if (open) closeButton.current?.focus(); }, [open]);

  const dismiss = useCallback(() => {
    if (key) rememberDismissed(key);
    setDismissed(true);
  }, [key]);

  const snooze = useCallback(() => {
    if (uid) snoozeGoLiveChecklist(uid);
    if (key) rememberDismissed(key);
    setDismissed(true);
  }, [key, uid]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss(); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [dismiss, open]);

  if (!open || !checklist) return null;
  return (
    <div className="go-live-prompt__scrim" onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
      <section className="go-live-prompt" role="dialog" aria-modal="true" aria-labelledby="go-live-prompt-title">
        <header>
          <div>
            <h3 id="go-live-prompt-title">Go-Live Checklist</h3>
            <p>Your account is live. Tick the Required items once your pharmacy has done them; nothing on the platform waits on this list.</p>
          </div>
          <button ref={closeButton} type="button" className="btn btn-sm" aria-label="Close the Go-Live Checklist" onClick={dismiss}><X size={14} /></button>
        </header>
        {error ? <p className="go-live-checklist__error" role="alert">{error}</p> : null}
        <GoLiveChecklistView
          checklist={checklist}
          saving={saving}
          demo={demo}
          onToggle={(itemKey, done) => void toggle(itemKey, done)}
          onOpenWorldpayForm={onOpenWorldpayForm}
          onOpenDemo={demoMode.available ? () => { setDismissed(true); demoMode.turnOn(); } : undefined}
          onNavigate={() => setDismissed(true)}
        />
        <footer>
          <button type="button" className="btn btn-sm" onClick={snooze}>Remind Me in {GO_LIVE_SNOOZE_DAYS} Days</button>
          <button type="button" className="btn btn-primary btn-sm" onClick={dismiss}>Remind Me Next Time</button>
        </footer>
      </section>
    </div>
  );
}
