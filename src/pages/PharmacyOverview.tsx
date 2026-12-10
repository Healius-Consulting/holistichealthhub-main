import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { AlertTriangle, ArrowRight, CheckCircle2, ChevronDown, Coins, ListChecks, RefreshCw } from 'lucide-react';
import { useApp } from '../context/AppContext';
import { getPharmacyOverview } from '../shared/api';
import type { PharmacyOverview as PharmacyOverviewContract } from '../shared/contracts';
import { isLocalPortalPreview } from '../dev/localPortalPreview';
import { PharmsmartChangesNotice } from '../components/PharmsmartChangesCard';
import { settingsHref, type SettingsLinkTarget } from '../routing/settingsLink';
import { appPathPrefix } from '../auth/surface-path';
import { pharmacyWorkspaceStatusLabel, usesSandboxDummyPack } from '../training/workspace';
import { sandboxOverview as buildSandboxOverview } from '../utils/sandboxOverview';
import { needsYouGroups } from '../utils/needsYou';

const PHARMSMART_SETTINGS: SettingsLinkTarget = { section: 'organisation', focus: 'settings-pharmsmart-changes' };

/** Whole pounds on the Overview: the pence belong on the Finance page. */
function pounds(pence: number | null | undefined) {
  if (typeof pence !== 'number' || !Number.isFinite(pence)) return '—';
  return new Intl.NumberFormat('en-GB', {
    style: 'currency', currency: 'GBP', minimumFractionDigits: 0, maximumFractionDigits: 0,
  }).format(Math.round(pence) / 100);
}

function formatAsOf(value: string) {
  return new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
}

const INTEGRATION_STATE_LABELS: Record<PharmacyOverviewContract['integrations'][number]['state'], string> = {
  connected: 'Connected',
  degraded: 'Needs a Check',
  unavailable: 'Unavailable',
  'not-configured': 'Not Set Up',
};

const INTEGRATION_NAMES: Record<PharmacyOverviewContract['integrations'][number]['integration'], string> = {
  curaleaf: 'Curaleaf',
  worldpay: 'Worldpay',
};

function stateLabel(item: PharmacyOverviewContract['integrations'][number]) {
  const label = INTEGRATION_STATE_LABELS[item.state] ?? item.state.replace('-', ' ');
  if (item.state === 'not-configured' || item.environment !== 'test') return label;
  return `${label} (Test)`;
}

function integrationChipCaption(item: PharmacyOverviewContract['integrations'][number]) {
  if (item.checkedAt) return `Last confirmed ${formatAsOf(item.checkedAt)}`;
  if (item.state === 'not-configured') {
    return item.integration === 'worldpay' ? 'Set up in Settings' : 'Set up by HHH';
  }
  return 'Never confirmed';
}

function comparisonText(percent: number | null | undefined) {
  if (percent == null) return null;
  const up = percent >= 0;
  return <small className={up ? 'overview-compare is-up' : 'overview-compare is-down'}>{up ? '▲' : '▼'} {Math.abs(percent)}% on this time last month</small>;
}

type Integration = PharmacyOverviewContract['integrations'][number];
type PipelineFilter = 'awaiting-payment' | 'awaiting-fulfilment' | 'ready';
type PipelineStage = { filter: PipelineFilter; label: string; count: number };

/** The worst state across the integrations, for the header button's dot. */
function overallIntegrationState(items: Integration[]): Integration['state'] {
  for (const state of ['unavailable', 'degraded', 'not-configured'] as const) {
    if (items.some(item => item.state === state)) return state;
  }
  return 'connected';
}

function integrationsSummary(items: Integration[]) {
  const overall = overallIntegrationState(items);
  if (overall === 'connected') return 'all connected';
  const counts = items.filter(item => item.state !== 'connected')
    .map(item => `${INTEGRATION_NAMES[item.integration] ?? item.integration} ${stateLabel(item).toLowerCase()}`);
  return counts.join(', ');
}

/**
 * Integrations sit beside Refresh as a small menu: a dot for the overall state on the
 * button, and each connection in words inside. Repair happens in Settings → Integrations.
 */
