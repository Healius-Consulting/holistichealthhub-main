import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Clock3, ExternalLink, Pill, PoundSterling, ReceiptText, RefreshCw, Search, TrendingUp, Users } from 'lucide-react';
import { money, useApp } from '../context/AppContext';
import { getPharmacyPrescriptionFinance } from '../shared/api';
import type { PharmacyPrescriptionFinanceReport } from '../shared/contracts';
import { isLocalPortalPreview } from '../dev/localPortalPreview';
import { isOpenPharmacyWorkspace } from '../training/workspace';
import { compactPatientName } from '../utils/patientName';
import { financeRowDay, financeRowMoney, financeRowRefundPence, londonDay } from '../utils/financeTrend';
import { sandboxFinanceReport } from '../utils/sandboxFinanceReport';
import { patientInitials } from './create-order/utils';
import { RecordCard } from '../components/admin/RecordParts';
import { FinanceTrendChart } from './finance/FinanceTrendChart';
import './PharmacyFinance.css';
import MedicineLabel from '../components/MedicineLabel';

type Period = 'this-month' | 'last-month' | 'last-3' | 'this-year' | 'custom';
type FinanceRow = PharmacyPrescriptionFinanceReport['rows'][number];

const PERIOD_OPTIONS: Array<{ value: Period; label: string }> = [
  { value: 'this-month', label: 'This Month' },
  { value: 'last-month', label: 'Last Month' },
  { value: 'last-3', label: 'Last 3 Months' },
  { value: 'this-year', label: 'This Year' },
  { value: 'custom', label: 'Custom' },
];

function shiftMonth(year: number, month: number, delta: number) {
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
}

function periodRange(period: Period, customFrom: string, customTo: string) {
  const today = londonDay(new Date());
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const pad = (value: number) => String(value).padStart(2, '0');
  if (period === 'last-month') {
    const previous = shiftMonth(year, month, -1);
    const lastDay = new Date(Date.UTC(previous.year, previous.month, 0)).getUTCDate();
    return { from: `${previous.year}-${pad(previous.month)}-01`, to: `${previous.year}-${pad(previous.month)}-${pad(lastDay)}` };
  }
  if (period === 'last-3') {
    const start = shiftMonth(year, month, -2);
    return { from: `${start.year}-${pad(start.month)}-01`, to: today };
  }
  if (period === 'this-year') return { from: `${year}-01-01`, to: today };
  if (period === 'custom') return { from: customFrom || undefined, to: customTo || undefined };
  return { from: `${year}-${pad(month)}-01`, to: today };
}

function emptyTotals(): PharmacyPrescriptionFinanceReport['totals'] {
  return {
    prescriptionCount: 0,
    paidPrescriptionCount: 0,
    pendingCollectionCount: 0,
    pendingPatientRevenuePence: 0,
    pendingPrescriptionCount: 0,
    refundedPrescriptionCount: 0,
    refundedPatientPence: 0,
    refundPendingCount: 0,
    refundPendingPatientPence: 0,
    patientRevenuePence: 0,
    productRevenuePence: 0,
    dispensingFeesPence: 0,
    pharmacyDeliveryFeesPence: 0,
    wholesaleKnownForCount: 0,
    wholesalePendingForCount: 0,
    wholesaleProductPence: 0,
    shippingPence: 0,
    wholesalePence: 0,
    productMarginPence: 0,
    totalContributionPence: 0,
  };
}

function emptyFinanceReport(range: { from?: string; to?: string }, organisationId: string): PharmacyPrescriptionFinanceReport {
  return {
    organisationId,
    currency: 'GBP',
    range: { from: range.from ?? null, to: range.to ?? null },
    periodCounts: { '30': 0, '90': 0, '365': 0, all: 0 },
    totals: emptyTotals(),
    rows: [],
  };
}

function pounds(pence: number) {
  return money(pence / 100);
}

/** Prefer API flags; if Firebase deploy lags, derive from fulfilment + recognised. */
function financeRowFlags(row: FinanceRow) {
  if (typeof row.realised === 'boolean') {
    return {
      realised: row.realised,
      pendingCollection: Boolean(row.pendingCollection),
    };
  }
  const retained = Boolean(row.recognised) && !row.refunded && !row.refundPending;
  const collected = String(row.fulfilmentStatus || '').toUpperCase() === 'COLLECTED';
  return {
    realised: retained && collected,
    pendingCollection: retained && !collected,
  };
}

function summariseRealisedRows(rows: FinanceRow[]) {
  const costed = rows.filter(row => row.wholesaleComplete);
  return {
    wholesaleEstimatedForCount: costed.filter(row => row.wholesaleEstimated).length,
    paidPrescriptionCount: rows.length,
    patientRevenuePence: rows.reduce((sum, row) => sum + row.patientRevenuePence, 0),
    productRevenuePence: rows.reduce((sum, row) => sum + row.productRevenuePence, 0),
    dispensingFeesPence: rows.reduce((sum, row) => sum + row.dispensingFeePence, 0),
    pharmacyDeliveryFeesPence: rows.reduce((sum, row) => sum + row.pharmacyDeliveryPence, 0),
    wholesaleKnownForCount: costed.length,
    wholesalePendingForCount: rows.length - costed.length,
    wholesaleProductPence: costed.reduce((sum, row) => sum + (row.wholesaleProductPence ?? 0), 0),
    shippingPence: costed.reduce((sum, row) => sum + (row.shippingKnown === false ? 0 : row.shippingPence ?? 0), 0),
    wholesalePence: costed.reduce((sum, row) => sum + (row.wholesalePence ?? 0), 0),
    productMarginPence: costed.reduce((sum, row) => sum + (row.productMarginPence ?? 0), 0),
    totalContributionPence: costed.reduce((sum, row) => sum + (row.totalContributionPence ?? 0), 0),
  };
}

type LedgerRow = FinanceRow & { realised: boolean; pendingCollection: boolean };

/** The ledger's status chip: words first, colour second. */
function ledgerStatus(row: LedgerRow): { label: string; tone: 'refunded' | 'warning' | 'collected' | 'ready' | 'paid' } {
  if (row.refunded) return { label: 'Refunded', tone: 'refunded' };
  if (row.partialRefund && !row.refundPending) return { label: 'Part Refunded', tone: 'refunded' };
  if (row.refundPending) return { label: 'Refund Pending', tone: 'warning' };
  if (row.realised) return { label: 'Collected', tone: 'collected' };
  if (String(row.fulfilmentStatus).toLowerCase() === 'ready_for_collection') return { label: 'Ready to Collect', tone: 'ready' };
  return { label: 'Paid', tone: 'paid' };
}

function paidDay(row: FinanceRow) {
  return financeRowDay(row);
}

/** −£5.00 or +£5.00, for adjustments. */
function signed(pence: number) {
  return `${pence < 0 ? '−' : '+'}${pounds(Math.abs(pence))}`;
}