function IntegrationsMenu({ integrations, onOpenSettings }: { integrations: Integration[]; onOpenSettings: () => void }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const overall = overallIntegrationState(integrations);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="overview-integrations-menu" ref={rootRef} data-tour="overview-integrations">
      <button
        ref={buttonRef}
        type="button"
        className="btn btn-secondary"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={`Integrations: ${integrationsSummary(integrations)}`}
        onClick={() => setOpen(value => !value)}
      >
        <span className={`overview-integrations-menu__dot is-${overall}`} aria-hidden="true" />
        Integrations
        <ChevronDown size={14} aria-hidden="true" className="overview-integrations-menu__chevron" />
      </button>
      {open ? (
        <div className="overview-integrations-menu__panel" id={panelId} role="group" aria-label="Integration health">
          <ul className="overview-integrations__chips">
            {integrations.map(item => (
              <li key={item.integration} className={`overview-integration-chip overview-integration-chip--${item.state}`}>
                <span className="overview-integration-chip__name">{INTEGRATION_NAMES[item.integration] ?? item.integration}</span>
                <strong className={`integration-state integration-state--${item.state}`}>{stateLabel(item)}</strong>
                <small className="overview-integration-chip__checked">{integrationChipCaption(item)}</small>
              </li>
            ))}
          </ul>
          <button type="button" className="overview-integrations__link" onClick={() => { setOpen(false); onOpenSettings(); }}>
            Open Integrations Settings <ArrowRight size={13} aria-hidden="true" />
          </button>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Every open order by stage, whatever month it started in: one bar split by stage for
 * the shape of the queue, then a count per stage that opens that Orders filter.
 */
function PipelineStrip({ stages, onOpen }: { stages: PipelineStage[]; onOpen: (filter: PipelineFilter) => void }) {
  const total = stages.reduce((sum, stage) => sum + stage.count, 0);
  return (
    <section className="overview-pipeline" aria-labelledby="overview-pipeline-title" data-tour="overview-pipeline">
      <div className="overview-pipeline__head">
        <h3 id="overview-pipeline-title">Orders in Progress</h3>
        <span>{total} open, any month</span>
      </div>
      {total > 0 ? (
        <div className="overview-pipeline__bar" aria-hidden="true">
          {stages.map(stage => (stage.count > 0
            ? <span key={stage.filter} className={`is-${stage.filter}`} style={{ flexGrow: stage.count }} />
            : null))}
        </div>
      ) : null}
      <ul className="overview-pipeline__counts">
        {stages.map(stage => (
          <li key={stage.filter}>
            <button type="button" onClick={() => onOpen(stage.filter)} aria-label={`${stage.count} ${stage.label}. Open on Orders.`}>
              <span className={`overview-pipeline__dot is-${stage.filter}`} aria-hidden="true" />
              <span className="overview-pipeline__label">{stage.label}</span>
              <strong>{stage.count}</strong>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function MonthGlance({
  finance,
  census,
  onOpenPatients,
  onOpenFinance,
  pipeline,
}: {
  finance: NonNullable<PharmacyOverviewContract['finance']>;
  pipeline: ReactNode;
  census: PharmacyOverviewContract['patientCensus'];
  onOpenPatients: (status: 'referred' | 'active') => void;
  onOpenFinance: () => void;
}) {
  const monthKey = finance.periodStart.slice(0, 7);
  const [dismissed, setDismissed] = useState<string[]>(() => {
    try { return JSON.parse(localStorage.getItem('hhh.milestone.dismissed') || '[]'); } catch { return []; }
  });
  const dismiss = (id: string) => {
    const next = [...dismissed, `${monthKey}:${id}`];
    setDismissed(next);
    localStorage.setItem('hhh.milestone.dismissed', JSON.stringify(next));
  };
  const activeAll = census?.activeAllTime ?? 0;
  const milestone = [10, 25, 50, 100].includes(activeAll) ? `${activeAll} active patients` : null;
  const record = finance.recordRevenueMonth ? 'Record Revenue Month' : null;
  const notes = [milestone, record].filter((note): note is string => Boolean(note) && !dismissed.includes(`${monthKey}:${note}`));
  return (
    <section className="card overview-finance" aria-labelledby="overview-finance-title">
      <div className="section-heading">
        <div><h2 id="overview-finance-title"><Coins size={18} aria-hidden="true" /> This Month at a Glance</h2></div>
        <span>{finance.payingPatientCount === 1 ? '1 paying patient' : `${finance.payingPatientCount} paying patients`}</span>
      </div>
      {notes.map(note => (
        <p key={note} className="overview-milestone" role="status">
          <span>{note}</span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => dismiss(note)}>Dismiss</button>
        </p>
      ))}
      <dl className="overview-finance__figures">
        <div className="overview-finance__hero">
          <dt>Revenue</dt>
          <dd>{pounds(finance.revenuePence)}</dd>
          {comparisonText(finance.comparison?.revenuePercent)}
        </div>
        <div>
          <dt>Gross Profit</dt>
          <dd>{pounds(finance.grossProfitPence)}{finance.marginPercent != null ? <small> · {finance.marginPercent}% margin</small> : null}</dd>
          {comparisonText(finance.comparison?.grossProfitPercent)}
          {!finance.grossProfitComplete ? <small>Incomplete cost data</small> : null}
        </div>
        <div>
          <dt>Average Revenue per Patient</dt>
          <dd>{finance.payingPatientCount === 0 ? pounds(0) : pounds(finance.averageRevenuePerPatientPence ?? finance.averageSpendPence)}</dd>
          {comparisonText(finance.comparison?.averageRevenuePercent)}
        </div>
        <div>
          <dt>Awaiting Payment</dt>
          <dd>{pounds(finance.awaitingPaymentValuePence)}</dd>
          <small>{finance.awaitingPaymentCount} order{finance.awaitingPaymentCount === 1 ? '' : 's'}</small>
        </div>
      </dl>
      <div className="overview-census">
        <button type="button" onClick={() => onOpenPatients('referred')}>
          <span>Referred</span>
          <strong>{census?.referredThisMonth ?? 0} this month</strong>
          <small>{census?.referredAllTime ?? 0} all time</small>
        </button>
        <button type="button" onClick={() => onOpenPatients('active')}>
          <span>Active</span>
          <strong>{census?.activeThisMonth ?? 0} this month</strong>
          <small>{census?.activeAllTime ?? 0} all time</small>
        </button>
      </div>
      <button type="button" className="overview-finance__link" onClick={onOpenFinance}>View Finance <ArrowRight size={13} aria-hidden="true" /></button>
      {pipeline}
    </section>
  );
}

export default function PharmacyOverview() {
  const { state, dispatch } = useApp();
  const [liveOverview, setOverview] = useState<PharmacyOverviewContract | null>(null);
  const [demoAsOf, setDemoAsOf] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);
  // Starts true: the first paint is "loading", not "Overview Unavailable" while the
  // first request is still in flight.
  const [refreshing, setRefreshing] = useState(true);
  const organisation = state.organisations.find(org => org.id === state.currentOrganisationId) ?? state.organisations[0];
  const sandboxOverview = usesSandboxDummyPack({ demo: state.demoMode, localPreview: isLocalPortalPreview });

  const load = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      setDemoAsOf(Date.now());
      if (sandboxOverview && organisation) return;
      setOverview(await getPharmacyOverview());
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'The operational overview is unavailable.');
    } finally {
      setRefreshing(false);
    }
  }, [organisation, sandboxOverview]);

  useEffect(() => { void load(); }, [load]);

  // Demo data has no server, so its Overview is worked out from the demo patients and
  // orders on the server's rules: every figure matches Orders, Patients and Financials,
  // and moves as staff work the demo orders. A live account never recomputes it.
  const demoOverview = useMemo(() => (sandboxOverview && organisation
    ? buildSandboxOverview({
      organisation,
      patients: state.crm,
      orders: state.orders,
      enquiries: state.enquiries.filter(enquiry => enquiry.organisationId === organisation.id),
      now: new Date(demoAsOf),
    })
    : null), [demoAsOf, organisation, sandboxOverview, state.crm, state.enquiries, state.orders]);
  const overview = demoOverview ?? liveOverview;

  const openPatientList = (status: 'referred' | 'active') => {
    dispatch({ type: 'SET_NAVIGATION_TARGET', target: { kind: 'patient-list', status } });
    dispatch({ type: 'SET_SCREEN', screen: 'patients' });
  };

  const openPatientsHub = () => {
    dispatch({ type: 'SET_NAVIGATION_TARGET', target: { kind: 'patient-lane', lane: 'enquiries' } });
    dispatch({ type: 'SET_SCREEN', screen: 'patients' });
  };

  const openScreen = (screen: 'orders' | 'patients' | 'finance') => {
    dispatch({ type: 'SET_NAVIGATION_TARGET', target: null });
    dispatch({ type: 'SET_SCREEN', screen });
  };

  // The pipeline tiles open Orders on the group they count.
  const openOrders = (filter: PipelineFilter) => {
    dispatch({ type: 'SET_NAVIGATION_TARGET', target: { kind: 'order-filter', filter } });
    dispatch({ type: 'SET_SCREEN', screen: 'orders' });
  };

  /** Settings at the PharmSmart card, in this tab (as the go-live checklist links do). */
  const openPharmsmartChanges = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    window.history.pushState(null, '', settingsHref(PHARMSMART_SETTINGS, appPathPrefix));
    dispatch({ type: 'SET_SCREEN', screen: 'settings' });
  };

  // Straight to Settings → Integrations, the way the go-live checklist links there.
  const openIntegrationsSettings = () => {
    const target = { section: 'payments' as const, focus: null };
    window.history.pushState(null, '', settingsHref(target, appPathPrefix));
    dispatch({ type: 'SET_NAVIGATION_TARGET', target: null });
    dispatch({ type: 'SET_SCREEN', screen: 'settings' });
    window.dispatchEvent(new CustomEvent('hhh:settings-link', { detail: target }));
  };

  const openOrder = (key: string) => {
    dispatch({ type: 'SET_NAVIGATION_TARGET', target: { kind: 'order', key } });
    dispatch({ type: 'SET_SCREEN', screen: 'orders' });
  };

  // Worked out here from the orders the Orders board shows, on the board's own rules, so
  // the two screens always agree. The clock moves on each refresh.
  const needsYou = useMemo(() => needsYouGroups({
    orders: state.orders,
    patients: state.crm,
    organisationId: state.currentOrganisationId,
    now: demoAsOf,
  }), [demoAsOf, state.crm, state.currentOrganisationId, state.orders]);
  // One order can need two things (a late parcel and a refund), so the heading counts orders.
  const needsYouCount = new Set(needsYou.flatMap(group => group.items.map(item => item.orderKey))).size;

  if (!overview && refreshing) {
    return (
      <div className="page-body">
        <section className="overview-state" aria-busy="true">
          <span className="spinner" aria-hidden="true" />
          <h2>Loading pharmacy overview</h2>
          <p>Retrieving the authorised operational summary.</p>
        </section>
      </div>
    );
  }

  if (!overview) {
    return (
      <div className="page-body">
        <section className="overview-state" role="alert">
          <AlertTriangle aria-hidden="true" />
          <h2>Overview Unavailable</h2>
          <p>{error}</p>
          <button className="btn btn-primary" onClick={() => void load()}>
            <RefreshCw size={16} /> Try Again
          </button>
        </section>
      </div>
    );
  }

  const isStale = Date.now() - new Date(overview.asOf).getTime() > 5 * 60 * 1000;
  // In the order an order moves through them. Awaiting Fulfilment counts every order the
  // Orders "Awaiting Fulfilment" filter shows: with Curaleaf and out for delivery.
  const pipelineStages: PipelineStage[] = [
    { filter: 'awaiting-payment', label: 'Awaiting Payment', count: overview.summary.awaitingPayment },
    { filter: 'awaiting-fulfilment', label: 'Awaiting Fulfilment', count: overview.summary.supplierFulfilment },
    { filter: 'ready', label: 'Ready to Collect', count: overview.summary.readyForCollection },
  ];
  const pipeline = <PipelineStrip stages={pipelineStages} onOpen={openOrders} />;

  return (
    <div className="page-body secure-overview">
      <header className="secure-overview__header" data-tour="overview-identity">
        <div>
          {/* The screen already sits behind a server-verified session; announcing that in
              48pt type told staff nothing they could act on. The landmark keeps the
              meaning for assistive technology without spending the top of the page. */}
          <p className="sr-only">Authenticated pharmacy workspace</p>
          <h1>{overview.organisation.name}</h1>
          <div className="secure-overview__identity">
            <span className={`status-badge status-badge--${state.workspaceMode}`}>
              {pharmacyWorkspaceStatusLabel(state.workspaceMode)}
            </span>
            {state.organisations.find(org => org.id === state.currentOrganisationId)?.status === 'paused' ? (
              <span className="status-badge status-badge--paused">Paused</span>
            ) : null}
            <span>As of {formatAsOf(overview.asOf)}</span>
          </div>
        </div>
        <div className="secure-overview__actions">
          <IntegrationsMenu integrations={overview.integrations} onOpenSettings={openIntegrationsSettings} />
          <button className="btn btn-secondary" onClick={() => void load()} disabled={refreshing} aria-label="Refresh pharmacy overview">
            <RefreshCw size={16} aria-hidden="true" /> {refreshing ? 'Refreshing' : 'Refresh'}
          </button>
        </div>
      </header>

      {!state.demoMode ? (
        <PharmsmartChangesNotice href={settingsHref(PHARMSMART_SETTINGS, appPathPrefix)} onOpen={openPharmsmartChanges} />
      ) : null}

      {(error || isStale) && (
        <div className="overview-advisory" role="status">
          <AlertTriangle size={17} aria-hidden="true" />
          <span>{error ?? 'This summary may be stale. Refresh before acting on queue totals.'}</span>
        </div>
      )}

      {overview.enquiries.pendingCount > 0 && (
        <div className="overview-enquiry-banner" role="status" aria-label="HHH-managed eligibility enquiries" data-tour="overview-enquiry">
          <strong>Enquiry</strong>
          <span>
            {overview.enquiries.pendingCount === 1
              ? 'A new eligibility enquiry is with HHH.'
              : `${overview.enquiries.pendingCount} new eligibility enquiries are with HHH.`}{' '}
            <span className="overview-enquiry-banner__more">They may assign it to you or move it; once referred, the patient shows on Patients.</span>
          </span>
          <button type="button" onClick={openPatientsHub}>
            Open Patients <ArrowRight size={13} aria-hidden="true" />
          </button>
        </div>
      )}

      {overview.finance ? (
        <MonthGlance finance={overview.finance} census={overview.patientCensus} onOpenPatients={openPatientList} onOpenFinance={() => openScreen('finance')} pipeline={pipeline} />
      ) : (
        <section className="card overview-finance" aria-labelledby="overview-finance-title">
          <div className="section-heading"><div><h2 id="overview-finance-title"><Coins size={18} aria-hidden="true" /> This Month at a Glance</h2></div></div>
          <p className="overview-muted">Figures could not be worked out just now. Refresh, or open Finance for the full ledger.</p>
          <button type="button" className="overview-finance__link" onClick={() => openScreen('finance')}>View Finance <ArrowRight size={13} aria-hidden="true" /></button>
          {pipeline}
        </section>
      )}

      <section className="overview-panel overview-today" aria-label="Today">
        {/* Needs You comes first: every order whose next move is the pharmacy's, on the
            Orders board's own rules, grouped by what the move is. */}
        <section className="card overview-queue" aria-labelledby="overview-needs-you" data-tour="overview-daily">
          <div className="section-heading">
            <div>
              <p className="section-label">Needs You</p>
              <h2 id="overview-needs-you">
                <ListChecks size={18} aria-hidden="true" />{' '}
                {needsYouCount === 0
                  ? 'Nothing needs you right now'
                  : `${needsYouCount} order${needsYouCount === 1 ? '' : 's'} need${needsYouCount === 1 ? 's' : ''} you`}
              </h2>
            </div>
            <button type="button" className="overview-queue__all" onClick={() => openScreen('orders')}>
              Open Orders <ArrowRight size={13} aria-hidden="true" />
            </button>
          </div>
          {needsYouCount === 0 ? (
            <p className="overview-queue__clear">
              <CheckCircle2 size={16} aria-hidden="true" />
              <span>No refunds, price reviews, late parcels, overdue payments or uncollected orders.</span>
            </p>
          ) : (
            /* Grouped by what to do, so it is said once in the heading. Each row is one
               button that opens the order. */
            <div className="overview-queue__groups">
              {needsYou.map(group => (
                <section
                  key={group.kind}
                  className={`overview-priority-group overview-priority-group--${group.kind}`}
                  aria-label={`${group.label} (${group.items.length})`}
                >
                  <p className="overview-priority-group__head">
                    <span className="overview-priority-group__label">{group.label}</span>
                    <span className="overview-priority-group__count">{group.items.length}</span>
                  </p>
                  <ul className="overview-priority-list">
                    {group.items.map(item => (
                      <li key={item.id}>
                        <button
                          type="button"
                          className="overview-priority-row"
                          onClick={() => openOrder(item.orderKey)}
                          aria-label={`${group.label}: ${item.patientLabel}, ${item.reference}. ${item.summary} Open the order.`}
                        >
                          <span className="overview-priority-row__identity">
                            <strong>{item.patientLabel}</strong>
                            <span className="overview-priority-row__ref">{item.reference}</span>
                          </span>
                          <span className="overview-priority-row__summary">{item.summary}</span>
                          <ArrowRight size={14} className="overview-priority-row__go" aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </section>
      </section>
    </div>
  );
}