function dayLabel(day: string) {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export default function PharmacyFinance() {
  const { state, dispatch } = useApp();
  // Demo mode and local preview both run on the demo data set, so neither writes to the server.
  const sandboxPortal = isLocalPortalPreview || state.demoMode;
  const liveWorkspace = isOpenPharmacyWorkspace(state.workspaceMode);
  const [period, setPeriod] = useState<Period>('this-month');
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [liveReport, setLiveReport] = useState<PharmacyPrescriptionFinanceReport | null>(null);
  const [loading, setLoading] = useState(!sandboxPortal);
  const [error, setError] = useState<string | null>(null);
  const requestVersion = useRef(0);
  const detailRef = useRef<HTMLElement>(null);

  const range = useMemo(() => periodRange(period, customFrom, customTo), [period, customFrom, customTo]);
  const today = londonDay(new Date());

  // Demo and training: built from the orders on the board, so the figures match Orders.
  const sandboxReport = useMemo(() => {
    if (!sandboxPortal) return null;
    const names = new Map(state.crm.filter(patient => patient.organisationId === state.currentOrganisationId).map(patient => [patient.id, patient.name]));
    return sandboxFinanceReport({
      organisationId: state.currentOrganisationId,
      orders: state.orders,
      patientName: patientId => (patientId && names.get(patientId)) || 'Unknown patient',
      range,
    });
  }, [range, sandboxPortal, state.crm, state.currentOrganisationId, state.orders]);

  const load = useCallback(async () => {
    if (sandboxPortal) return;
    const version = requestVersion.current + 1;
    requestVersion.current = version;
    setLoading(true);
    setError(null);
    try {
      const nextReport = liveWorkspace
        ? await getPharmacyPrescriptionFinance(range)
        : emptyFinanceReport(range, state.currentOrganisationId);
      if (requestVersion.current === version) setLiveReport(nextReport);
    } catch (loadError) {
      if (requestVersion.current === version) {
        setError(loadError instanceof Error ? loadError.message : 'The finance report is unavailable.');
      }
    } finally {
      if (requestVersion.current === version) setLoading(false);
    }
  }, [liveWorkspace, range, sandboxPortal, state.currentOrganisationId]);

  useEffect(() => { void load(); }, [load]);

  const report = sandboxReport ?? liveReport;

  const classifiedRows = useMemo<LedgerRow[]>(() => (report?.rows ?? []).map(row => ({
    ...row,
    ...financeRowFlags(row),
  })), [report]);

  const ledgerRows = useMemo(() => classifiedRows
    .slice()
    .sort((left, right) => paidDay(right).localeCompare(paidDay(left)) || right.orderId.localeCompare(left.orderId)), [classifiedRows]);

  const visibleRows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return ledgerRows;
    return ledgerRows.filter(row => row.patientName.toLowerCase().includes(needle) || row.orderId.toLowerCase().includes(needle));
  }, [ledgerRows, query]);

  const selected = visibleRows.find(row => row.orderId === selectedId) ?? visibleRows[0] ?? null;

  const serverHasCollectionGate = Boolean(
    report
    && (
      typeof report.totals.pendingCollectionCount === 'number'
      || report.rows.some(row => typeof row.realised === 'boolean')
    ),
  );

  const totals = useMemo(() => {
    if (!report) return null;
    if (serverHasCollectionGate) return report.totals;

    const realisedRows = classifiedRows.filter(row => row.realised);
    const pendingRows = classifiedRows.filter(row => row.pendingCollection);
    return {
      ...report.totals,
      ...summariseRealisedRows(realisedRows),
      pendingCollectionCount: pendingRows.length,
      pendingPatientRevenuePence: pendingRows.reduce((sum, row) => sum + row.patientRevenuePence, 0),
    };
  }, [report, classifiedRows, serverHasCollectionGate]);

  const periodLabel = period === 'custom'
    ? range.from && range.to ? `${dayLabel(range.from)} to ${dayLabel(range.to)}` : range.from ? `From ${dayLabel(range.from)}` : range.to ? `Up to ${dayLabel(range.to)}` : 'All dates'
    : PERIOD_OPTIONS.find(option => option.value === period)?.label ?? 'Selected period';
  // Every order paid in the period, collected or not; refunds come off the money, not the count.
  const paidCount = report?.rows.length ?? 0;
  const awaitingCount = totals?.awaitingPaymentCount ?? 0;
  const uncosted = report?.rows.filter(row => row.wholesaleProductPence == null).length ?? 0;
  const showRefresh = liveWorkspace && !sandboxPortal;

  const openAwaitingPayment = () => {
    dispatch({ type: 'SET_NAVIGATION_TARGET', target: { kind: 'order-filter', filter: 'awaiting-payment' } });
    dispatch({ type: 'SET_SCREEN', screen: 'orders' });
  };

  return (
    <div className="page-body order-crm patient-crm pharmacy-finance" aria-busy={loading} data-tour="finance">
      <section className="order-crm-summary" aria-label={`${periodLabel} summary`} aria-live="polite" data-tour="finance-summary">
        <div className="order-crm-summary__tiles">
          <article className="order-crm-metric">
            <span className="order-crm-metric__icon" aria-hidden="true"><PoundSterling size={16} /></span>
            <span>
              <small>Revenue</small>
              <strong>{totals ? pounds(totals.revenuePence ?? totals.patientRevenuePence) : 'Loading'}</strong>
              <em>{paidCount} paid order{paidCount === 1 ? '' : 's'} · {periodLabel}</em>
            </span>
          </article>
          <article className="order-crm-metric">
            <span className="order-crm-metric__icon" aria-hidden="true"><TrendingUp size={16} /></span>
            <span>
              <small>Gross Profit</small>
              <strong>{totals ? pounds(totals.grossProfitPence ?? totals.productMarginPence) : 'Loading'}</strong>
              <em>
                {totals?.marginPercent == null ? 'Margin shows once costs are in' : `${totals.marginPercent}% margin`}
                {uncosted ? ` · ${uncosted} awaiting cost` : ''}
              </em>
            </span>
          </article>
          <article className="order-crm-metric">
            <span className="order-crm-metric__icon" aria-hidden="true"><Users size={16} /></span>
            <span>
              <small>Average per Patient</small>
              <strong>{totals ? pounds(totals.averageRevenuePerPatientPence ?? 0) : 'Loading'}</strong>
              <em>{pounds(totals?.averageGrossProfitPerPatientPence ?? 0)} gross profit · {pounds(totals?.averageItemPricePence ?? 0)} a pack</em>
            </span>
          </article>
          <button type="button" className={`order-crm-metric pharmacy-finance__tile-action${awaitingCount ? ' order-crm-metric--warning' : ''}`} onClick={openAwaitingPayment}>
            <span className="order-crm-metric__icon" aria-hidden="true"><Clock3 size={16} /></span>
            <span>
              <small>Awaiting Payment</small>
              <strong>{totals ? pounds(totals.awaitingPaymentValuePence ?? 0) : 'Loading'}</strong>
              <em>{awaitingCount} order{awaitingCount === 1 ? '' : 's'} · Open in Orders</em>
            </span>
          </button>
        </div>
      </section>

      <section className="order-crm-controls admin-filter-bar pharmacy-finance__bar">
        <div className="admin-filter-bar__top">
          <div className="order-crm-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={event => setQuery(event.target.value)}
              placeholder="Search patient or order number"
              aria-label="Search paid orders"
            />
          </div>
          {showRefresh ? (
            <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading} aria-label="Refresh financials">
              <RefreshCw size={14} aria-hidden="true" className={loading ? 'is-spinning' : undefined} /> {loading ? 'Refreshing' : 'Refresh'}
            </button>
          ) : null}
        </div>
        <div className="order-crm-filters" role="group" aria-label="Reporting period">
          {PERIOD_OPTIONS.map(option => (
            <button
              key={option.value}
              type="button"
              aria-pressed={period === option.value}
              className={period === option.value ? 'active' : ''}
              onClick={() => setPeriod(option.value)}
            >
              <span>{option.label}</span>
            </button>
          ))}
        </div>
        {period === 'custom' ? (
          <div className="admin-filter-bar__more pharmacy-finance__dates" role="group" aria-label="Custom date range">
            <label>
              <small>From</small>
              <input type="date" value={customFrom} max={customTo || undefined} onChange={event => setCustomFrom(event.target.value)} />
            </label>
            <label>
              <small>To</small>
              <input type="date" value={customTo} min={customFrom || undefined} onChange={event => setCustomTo(event.target.value)} />
            </label>
          </div>
        ) : null}
      </section>

      {error ? (
        <div className="banner banner-amber" role="alert">
          <AlertCircle size={16} aria-hidden="true" />
          <span><strong>Financials are unavailable</strong><small>{error}</small></span>
          <button className="btn btn-sm" type="button" onClick={() => void load()}>Try Again</button>
        </div>
      ) : null}

      {report ? (
        <FinanceTrendChart rows={report.rows} range={range} today={today} periodLabel={periodLabel} formatPence={pounds} />
      ) : null}

      <div className="order-crm-workspace">
        <aside className="order-crm-list" aria-label="Paid orders">
          <header>
            <span><small>Ledger</small><strong>{loading && !report ? 'Loading' : `${visibleRows.length} order${visibleRows.length === 1 ? '' : 's'} paid`}</strong></span>
            <span>Newest First</span>
          </header>
          <div className="order-crm-list__scroller">
            <div className="order-crm-list__rows">
              {loading && !report ? (
                <div className="order-crm-empty">
                  <span className="spinner" aria-hidden="true" />
                  <strong>Loading financials</strong>
                  <span>Working out revenue and gross profit for this period.</span>
                </div>
              ) : visibleRows.length === 0 ? (
                <div className="order-crm-empty">
                  <ReceiptText size={26} aria-hidden="true" />
                  <strong>{query.trim() ? 'No paid orders match' : liveWorkspace || sandboxPortal ? 'No paid orders in this period' : 'Training examples are not paid orders'}</strong>
                  <span>{query.trim()
                    ? 'Try a different name or order number, or another period.'
                    : liveWorkspace || sandboxPortal
                      ? 'Orders appear here once the patient has paid, whether or not they have collected.'
                      : 'Paid orders appear here once HHH opens this workspace.'}</span>
                </div>
              ) : visibleRows.map(row => {
                const status = ledgerStatus(row);
                const isSelected = selected?.orderId === row.orderId;
                const { revenue } = financeRowMoney(row);
                const day = dayLabel(paidDay(row));
                return (
                  <button
                    type="button"
                    key={row.orderId}
                    className={`order-crm-row order-crm-row--${status.tone}${isSelected ? ' selected' : ''}`}
                    aria-pressed={isSelected}
                    aria-label={`${compactPatientName(row.patientName)}, order ${row.orderId}, ${status.label}, ${pounds(revenue)}, paid ${day}`}
                    onClick={() => {
                      setSelectedId(row.orderId);
                      // Stacked layout: the record is below the list, so bring it into view.
                      if (window.matchMedia('(max-width: 900px)').matches) {
                        window.requestAnimationFrame(() => detailRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
                      }
                    }}
                  >
                    <span className={`order-crm-row__stage order-tone--${status.tone}`} aria-hidden="true">{patientInitials(row.patientName)}</span>
                    <span className="order-crm-row__identity">
                      <strong title={row.patientName}>{compactPatientName(row.patientName)}</strong>
                      <span className={`order-stage-pill order-tone--${status.tone}`}>{status.label}</span>
                    </span>
                    <span className="order-crm-row__position">
                      <strong>{pounds(revenue)}</strong>
                      <small>{day}</small>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </aside>

        <main className="order-crm-detail" ref={detailRef}>
          {selected ? (
            <FinanceOrderRecord
              row={selected}
              onOpenOrder={(() => {
                const local = state.orders.find(order => order.organisationId === state.currentOrganisationId
                  && (order.orderNumber === selected.orderId || order.backendId === selected.orderId || String(order.id) === selected.orderId));
                if (!local) return undefined;
                return () => {
                  dispatch({ type: 'SET_NAVIGATION_TARGET', target: { kind: 'order', key: String(local.id) } });
                  dispatch({ type: 'SET_SCREEN', screen: 'orders' });
                };
              })()}
            />
          ) : (
            <div className="order-crm-empty order-crm-empty--detail">
              <PoundSterling size={38} aria-hidden="true" />
              <strong>Select a paid order</strong>
              <span>What the patient paid, what the medicines cost and the gross profit appear here.</span>
            </div>
          )}
        </main>
      </div>

      {totals ? (
        <p className="pharmacy-finance__footnote">
          Figures follow the date the patient paid. Revenue is what patients paid, including any delivery charge or dispensing fee. Gross profit is what patients paid, less wholesale cost excluding VAT, for orders whose cost is known. Delivery charges and dispensing fees have no cost recorded against them, so they count in full.
          {(totals.refundsIssuedPence ?? 0) > 0 ? ` Refunds issued in this period: ${pounds(totals.refundsIssuedPence ?? 0)}, taken off the period they were issued in.` : ' A refund comes off the period it is issued in.'}
        </p>
      ) : null}
    </div>
  );
}

function FinanceOrderRecord({ row, onOpenOrder }: { row: LedgerRow; onOpenOrder?: () => void }) {
  const { state } = useApp();
  const status = ledgerStatus(row);
  const { revenue, medicine, medicineProfit, grossProfit, margin } = financeRowMoney(row);
  const refund = financeRowRefundPence(row);
  const packs = row.lines.reduce((total, line) => total + line.quantity, 0);
  // Fees as paid. After a refund the API only sends what is left of each fee, so the
  // two are shown together when a refund has reached them. A fee of £0 is not shown:
  // checkout never adds a dispensing fee, so most orders have none.
  const grossFees = Math.max(0, revenue - medicine);
  const feesIntact = row.dispensingFeePence + row.pharmacyDeliveryPence === grossFees;
  const fees: Array<{ label: string; pence: number }> = feesIntact
    ? [
        { label: 'Dispensing Fee', pence: row.dispensingFeePence },
        { label: 'Delivery Charge', pence: row.pharmacyDeliveryPence },
      ].filter(fee => fee.pence > 0)
    : grossFees > 0 ? [{ label: 'Dispensing Fee and Delivery', pence: grossFees }] : [];
  const feesText = fees.map(fee => `${pounds(fee.pence)} ${fee.label.toLowerCase()}`).join(' and ');
  // Line prices are list prices; what the patient paid for medicines can differ by a
  // discount or a later price change. Shown as its own row so the columns add up.
  const listPrice = row.lines.reduce((total, line) => total + line.unitPricePence * line.quantity, 0);
  const priceAdjustment = medicine - listPrice;
  const estimated = Boolean(row.wholesaleEstimated);
  const costText = (value: number | null) => (value == null ? 'Awaiting quote' : `${pounds(value)}${estimated ? ' est.' : ''}`);

  return (
    <article className={`order-crm-record order-crm-record--${status.tone}`}>
      <header className="order-crm-record__header">
        <div className="order-crm-record__hero">
          <div className="order-crm-record__identity">
            <span className={`order-crm-record__stage order-tone--${status.tone}`} aria-hidden="true">{patientInitials(row.patientName)}</span>
            <div className="order-crm-record__titles">
              <strong>{row.patientName}</strong>
              <span className="order-crm-record__ref">Order {row.orderId}</span>
              <em>Paid {dayLabel(paidDay(row))}{refund > 0 && row.refundedAt ? ` · refunded ${dayLabel(londonDay(row.refundedAt))}` : ''}</em>
            </div>
          </div>
          <span className={`order-stage-pill order-tone--${status.tone}`}>{status.label}</span>
        </div>
        <div className="order-crm-record__toolbar">
          <div className="order-crm-record__value">
            <small>Patient Paid</small>
            <strong>{pounds(revenue)}</strong>
            <span className="order-crm-record__opened">{packs} pack{packs === 1 ? '' : 's'} · {row.lines.length} medicine{row.lines.length === 1 ? '' : 's'}{fees.length ? ` · includes ${feesText}` : ''}</span>
          </div>
          <div className="order-crm-record__actions" role="group" aria-label="Order actions">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onOpenOrder}
              disabled={!onOpenOrder}
              title={onOpenOrder ? undefined : 'This order is not on the Orders board right now.'}
            >
              <ExternalLink size={14} aria-hidden="true" /> Open Order
            </button>
          </div>
        </div>
      </header>

      <div className="patient-crm-detail__body pharmacy-dashboard admin-intake-record pharmacy-finance__record">
        <div className="pharmacy-summary__metrics admin-patient-glance">
          <div className="pharmacy-summary__metric">
            <small>Medicines</small>
            <strong>{pounds(medicine)}</strong>
            <span>{priceAdjustment < 0 ? `After ${pounds(-priceAdjustment)} discount` : fees.length ? `Patient paid less ${feesText}` : 'What the patient paid'}</span>
          </div>
          <div className="pharmacy-summary__metric">
            <small>Wholesale Cost</small>
            <strong>{row.wholesaleProductPence == null ? 'Awaiting' : pounds(row.wholesaleProductPence)}</strong>
            <span>{row.wholesaleProductPence == null ? 'Curaleaf quote not in yet' : estimated ? 'Estimated from the quote bank' : 'Excluding VAT'}</span>
          </div>
          <div className="pharmacy-summary__metric">
            <small>Gross Profit</small>
            <strong>{grossProfit == null ? 'Awaiting' : pounds(grossProfit)}</strong>
            <span>{fees.length ? 'Patient paid less wholesale cost' : 'Medicines less wholesale cost'}</span>
          </div>
          <div className="pharmacy-summary__metric">
            <small>Margin</small>
            <strong>{margin == null ? '—' : `${margin}%`}</strong>
            <span>Gross profit as a share of what the patient paid</span>
          </div>
        </div>

        {refund > 0 || row.refundPending ? (
          <p className="admin-intake-note">{row.refundPending
            ? 'A refund is in progress. The payment counts in the period it was paid; the refund comes off the period it is issued in, once it is done.'
            : `${pounds(refund)} was refunded. The payment counts in the period it was paid; the refund comes off the period it was issued in.`}</p>
        ) : null}

        <RecordCard icon={Pill} title="What the Patient Paid For" subtitle={`${row.lines.length} medicine${row.lines.length === 1 ? '' : 's'}${fees.length ? `, plus ${fees.map(fee => fee.label.toLowerCase()).join(' and ')}` : ''}`} wide>
          <div className="pharmacy-finance__lines-wrap">
            <table className="pharmacy-finance__lines">
              <thead>
                <tr>
                  <th scope="col">Item</th>
                  <th scope="col">Packs</th>
                  <th scope="col">Price</th>
                  <th scope="col" className="pharmacy-finance__cost-col">Cost</th>
                  <th scope="col">Gross Profit</th>
                </tr>
              </thead>
              <tbody>
                {row.lines.map((line, index) => (
                  <tr key={`${line.packId}-${index}`}>
                    <th scope="row">
                      <span className="medicine-name">
                        <MedicineLabel name={line.name} entry={state.catalogue.find(entry => entry.id === line.packId)} static />
                      </span>
                    </th>
                    <td>{line.quantity}</td>
                    <td>{pounds(line.unitPricePence * line.quantity)}</td>
                    <td className="pharmacy-finance__cost-col">{costText(line.wholesaleUnitPence == null ? null : line.wholesaleUnitPence * line.quantity)}</td>
                    <td>{line.productMarginPence == null ? '—' : pounds(line.productMarginPence)}</td>
                  </tr>
                ))}
                {priceAdjustment !== 0 ? (
                  <tr className="is-adjustment">
                    <th scope="row">{priceAdjustment < 0 ? 'Discount' : 'Price Change'}</th>
                    <td />
                    <td>{signed(priceAdjustment)}</td>
                    <td className="pharmacy-finance__cost-col" />
                    <td>{signed(priceAdjustment)}</td>
                  </tr>
                ) : null}
              </tbody>
              <tfoot>
                {/* Price less cost is gross profit on every row; the fees have no cost against them. */}
                <tr>
                  <th scope="row">{fees.length || refund > 0 ? 'Medicines' : 'Total'}</th>
                  <td>{packs}</td>
                  <td>{pounds(medicine)}</td>
                  <td className="pharmacy-finance__cost-col">{costText(row.wholesaleProductPence)}</td>
                  <td>{medicineProfit == null ? '—' : pounds(medicineProfit)}</td>
                </tr>
                {fees.map(fee => (
                  <tr key={fee.label} className="is-fee">
                    <th scope="row">{fee.label}</th>
                    <td />
                    <td>{pounds(fee.pence)}</td>
                    <td className="pharmacy-finance__cost-col" />
                    <td>{pounds(fee.pence)}</td>
                  </tr>
                ))}
                {fees.length ? (
                  <tr className="is-paid">
                    <th scope="row">Patient Paid</th>
                    <td />
                    <td>{pounds(revenue)}</td>
                    <td className="pharmacy-finance__cost-col">{costText(row.wholesaleProductPence)}</td>
                    <td>{grossProfit == null ? '—' : pounds(grossProfit)}</td>
                  </tr>
                ) : null}
                {refund > 0 ? (
                  <>
                    <tr className="is-adjustment">
                      <th scope="row">Refunded</th>
                      <td />
                      <td>−{pounds(refund)}</td>
                      <td className="pharmacy-finance__cost-col" />
                      <td>{grossProfit == null ? '—' : `−${pounds(refund)}`}</td>
                    </tr>
                    <tr className="is-paid">
                      <th scope="row">After Refund</th>
                      <td />
                      <td>{pounds(revenue - refund)}</td>
                      <td className="pharmacy-finance__cost-col" />
                      <td>{grossProfit == null ? '—' : pounds(grossProfit - refund)}</td>
                    </tr>
                  </>
                ) : null}
              </tfoot>
            </table>
          </div>
          {fees.length ? (
            <p className="pharmacy-finance__lines-note">No cost is recorded against the {fees.map(fee => fee.label.toLowerCase()).join(' or ')}, so {fees.length === 1 ? 'it counts' : 'they count'} in full as gross profit.</p>
          ) : null}
        </RecordCard>
      </div>
    </article>
  );
}
