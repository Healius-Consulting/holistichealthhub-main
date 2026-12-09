import { formatUkDate, formatUkDateTime, formatUkDayDate } from '../utils/ukDates';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { curaleafDeliveryGuidance } from '@hhh/domain/delivery';
import { collectionEmailNotice } from '@hhh/domain/collection-window';
import {
  AlertTriangle,
  Archive,
  Banknote,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleDot,
  Clock3,
  Copy,
  CreditCard,
  FileText,
  Info,
  Layers2,
  ListFilter,
  Package,
  PackageCheck,
  Phone,
  RefreshCw,
  Search,
  ShieldAlert,
  Truck,
  User,
  X,
  XCircle,
  PhoneCall,
  Send,
  type LucideIcon,
} from 'lucide-react';
import {
  money,
  orderReference,
  rxRevenue,
  useApp,
  type CRMPatient,
  type LineItem,
  type ManualTender,
  type PatientOrder,
  type PaymentStatus,
  type Prescription,
} from '../context/AppContext';
import { useModalFocus } from '../accessibility/useModalFocus';
import { isLocalPortalPreview } from '../dev/localPortalPreview';
import { medicineFacts } from '../utils/medicineFacts';
import { isOpenPharmacyWorkspace } from '../training/workspace';
import { ApiRequestError, confirmPortalOrderRefund, confirmPrescriptionRefund, createPortalOrderRefund, getPrescriptionFileDownloadUrl, handoutPortalOrder, placePrescriptionManually, recordPortalGoodsReceipt, recordPortalManualPayment, requestPortalOrderCancellation, resolvePortalQuoteReview, resendWorldpayPaymentLink } from '../shared/api';
import { PrescriptionRefundDialog } from './orders/PrescriptionRefundDialog';
import type { OrderRefundState } from '../shared/contracts';
import { prescriptionResolution } from '../utils/prescriptionRefunds';
import OrderLinesTable from '../components/OrderLinesTable';
import PriceVsRrp from '../components/PriceVsRrp';
import { OrderRefundDialog } from './orders/OrderRefundDialog';
import { catalogFromPatientOrder, type RefundRequestInput } from '../utils/orderRefundCatalog';
import { composeRefund } from '../utils/refundComposition';
import { isPersistedPrescriptionFileId, orderPrescriptionCopyViewable } from '../utils/prescriptionFile';
import { prescriptionReference } from '../utils/orderReference';
import { compactPatientName } from '../utils/patientName';
import { canCreateOrderForPatient } from '../utils/patientOrderEligibility';
import {
  cancellationRefundDue,
  orderCancellationResolution,
  orderFulfilmentHeadline,
  orderPaymentAllowsManualCancellation,
  orderRequiresCuraleafCancel,
  orderAwaitingCuraleafCancel,
  orderStage,
  orderSupplyIncomplete,
  prescriptionIsCancelled,
  prescriptionSupplyIncomplete,
  prescriptionStatusLabel,
  stageMatchesFilter,
  unpaidCancellationConfirmation,
  type OrderStage,
  type StageFilter,
} from '../utils/orderStage';
import { parcelCheckRows, type StockShippedPhase } from '../utils/stockShippedPhase';
import { paymentBreakdownRows } from '../utils/paymentBreakdown';
import { discountPence } from '../utils/commercial';
import { orderPhase, supplierCancelledAfterCall, type OrderPhase, type OrderPhaseKind } from '../utils/orderPhase';
import {
  ORDER_BOARD_LANES,
  orderBoardLane,
  orderBoardStatusLabel,
  orderCardStageLabel,
  orderBoardSection,
  orderBoardSlug,
  orderCardTagLabel,
  orderLaneRank,
  orderSplitCardDescription,
  orderSplitCardLabel,
  quoteReviewIsOpen,
  type OrderBoardLane,
} from '../utils/orderBoardLanes';
import { buildOrderTimelineEvents, buildPreOrderSteps, buildPrescriptionStageRail, type OrderStageStep } from '../utils/orderTimeline';
import RecordDialog, { allocateRecordLayer, RecordDialogClose } from '../components/RecordDialog';
import ConfirmDialog, { useConfirmStep } from '../components/ConfirmDialog';
import { findTargetOrder } from '../utils/orderTarget';
import {
  collectOrderConsignments,
  orderCourierLabel,
  orderDeliveryDestination,
  shortConsignmentId,
} from '../utils/orderDetailsLedger';
import {
  buildPrescriptionWorkItems,
  prescriptionWorkItemIsLive,
  prescriptionWorkItemLabel,
  type PrescriptionWorkItem,
} from '../utils/prescriptionWorkItems';
type ManualPaymentForm = { tender: ManualTender; reference: string; notes: string; confirmed: boolean };
type GoodsReceiptDraft = { quantities: Record<string, number>; batches: Record<string, string>; expiries: Record<string, string>; note: string };

function openTrainingPrescriptionPreview() {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="794" height="1123" viewBox="0 0 794 1123">
    <rect width="100%" height="100%" fill="#f7f4ef"/>
    <rect x="48" y="48" width="698" height="1027" fill="#fffdf8" stroke="#8a8175" stroke-width="2"/>
    <text x="397" y="220" text-anchor="middle" font-family="Georgia, serif" font-size="28" fill="#3f3a34">Training prescription copy</text>
    <text x="397" y="268" text-anchor="middle" font-family="system-ui, sans-serif" font-size="16" fill="#6b645c">Local preview only. Nothing is stored.</text>
  </svg>`;
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  const opened = window.open(url, '_blank', 'noopener,noreferrer');
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return Boolean(opened);
}

/**
 * Field-scoped search. One fuzzy match across every field makes a PO reference
 * search hit patient names too; scoping says which field is being searched.
 */
const ORDER_SEARCH_SCOPES = [
  { key: 'all', label: 'All' },
  { key: 'patient', label: 'Patient' },
  { key: 'order', label: 'Order' },
  { key: 'prescription', label: 'Rx / PO' },
] as const;

type OrderSearchScope = (typeof ORDER_SEARCH_SCOPES)[number]['key'];

interface OrderRecord {
  order: PatientOrder;
  patient: CRMPatient | null;
  stage: OrderStage;
  unresolvedReason: ReturnType<typeof orderStage>['unresolvedReason'];
}

const DEFAULT_MANUAL_FORM: ManualPaymentForm = { tender: 'epos-card', reference: '', notes: '', confirmed: false };

/** One typed refund reference per refund: an order can owe a refund per prescription. */
const refundReferenceKey = (orderId: number, refundId: string) => `${orderId}:${refundId}`;

const STAGE_META: Record<OrderStage, { label: string; description: string; tone: string; icon: LucideIcon }> = {
  'awaiting-payment': { label: 'Awaiting Payment', description: 'Waiting for the patient to pay', tone: 'warning', icon: Clock3 },
  paid: { label: 'Awaiting Placement', description: 'Payment cleared; ready for Curaleaf placement', tone: 'paid', icon: CreditCard },
  'curaleaf-pending': { label: 'Curaleaf Review', description: 'Prescription in pharmacist validation queue', tone: 'curaleaf-review', icon: CircleDot },
  'curaleaf-approved': { label: 'Curaleaf Lab Acceptance', description: 'Purchase order with Curaleaf’s lab', tone: 'curaleaf-picking', icon: Package },
  dispatched: { label: 'Out for Delivery', description: 'Shipped by Curaleaf and with the courier to the pharmacy', tone: 'dispatched', icon: Truck },
  delivered: { label: 'Stock Received', description: 'Arrived at pharmacy; not yet ready to collect', tone: 'delivered', icon: PackageCheck },
  ready: { label: 'Ready to Collect', description: 'Verified by pharmacy; patient notified', tone: 'ready', icon: Package },
  collected: { label: 'Collected', description: 'Medicine collected by the patient', tone: 'collected', icon: Check },
  rejected: { label: 'Curaleaf Exception', description: 'Order requires prescription or recipe fix', tone: 'danger', icon: ShieldAlert },
  archived: { label: 'Archived', description: 'Prescription 28-day window expired', tone: 'neutral', icon: Archive },
  cancelled: { label: 'Cancelled', description: 'Cancellation recorded for audit', tone: 'danger', icon: XCircle },
};

const FILTER_GROUPS: Array<{ label: string; filters: Array<{ key: StageFilter; label: string }> }> = [
  {
    label: 'Live Queue',
    filters: [
      { key: 'current', label: 'Current' },
      { key: 'awaiting-payment', label: 'Awaiting Payment' },
      { key: 'awaiting-fulfilment', label: 'Awaiting Fulfilment' },
      { key: 'ready', label: 'Ready to Collect' },
    ],
  },
  {
    label: 'Exceptions',
    filters: [
      { key: 'cancelled', label: 'Cancellations' },
      { key: 'rejected', label: 'Rejected' },
    ],
  },
  {
    label: 'History',
    filters: [
      { key: 'archived', label: 'Archived' },
      { key: 'completed', label: 'Completed' },
      { key: 'all', label: 'All History' },
    ],
  },
];

const FILTER_LABELS: Record<StageFilter, string> = Object.fromEntries(
  FILTER_GROUPS.flatMap(group => group.filters.map(filter => [filter.key, filter.label])),
) as Record<StageFilter, string>;

function orderRecordPriority(record: OrderRecord) {
  const cancellationResolution = orderCancellationResolution(record.order);
  if (cancellationResolution === 'needs-action') return 0;
  if (quoteReviewIsOpen(record.order)) return 1;
  if (record.stage === 'rejected') return 2;
  if (record.stage === 'awaiting-payment') return 2;
  if (record.stage === 'ready') return 10;
  if (record.stage === 'delivered') return 20;

  const isDeliveryOrPartial = record.stage === 'dispatched' || record.order.prescriptions.some(rx =>
    rx.status === 'partially-received' || rx.dispatchStatus === 'partial' || rx.status === 'dispatched' || rx.shipmentIds?.length
  );
  if (isDeliveryOrPartial) return 30;

  const isPicking = record.stage === 'curaleaf-approved' || record.order.prescriptions.some(rx =>
    rx.purchaseOrderState === 'PROCESSING' || rx.purchaseOrderState === 'FULLY_ALLOCATED' || (rx.supplierItems ?? []).some(si => (si.packsAllocatedCount ?? 0) > 0)
  );
  if (isPicking) return 40;

  if (record.stage === 'curaleaf-pending' || record.stage === 'paid') return 50;
  if (record.stage === 'collected') return 90;
  if (cancellationResolution !== 'none' || record.stage === 'archived' || record.stage === 'cancelled') return 99;
  return 70;
}

function recordMatchesFilter(record: OrderRecord, filter: StageFilter) {
  const cancellationResolution = orderCancellationResolution(record.order);
  if (cancellationResolution !== 'none') {
    if (filter === 'current') return cancellationResolution === 'needs-action';
    if (filter === 'cancelled' || filter === 'all') return true;
    return false;
  }
  return stageMatchesFilter(record.stage, filter);
}

function recordStageMeta(record: OrderRecord) {
  const resolution = orderCancellationResolution(record.order);
  const refundDue = record.order.refund?.status === 'pending_confirmation' || cancellationRefundDue(record.order);
  // Until a refund is started, staff can still replace the order from the paid balance,
  // so the label names both choices instead of promising a refund.
  const refundLabel = !record.order.refund && !orderRequiresCuraleafCancel(record.order) ? 'Refund or Replace' : 'Refund Due';
  const supplierActionOutstanding = orderAwaitingCuraleafCancel(record.order)
    || ['contact_required', 'awaiting_confirmation'].includes(record.order.curaleafCancellation?.status ?? '')
    || ['curaleaf_contact_required', 'awaiting_curaleaf_confirmation'].includes(record.order.cancellation?.status ?? '');
  if (record.stage === 'cancelled' && record.order.prescriptions.some(prescription => prescription.purchaseOrderState === 'CANCELLED' || prescription.status === 'cancelled')) {
    return {
      label: resolution === 'needs-action' && refundDue && !supplierActionOutstanding ? refundLabel : 'Cancelled Purchase Order',
      description: resolution === 'needs-action'
        ? refundDue && !supplierActionOutstanding
          ? 'Patient payment is still held until it is refunded or replaced.'
          : 'Curaleaf cancelled the supplier purchase order. Review the pharmacy call or case notes and complete the refund follow-up.'
        : 'Curaleaf cancelled the supplier purchase order; its pharmacy call or case context remains in the audit trail.',
      tone: resolution === 'needs-action' ? 'danger' : 'neutral',
      icon: resolution === 'needs-action' && refundDue && !supplierActionOutstanding ? Banknote : XCircle,
    };
  }
  if (resolution === 'needs-action' && orderAwaitingCuraleafCancel(record.order)) {
    return {
      label: 'Cancellation Pending',
      description: 'This order stays with Curaleaf until their prescription or purchase-order cancellation is observed by the platform.',
      tone: 'danger',
      icon: Clock3,
    };
  }
  if (resolution === 'needs-action' && refundDue && !supplierActionOutstanding) {
    return { label: refundLabel, description: 'Patient payment is still held until it is refunded or replaced.', tone: 'danger', icon: Banknote };
  }
  if (resolution === 'needs-action') return { label: 'Needs Action', description: 'Cancellation requires supplier or refund follow-up', tone: 'danger', icon: AlertTriangle };
  if (quoteReviewIsOpen(record.order)) {
    const review = record.order.quoteReview;
    const quoteCheck = record.order.activeQuoteCheck;
    const delta = review?.patientDeltaPence ?? quoteCheck?.patientDeltaPence ?? 0;
    const outOfStock = review?.type === 'out_of_stock' || quoteCheck?.status === 'OUT_OF_STOCK';
    return {
      label: outOfStock ? 'Stock Hold' : quoteCheck?.status === 'RECONCILIATION_REQUIRED' ? 'Reconciliation' : 'Quote Review',
      description: outOfStock
        ? 'Curaleaf reports a line out of stock. Recheck the quote; the paid order remains held until the gate clears.'
        : delta > 0
          ? 'Patient price increased after payment. Accept the difference to continue placement.'
          : delta < 0
            ? 'Patient price dropped after payment. Accept the difference and keep the patient payment unchanged.'
            : 'The paid quote could not be compared. Refresh to continue placement.',
      tone: 'warning',
      icon: AlertTriangle,
    };
  }
  if (resolution === 'refunded') return { label: 'Refunded', description: 'Cancellation closed and patient refund completed', tone: 'refunded', icon: Banknote };
  if (resolution === 'resolved') return { label: 'Resolved', description: 'Cancellation closed with no action outstanding', tone: 'resolved', icon: CheckCircle2 };
  // One stage-aware string instead of a "Split 0/10" badge plus a stage-blind
  // "Split Dispensed" pill: the card has to answer "where is this order?" without
  // being opened.
  const splitLabel = orderSplitCardLabel(record);
  const splitDescription = orderSplitCardDescription(record.order);
  if (splitLabel && splitDescription) {
    return {
      label: splitLabel,
      description: splitDescription,
      tone: 'partial',
      icon: Layers2,
    };
  }
  // At the lab or on the road: the board's own words, so the card, the section and the
  // order dialog chip all say the same thing.
  const boardLabel = orderBoardStatusLabel(record);
  if (boardLabel && boardLabel !== STAGE_META[record.stage].label) {
    return {
      ...STAGE_META[record.stage],
      label: boardLabel,
      description: boardLabel === 'Waiting to be Shipped'
        ? 'Accepted by Curaleaf’s lab and being packed; not shipped yet'
        : 'Purchase order sent; Curaleaf’s lab has not accepted it yet',
    };
  }
  // A till order is paid in the pharmacy; only a Worldpay order has a link with the patient.
  if (record.stage === 'awaiting-payment') {
    return {
      ...STAGE_META['awaiting-payment'],
      description: record.order.payment.route === 'worldpay'
        ? 'Worldpay payment link is with the patient'
        : 'Waiting to take payment at the till',
    };
  }
  return STAGE_META[record.stage];
}

/**
 * The status string a lane card shows. Also the sectioning key for the exceptions lane,
 * so a section heading and the cards under it can never disagree.
 */
function recordCardTag(record: OrderRecord) {
  return orderCardTagLabel(recordStatusLabel(record));
}

/** The status in full: the order dialog chip, and the board card before it is shortened. */
function recordStatusLabel(record: OrderRecord) {
  const meta = recordStageMeta(record);
  return meta === STAGE_META[record.stage] ? orderCardStageLabel(record.stage, meta.label) : meta.label;
}

function formatDate(value: Date | string | null | undefined, includeTime = false) {
  if (!value) return 'Not recorded';
  return includeTime ? formatUkDateTime(value) : formatUkDate(value);
}

function formatTimelineDate(value: Date | string) {
  return formatUkDateTime(value);
}

function formatDeliveryDate(dateKey: string) {
  return formatUkDayDate(dateKey);
}

function OrderFilterControl({
  activeFilter,
  filterCount,
  onChange,
}: {
  activeFilter: StageFilter;
  filterCount: (filter: StageFilter) => number;
  onChange: (filter: StageFilter) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const activeLabel = FILTER_LABELS[activeFilter];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div className="order-crm-filters" ref={rootRef}>
      {activeFilter !== 'current' ? (
        <button
          type="button"
          className="order-filter-chip"
          onClick={() => onChange('current')}
          aria-label={`Clear ${activeLabel} filter and show Current orders`}
        >
          <span>{activeLabel} · {filterCount(activeFilter)}</span>
          <X size={13} aria-hidden="true" />
        </button>
      ) : null}
      <div className={`order-filter-menu${open ? ' is-open' : ''}${activeFilter !== 'current' ? ' is-filtered' : ''}`}>
        <button
          type="button"
          className="order-filter-trigger"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls="order-filter-menu"
          aria-label={activeFilter === 'current' ? 'Filter orders' : `Filter orders, ${activeLabel} selected`}
          onClick={() => setOpen(current => !current)}
        >
          <ListFilter size={15} aria-hidden="true" />
          <span>Filter</span>
        </button>
        {open ? (
          <div id="order-filter-menu" role="menu" aria-label="Filter orders">
            {FILTER_GROUPS.map(group => (
              <div key={group.label} role="group" aria-label={group.label} className="order-filter-menu__group">
                <small>{group.label}</small>
                {group.filters.map(filter => (
                  <button
                    type="button"
                    role="menuitemradio"
                    key={filter.key}
                    aria-checked={activeFilter === filter.key}
                    className={activeFilter === filter.key ? 'active' : ''}
                    onClick={() => { onChange(filter.key); setOpen(false); }}
                  >
                    <span>{filter.label}</span>
                    <strong>{filterCount(filter.key)}</strong>
                  </button>
                ))}
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function searchFieldsFor(record: OrderRecord, scope: OrderSearchScope): Array<string | number | null | undefined> {
  const { order, patient } = record;
  const patientFields = [patient?.name, patient?.dob, patient?.email, patient?.mobile];
  const orderFields = [order.id, order.backendId, order.orderNumber, orderReference(order)];
  const prescriptionFields = order.prescriptions.flatMap(prescription => [prescription.customerReference, prescriptionReference(order, order.prescriptions.indexOf(prescription)), prescription.purchaseOrderId, prescription.serialNumber]);
  if (scope === 'patient') return patientFields;
  if (scope === 'order') return orderFields;
  if (scope === 'prescription') return prescriptionFields;
  return [...patientFields, ...orderFields, ...prescriptionFields];
}

export default function Orders() {
  const { state, dispatch } = useApp();
  // Demo mode and local preview both run on the demo data set, so neither writes to the server.
  const sandboxPortal = isLocalPortalPreview || state.demoMode;
  const [activeFilter, setActiveFilter] = useState<StageFilter>('current');
  const [query, setQuery] = useState('');
  const [searchScope, setSearchScope] = useState<OrderSearchScope>('all');
  const [openOrders, setOpenOrders] = useState<Array<{ id: number; layer: number; prescriptionId: number | null }>>([]);
  const [manualForms, setManualForms] = useState<Record<number, ManualPaymentForm>>({});
  const [submittingOrderId, setSubmittingOrderId] = useState<number | null>(null);
  const [receiptDrafts, setReceiptDrafts] = useState<Record<number, GoodsReceiptDraft>>({});
  const [paymentLinkBusyOrderId, setPaymentLinkBusyOrderId] = useState<number | null>(null);
  const [fulfilmentBusyRxId, setFulfilmentBusyRxId] = useState<number | null>(null);
  const [refundBusyOrderId, setRefundBusyOrderId] = useState<number | null>(null);
  const [quoteReviewBusyOrderId, setQuoteReviewBusyOrderId] = useState<number | null>(null);
  // Typed refund references, one per refund (see refundReferenceKey): a second prescription's
  // refund on the same order starts empty, not with the first one's reference.
  const [refundReferences, setRefundReferences] = useState<Record<string, string>>({});
  const [cancelOrderId, setCancelOrderId] = useState<number | null>(null);
  const [cancelNote, setCancelNote] = useState('');
  const [cancellationBusyOrderId, setCancellationBusyOrderId] = useState<number | null>(null);
  const [callCuraleafModal, setCallCuraleafModal] = useState<{ order: PatientOrder; prescriptionId: number | null; scope: 'selected' | 'order' } | null>(null);
  const [chaseDeliveryModal, setChaseDeliveryModal] = useState<{ order: PatientOrder; prescription?: Prescription; shipmentId?: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [handoutOrderId, setHandoutOrderId] = useState<number | null>(null);
  const [handoutPrescriptionId, setHandoutPrescriptionId] = useState<number | null>(null);
  const [handoutPartial, setHandoutPartial] = useState(false);
  const [handoutShipmentId, setHandoutShipmentId] = useState<string | undefined>(undefined);
  const [handoutBusy, setHandoutBusy] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [placementConfirmation, setPlacementConfirmation] = useState<{ orderId: number; message: string } | null>(null);
  const observedPlacements = useRef<Map<number, Set<number>> | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (cancelOrderId === null) return;
    const order = state.orders.find(candidate => candidate.id === cancelOrderId);
    if (order && orderPaymentAllowsManualCancellation(order)) return;
    setCancelOrderId(null);
    setCancelNote('');
  }, [cancelOrderId, state.orders]);

  useEffect(() => {
    const current = new Map(state.orders.map(order => [order.id, new Set(order.prescriptions.filter(prescription => prescription.placed).map(prescription => prescription.id))]));
    if (!observedPlacements.current) {
      observedPlacements.current = current;
      return;
    }
    for (const order of state.orders) {
      const previous = observedPlacements.current.get(order.id);
      if (!previous) continue;
      const newlyPlaced = order.prescriptions.filter(prescription => prescription.placed && !previous.has(prescription.id));
      const placement = newlyPlaced.find(prescription => prescription.placedAt)?.placedAt;
      const guidance = placement ? curaleafDeliveryGuidance(placement) : null;
      if (guidance) {
        const message = `Order placed with Curaleaf ✓ Expected at the pharmacy ${formatDeliveryDate(guidance.windowStart)} – ${formatDeliveryDate(guidance.windowEnd)}. We'll tell the patient it's ready only once your team books it in — no action needed until it arrives.`;
        setPlacementConfirmation({ orderId: order.id, message });
      }
    }
    observedPlacements.current = current;
  }, [state.orders]);

  useEffect(() => {
    if (!placementConfirmation) return;
    const timer = window.setTimeout(() => setPlacementConfirmation(null), 10_000);
    return () => window.clearTimeout(timer);
  }, [placementConfirmation]);

  const records = useMemo<OrderRecord[]>(() => state.orders
    .filter(order => order.organisationId === state.currentOrganisationId && order.payment.status !== 'none')
    .map(order => {
      const patient = order.patientId
        ? state.crm.find(candidate => candidate.organisationId === state.currentOrganisationId && candidate.id === order.patientId) ?? null
        : null;
      const resolvedStage = orderStage(order);
      return { order, patient, ...resolvedStage };
    })
    .sort((left, right) => {
      const priorityDifference = orderRecordPriority(left) - orderRecordPriority(right);
      return priorityDifference || right.order.date.getTime() - left.order.date.getTime();
    }), [state.crm, state.currentOrganisationId, state.orders]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return records.filter(record => {
      if (!recordMatchesFilter(record, activeFilter)) return false;
      if (!needle) return true;
      return searchFieldsFor(record, searchScope).filter(Boolean).join(' ').toLowerCase().includes(needle);
    });
  }, [activeFilter, query, records, searchScope]);

  // The board is the view and the dialog is opt-in, so nothing is auto-selected;
  // a selection only clears when that order leaves the current filter.
  useEffect(() => {
    setOpenOrders(current => current.filter(entry => filtered.some(record => record.order.id === entry.id)));
  }, [filtered]);



  useEffect(() => {
    const target = state.navigationTarget;
    if (target?.kind === 'order-filter') {
      setActiveFilter(target.filter);
      setQuery('');
      dispatch({ type: 'CLEAR_NAVIGATION_TARGET' });
      return;
    }
    if (target?.kind !== 'order') return;
    const targetRecord = findTargetOrder(records, target.key);
    if (targetRecord) {
      const orderId = targetRecord.order.id;
      setActiveFilter(['resolved', 'refunded'].includes(orderCancellationResolution(targetRecord.order)) ? 'cancelled' : 'current');
      setQuery('');
      setOpenOrders(current => {
        const layer = allocateRecordLayer();
        const existing = current.find(entry => entry.id === orderId);
        if (existing) return current.map(entry => entry.id === orderId ? { ...entry, layer } : entry);
        return [...current, { id: orderId, layer, prescriptionId: null }];
      });
    }
    dispatch({ type: 'CLEAR_NAVIGATION_TARGET' });
  }, [dispatch, records, state.navigationTarget]);

  const closeOrderRecord = (orderId: number) => {
    setOpenOrders(current => current.filter(entry => entry.id !== orderId));
  };

  const openOrderFromBoard = (orderId: number, prescriptionId: number | null) => {
    setOpenOrders([{ id: orderId, layer: allocateRecordLayer(), prescriptionId }]);
  };

  const topOpenOrder = openOrders.reduce<(typeof openOrders)[number] | null>((top, entry) => !top || entry.layer > top.layer ? entry : top, null);
  const selectedOrderId = topOpenOrder?.id ?? null;
  const selectedPrescriptionId = topOpenOrder?.prescriptionId ?? null;
  const handoutOrder = handoutOrderId === null ? null : records.find(record => record.order.id === handoutOrderId)?.order ?? null;
  const chaseBackdropRef = useModalFocus<HTMLDivElement>(Boolean(chaseDeliveryModal), () => setChaseDeliveryModal(null));
  const callBackdropRef = useModalFocus<HTMLDivElement>(Boolean(callCuraleafModal), () => setCallCuraleafModal(null));
  const handoutBackdropRef = useModalFocus<HTMLDivElement>(Boolean(handoutOrderId && handoutOrder), () => {
    if (handoutBusy) return;
    setHandoutOrderId(null);
    setHandoutPrescriptionId(null);
    setHandoutPartial(false);
    setHandoutShipmentId(undefined);
  });

  useEffect(() => {
    const openIds = new Set(openOrders.map(entry => entry.id));
    if (handoutOrderId !== null && !openIds.has(handoutOrderId)) {
      setHandoutOrderId(null);
      setHandoutPrescriptionId(null);
      setHandoutPartial(false);
      setHandoutShipmentId(undefined);
    }
    if (callCuraleafModal && !openIds.has(callCuraleafModal.order.id)) setCallCuraleafModal(null);
    if (chaseDeliveryModal && !openIds.has(chaseDeliveryModal.order.id)) setChaseDeliveryModal(null);
  }, [openOrders, handoutOrderId, callCuraleafModal, chaseDeliveryModal]);
  const outstandingValue = records.filter(record => orderCancellationResolution(record.order) === 'none' && record.stage === 'awaiting-payment').reduce((sum, record) => sum + record.order.payment.amount, 0);
  // Counted over the same live set the board shows, with the same lane function the
  // columns use, so a tile can never disagree with the column it describes.
  const liveRecords = records.filter(record => recordMatchesFilter(record, 'current'));
  const liveWorkItems = liveRecords.flatMap(record => buildPrescriptionWorkItems(record)).filter(prescriptionWorkItemIsLive);
  const filteredWorkItems = filtered.flatMap(record => buildPrescriptionWorkItems(record)).filter(prescriptionWorkItemIsLive);
  const liveLaneCount = (lane: OrderBoardLane) => liveWorkItems.filter(item => orderBoardLane(item.record) === lane).length;
  const activeCount = liveRecords.length;
  const activePrescriptionCount = liveWorkItems.filter(item => item.prescription).length;

  const filterCount = (filter: StageFilter) => records.filter(record => recordMatchesFilter(record, filter)).length;
  const cancellationNeedsAction = activeFilter === 'cancelled' ? filtered.filter(record => orderCancellationResolution(record.order) === 'needs-action') : [];
  const cancellationClosed = activeFilter === 'cancelled' ? filtered.filter(record => ['resolved', 'refunded'].includes(orderCancellationResolution(record.order))) : [];

  // Payment is one order-level work item. After payment, each prescription/PO gets its
  // own work item, so mixed orders can truthfully occupy more than one operational lane.
  const boardLanes = activeFilter === 'current'
    ? ORDER_BOARD_LANES
      .map(lane => {
        const items = filteredWorkItems
          .filter(item => orderBoardLane(item.record) === lane.key)
          .sort((left, right) => (lane.key === 'needs-action'
            ? orderRecordPriority(left.record) - orderRecordPriority(right.record)
            : orderLaneRank(left.record) - orderLaneRank(right.record)));
        // Sub-sections in the lane's own sort order. A lane with one section renders
        // flat — a heading that names the column it already sits in is noise.
        const sections: Array<{ key: string; label: string; rank: number; items: PrescriptionWorkItem[] }> = [];
        for (const item of items) {
          const section = orderBoardSection(item.record, lane.key, recordCardTag(item.record));
          const existing = sections.find(entry => entry.key === section.key);
          if (existing) existing.items.push(item);
          else sections.push({ ...section, items: [item] });
        }
        // Stable by first appearance, then by the section's own rank so earlier
        // pipeline waits sit above later ones inside the same lane.
        sections.sort((left, right) => left.rank - right.rank);
        return { ...lane, items, sections };
      })
      .filter(lane => lane.items.length > 0)
    : [];

  const applyCancellationResponse = (order: PatientOrder, record: Awaited<ReturnType<typeof requestPortalOrderCancellation>>) => {
    const moneyStillHeld = Boolean(order.payment.paidAt) && record.refund?.status !== 'completed' && record.paymentStatus !== 'refunded';
    const paymentStatus: PaymentStatus = ['paid', 'refund_required', 'refunded'].includes(record.paymentStatus) || (moneyStillHeld && record.paymentStatus === 'cancelled')
      ? 'paid'
      : record.paymentStatus === 'cancelled'
        ? 'cancelled'
        : 'sent';
    if (record.cancellation) {
      dispatch({
        type: 'SET_ORDER_CANCELLATION',
        orderId: order.id,
        cancellation: record.cancellation,
        curaleafCancellation: record.curaleafCancellation,
        lifecycleStatus: record.status,
        paymentStatus,
      });
    }
    dispatch({
      type: 'SET_QUOTE_REVIEW',
      orderId: order.id,
      quoteReview: record.quoteReview,
      refund: record.refund,
    });
  };

  /** `redraft` follows the cancellation with a new draft holding the same details. */
  const requestCancellation = async (order: PatientOrder, next?: 'redraft') => {
    if (cancellationBusyOrderId) return;
    setCancellationBusyOrderId(order.id);
    try {
      if (!sandboxPortal && isOpenPharmacyWorkspace(state.workspaceMode) && order.backendId) {
        const result = await requestPortalOrderCancellation(order.backendId, {
          organisationId: state.currentOrganisationId,
          reason: 'other',
          note: cancelNote.trim() || undefined,
        });
        applyCancellationResponse(order, result);
      } else {
        dispatch({ type: 'REQUEST_ORDER_CANCELLATION', orderId: order.id, reason: 'other', note: cancelNote.trim() || undefined });
      }
      if (order.patientId) dispatch({ type: 'LOG_INTERACTION', patientId: order.patientId, interactionType: 'Order cancellation requested', detail: `Cancellation requested for ${orderReference(order)}. ${order.payment.status === 'paid' ? 'Paid order requires pharmacy action.' : 'No settled patient payment recorded.'}` });
      const hasCuraleafOrder = orderRequiresCuraleafCancel(order);
      if (next === 'redraft' && !hasCuraleafOrder && order.payment.status !== 'paid') {
        dispatch({ type: 'START_DRAFT_FROM_ORDER', sourceOrderId: order.id });
        dispatch({ type: 'ADD_TOAST', message: `${orderReference(order)} cancelled. Its details are in a new draft: fix what was wrong, then send it.`, toastType: 'success' });
        setCancelOrderId(null);
        setCancelNote('');
        return;
      }
      dispatch({ type: 'ADD_TOAST', message: hasCuraleafOrder ? 'Cancellation opened. Contact Curaleaf and record their confirmation before refunding or reordering.' : order.payment.status === 'paid' ? 'Paid cancellation flagged for pharmacy refund action.' : unpaidCancellationConfirmation(order.payment.route), toastType: hasCuraleafOrder || order.payment.status === 'paid' ? 'warning' : 'success' });
      setCancelOrderId(null);
      setCancelNote('');
    } catch (error) {
      dispatch({ type: 'ADD_TOAST', message: error instanceof Error ? error.message : 'The cancellation could not be recorded.', toastType: 'error' });
    } finally { setCancellationBusyOrderId(null); }
  };

  const handleQuoteReviewResolve = async (order: PatientOrder, action: 'absorb' | 'refresh') => {
    if (quoteReviewBusyOrderId) return;
    const trainingLocal = sandboxPortal || !isOpenPharmacyWorkspace(state.workspaceMode) || !order.backendId;
    if (trainingLocal) {
      const review = order.quoteReview;
      if (action === 'refresh') {
        dispatch({ type: 'ADD_TOAST', message: `Quote still needs review for ${orderReference(order)}.`, toastType: 'warning' });
        return;
      }
      dispatch({
        type: 'SET_QUOTE_REVIEW',
        orderId: order.id,
        quoteReview: review
          ? { ...review, status: 'approved', approvedAt: new Date().toISOString(), approvalNote: 'Pharmacy absorbed the difference; patient payment unchanged.' }
          : undefined,
        dispensingFee: order.dispensingFee,
      });
      dispatch({
        type: 'ADD_TOAST',
        message: `Price change absorbed for ${orderReference(order)}. The patient payment is unchanged and placement will continue.`,
        toastType: 'success',
      });
      return;
    }
    setQuoteReviewBusyOrderId(order.id);
    try {
      const result = await resolvePortalQuoteReview(order.backendId!, {
        organisationId: state.currentOrganisationId,
        action,
      });
      dispatch({
        type: 'SET_QUOTE_REVIEW',
        orderId: order.id,
        quoteReview: result.order.quoteReview,
        refund: result.order.refund,
        resolution: result.order.resolution ?? undefined,
        dispensingFee: result.order.dispensingFeePence / 100,
      });
      const messages: Record<typeof action, string> = {
        absorb: `Price change absorbed for ${orderReference(order)}. Placement will continue.`,
        refresh: result.order.quoteReview && ['required', 'awaiting_top_up', 'awaiting_refund'].includes(result.order.quoteReview.status)
          ? `Quote still needs review for ${orderReference(order)}.`
          : `Quote rechecked for ${orderReference(order)}. Placement can continue.`,
      };
      dispatch({ type: 'ADD_TOAST', message: messages[action], toastType: action === 'refresh' && result.order.quoteReview?.status === 'required' ? 'warning' : 'success' });
    } catch (error) {
      dispatch({ type: 'ADD_TOAST', message: error instanceof Error ? error.message : 'The quote review could not be updated.', toastType: 'error' });
    } finally {
      setQuoteReviewBusyOrderId(null);
    }
  };

  const requestRefund = async (order: PatientOrder, composition: RefundRequestInput) => {
    if (order.refund || refundBusyOrderId) return false;
    setRefundBusyOrderId(order.id);
    try {
      let submittedMethod: NonNullable<PatientOrder['refund']>['method'] | null = null;
      if (!sandboxPortal && isOpenPharmacyWorkspace(state.workspaceMode) && order.backendId) {
        const refund = await createPortalOrderRefund(order.backendId, {
          organisationId: state.currentOrganisationId,
          reason: 'patient_cancelled',
          resolution: 'cancel',
          scope: composition.scope,
          amountPence: composition.amountPence,
          includedMedicineIds: composition.includedMedicineIds,
          dispensingPercent: composition.dispensingPercent,
          deliveryPercent: composition.deliveryPercent,
        });
        submittedMethod = refund.method;
        dispatch({ type: 'SET_ORDER_REFUND', orderId: order.id, refund });
      } else {
        dispatch({
          type: 'START_ORDER_REFUND',
          orderId: order.id,
          reason: 'patient_cancelled',
          resolution: 'cancel',
          amountPence: composition.amountPence,
          scope: composition.scope,
          lines: composeRefund(catalogFromPatientOrder(order), composition).lines,
        });
      }
      dispatch({
        type: 'ADD_TOAST',
        message: order.payment.route === 'worldpay'
          ? submittedMethod === 'worldpay_portal'
            ? `Worldpay API refund is unavailable for ${orderReference(order)}. Complete it in the Worldpay portal and record the reference.`
            : `Refund submitted to Worldpay for ${orderReference(order)}. Waiting for confirmation.`
          : `Refund started for ${orderReference(order)}. Add its reference once it’s done.`,
        toastType: 'warning',
      });
      return true;
    } catch (error) {
      dispatch({ type: 'ADD_TOAST', message: error instanceof Error ? error.message : 'The refund task could not be created.', toastType: 'error' });
      return false;
    } finally { setRefundBusyOrderId(null); }
  };

  // `target` is the refund the task shows: the order's own, or one prescription's.
  const confirmRefund = async (order: PatientOrder, target: OrderRefundState | undefined = order.refund) => {
    if (!target) return;
    const referenceKey = refundReferenceKey(order.id, target.id);
    const externalReference = refundReferences[referenceKey]?.trim();
    if (!externalReference || refundBusyOrderId) return;
    setRefundBusyOrderId(order.id);
    try {
      let recordedStatus: NonNullable<PatientOrder['refund']>['status'] = 'completed';
      if (target.prescriptionId) {
        // One prescription's refund is confirmed on its own; the order's payment stays open.
        const refund = !sandboxPortal && isOpenPharmacyWorkspace(state.workspaceMode) && order.backendId
          ? await confirmPrescriptionRefund(order.backendId, target.prescriptionId, target.id, externalReference)
          : { ...target, status: 'completed' as const, externalReference, confirmedAt: new Date().toISOString() };
        recordedStatus = refund.status;
        dispatch({ type: 'SET_ORDER_REFUND', orderId: order.id, refund });
      } else if (!sandboxPortal && isOpenPharmacyWorkspace(state.workspaceMode) && order.backendId) {
        const refund = await confirmPortalOrderRefund(order.backendId, target.id, { organisationId: state.currentOrganisationId, externalReference });
        recordedStatus = refund.status;
        dispatch({ type: 'SET_ORDER_REFUND', orderId: order.id, refund });
        if (order.quoteReview) {
          dispatch({
            type: 'SET_QUOTE_REVIEW',
            orderId: order.id,
            quoteReview: undefined,
            refund,
          });
        }
      } else {
        dispatch({ type: 'CONFIRM_ORDER_REFUND', orderId: order.id, externalReference });
      }
      dispatch({
        type: 'ADD_TOAST',
        message: recordedStatus === 'completed'
          ? `Refund verified for ${orderReference(order)}.`
          : recordedStatus === 'reconciliation_required'
            ? `Refund reference recorded for ${orderReference(order)}, but finance reconciliation is required.`
            : `Refund reference recorded for ${orderReference(order)} and is being verified.`,
        toastType: recordedStatus === 'completed' ? 'success' : 'warning',
      });
      // Recorded: this refund's typed reference is spent. A failed attempt keeps it for a retry.
      setRefundReferences(current => {
        const next = { ...current };
        delete next[referenceKey];
        return next;
      });
    } catch (error) {
      dispatch({ type: 'ADD_TOAST', message: error instanceof Error ? error.message : 'The refund could not be confirmed.', toastType: 'error' });
    } finally { setRefundBusyOrderId(null); }
  };
  const updateManualForm = (orderId: number, patch: Partial<ManualPaymentForm>) => setManualForms(current => ({
    ...current,
    [orderId]: { ...(current[orderId] ?? DEFAULT_MANUAL_FORM), ...patch },
  }));
  const receiptDraftFor = (prescription: Prescription): GoodsReceiptDraft => receiptDrafts[prescription.id] ?? {
    quantities: Object.fromEntries(prescription.items.map(item => [
      item.productId,
      prescription.receivedItems?.find(received => received.productId === item.productId)?.quantityReceived ?? 0,
    ])),
    batches: Object.fromEntries(prescription.items.map(item => [item.productId, ''])),
    expiries: Object.fromEntries(prescription.items.map(item => [item.productId, ''])),
    note: prescription.goodsInNote ?? '',
  };

  const handleRecordManualPayment = async (order: PatientOrder) => {
    const form = manualForms[order.id] ?? DEFAULT_MANUAL_FORM;
    if (!form.confirmed) return;
    setSubmittingOrderId(order.id);
    try {
      if (!sandboxPortal && isOpenPharmacyWorkspace(state.workspaceMode)) {
        if (!order.backendId) throw new Error('This order has not finished saving. Refresh and try again.');
        if (!form.reference.trim()) throw new Error('Enter the receipt reference for this payment.');
        const tender = ({ 'epos-card': 'epos', cash: 'cash', 'bank-transfer': 'bank_transfer', other: 'other' } as const)[form.tender];
        await recordPortalManualPayment(order.backendId, {
          organisationId: state.currentOrganisationId,
          amountPence: Math.round(order.payment.amount * 100),
          tender,
          reference: form.reference.trim(),
          notes: form.notes.trim() || undefined,
        });
        dispatch({ type: 'RECORD_MANUAL_PAYMENT', orderId: order.id, tender: form.tender, reference: form.reference, notes: form.notes });
        dispatch({ type: 'ADD_TOAST', message: 'Payment recorded. Order processing will continue.', toastType: 'success' });
      } else {
        dispatch({ type: 'RECORD_MANUAL_PAYMENT', orderId: order.id, tender: form.tender, reference: form.reference, notes: form.notes });
        dispatch({ type: 'ADD_TOAST', message: 'Demo payment recorded. Nothing was sent.', toastType: 'info' });
      }
    } catch (error) {
      dispatch({ type: 'ADD_TOAST', message: error instanceof Error ? error.message : 'Payment could not be recorded.', toastType: 'error' });
    } finally {
      setSubmittingOrderId(null);
    }
  };

  const handleGoodsReceipt = async (order: PatientOrder, prescription: Prescription, complete: boolean, shipmentId?: string) => {
    const draft = receiptDraftFor(prescription);
    const selectedConsignment = (shipmentId ?? prescription.shipmentId ?? prescription.shipmentIds?.[0])
      ? prescription.shipments?.find(shipment => shipment.id === (shipmentId ?? prescription.shipmentId ?? prescription.shipmentIds?.[0]))
      : prescription.shipments?.[0];
    const consignmentPacksFor = (productId: string) => {
      const fromShipment = selectedConsignment?.items?.filter(item => item.productId === productId).reduce((sum, item) => sum + Number(item.packCount || 0), 0) ?? 0;
      if (fromShipment > 0) return fromShipment;
      return prescription.fulfilmentLines?.find(line => line.productId === productId)?.shipped ?? 0;
    };
    const lines = prescription.items.map(item => {
      const shipped = consignmentPacksFor(item.productId);
      const accepted = complete ? shipped : Math.max(0, Math.min(shipped || item.qty, Math.floor(draft.quantities[item.productId] ?? 0)));
      return {
        productId: item.productId,
        quantityReceived: accepted,
      };
    });
    const anyReceived = lines.some(line => line.quantityReceived > 0);
    const consignmentTotal = prescription.items.reduce((sum, item) => sum + consignmentPacksFor(item.productId), 0);
    const allConsignmentReceived = consignmentTotal > 0 && prescription.items.every(item =>
      (lines.find(line => line.productId === item.productId)?.quantityReceived ?? 0) >= consignmentPacksFor(item.productId),
    );
    if (!complete && !anyReceived) {
      dispatch({ type: 'ADD_TOAST', message: 'Enter at least one received pack before saving a partial delivery.', toastType: 'warning' });
      return;
    }
    if (!complete && allConsignmentReceived) {
      dispatch({ type: 'ADD_TOAST', message: 'All arriving packs are present. Use Accept Delivery instead.', toastType: 'info' });
      return;
    }
    setFulfilmentBusyRxId(prescription.id);
    try {
      if (!sandboxPortal && isOpenPharmacyWorkspace(state.workspaceMode)) {
        const targetShipmentId = shipmentId ?? prescription.shipmentId ?? prescription.shipmentIds?.[0];
        if (!targetShipmentId || !order.backendId) {
          throw new Error('This consignment is not linked to the order yet. Refresh and try again.');
        }
        await recordPortalGoodsReceipt(targetShipmentId, {
          organisationId: state.currentOrganisationId,
          orderId: order.backendId,
          items: prescription.items.map(item => ({
            productId: item.productId,
            expectedQuantity: consignmentPacksFor(item.productId),
            receivedQuantity: lines.find(line => line.productId === item.productId)?.quantityReceived ?? 0,
            batchNumber: null,
            expiryDate: null,
            issue: 'none',
          })),
        });
      }
      dispatch({ type: 'RECORD_GOODS_RECEIPT', orderId: order.id, rxId: prescription.id, lines, note: draft.note });
      // Check-in is the ready-to-collect decision — there is no second button. The
      // server queues the patient email from the same goods-receipt call; this keeps
      // the training workspace, which has no server, on the identical flow.
      if (anyReceived) dispatch({ type: 'MARK_READY_FOR_COLLECTION', orderId: order.id, rxId: prescription.id, shipmentId: shipmentId ?? prescription.shipmentId ?? prescription.shipmentIds?.[0] });
      setReceiptDrafts(current => ({ ...current, [prescription.id]: { ...draft, quantities: Object.fromEntries(lines.map(line => [line.productId, line.quantityReceived])), note: draft.note } }));
      const notice = collectionEmailNotice(new Date());
      dispatch({
        type: 'ADD_TOAST',
        message: `${complete ? 'Consignment checked in' : 'Partial check-in saved'}. ${notice.summary}.`,
        toastType: 'success',
      });
    } catch (error) {
      dispatch({ type: 'ADD_TOAST', message: error instanceof Error ? error.message : 'The delivery receipt could not be saved.', toastType: 'error' });
    } finally {
      setFulfilmentBusyRxId(null);
    }
  };

  const handleOrderHandout = async (order: PatientOrder, prescriptionId: number | null, partial = false, shipmentId?: string) => {
    if (handoutBusy) return;
    const targetPrescription = prescriptionId === null ? null : order.prescriptions.find(prescription => prescription.id === prescriptionId) ?? null;
    const prescriptionScoped = Boolean(targetPrescription && order.prescriptions.length > 1);
    const effectivePartial = partial || prescriptionScoped;
    // Supply completeness and collection are separate questions: packs already on the
    // dispensary shelf must never look like stock the supplier still owes.
    const supplyIncomplete = targetPrescription ? prescriptionSupplyIncomplete(targetPrescription) : orderSupplyIncomplete(order);
    if (!effectivePartial && supplyIncomplete) {
      dispatch({ type: 'ADD_TOAST', message: 'Remaining packs are still awaiting dispatch. Use partial handover for arrived packs only.', toastType: 'warning' });
      return;
    }
    setHandoutBusy(true);
    try {
      if (!sandboxPortal && isOpenPharmacyWorkspace(state.workspaceMode)) {
        if (!order.backendId) throw new Error('This order has not finished saving. Refresh and try again.');
        await handoutPortalOrder(order.backendId, {
          organisationId: state.currentOrganisationId,
          partial: effectivePartial,
          shipmentId,
          prescriptionId: targetPrescription?.backendId,
        });
      }
      dispatch({ type: 'HANDOUT_ORDER', orderId: order.id, rxId: targetPrescription?.id, partial: effectivePartial, shipmentId });
      dispatch({
        type: 'ADD_TOAST',
        message: effectivePartial
          ? `${targetPrescription ? 'Prescription handover' : 'Partial handover'} recorded. Other active prescriptions and remaining packs stay open.`
          : 'Handover recorded. The order is now completed.',
        toastType: 'success',
      });
      setHandoutOrderId(null);
      setHandoutPrescriptionId(null);
      if (!effectivePartial && !supplyIncomplete) setActiveFilter('completed');
    } catch (error) {
      dispatch({ type: 'ADD_TOAST', message: error instanceof Error ? error.message : 'The handover could not be recorded.', toastType: 'error' });
    } finally {
      setHandoutBusy(false);
    }
  };

  const handlePaymentLinkResend = async (order: PatientOrder) => {
    if (sandboxPortal || !isOpenPharmacyWorkspace(state.workspaceMode) || !order.backendId || paymentLinkBusyOrderId) return;
    setPaymentLinkBusyOrderId(order.id);
    try {
      const session = await resendWorldpayPaymentLink(order.backendId, { organisationId: state.currentOrganisationId });
      const provider = session.provider as { url?: string; _links?: { redirect?: { href?: string } } };
      const paymentUrl = provider.url ?? provider._links?.redirect?.href;
      if (paymentUrl) await navigator.clipboard.writeText(paymentUrl).catch(() => undefined);
      dispatch({ type: 'ADD_TOAST', message: paymentUrl ? 'The old link was voided; the fresh 72-hour link was copied.' : 'The old link was voided and a fresh payment generation was issued.', toastType: 'success' });
    } catch (error) {
      dispatch({ type: 'ADD_TOAST', message: error instanceof Error ? error.message : 'The payment link could not be reissued.', toastType: 'error' });
    } finally { setPaymentLinkBusyOrderId(null); }
  };

  const handleManualPlace = async (order: PatientOrder, prescription: Prescription) => {
    if (sandboxPortal || !isOpenPharmacyWorkspace(state.workspaceMode) || !order.backendId || !prescription.backendId) return;
    setFulfilmentBusyRxId(prescription.id);
    try {
      await placePrescriptionManually(order.backendId, prescription.backendId, state.currentOrganisationId);
      dispatch({ type: 'ADD_TOAST', message: 'Manual placement was requested and recorded in the audit trail.', toastType: 'success' });
    } catch (error) {
      dispatch({ type: 'ADD_TOAST', message: error instanceof Error ? error.message : 'The prescription could not be placed.', toastType: 'error' });
    } finally { setFulfilmentBusyRxId(null); }
  };

  // Tiles speak the lane language and only appear when they have something to report,
  // so an empty queue costs no screen space instead of showing a decorative zero.
  const tiles = [
    { key: 'needs-action', label: 'Needs Action', value: String(liveLaneCount('needs-action')), icon: LANE_ICONS['needs-action']!, tone: 'warning', show: liveLaneCount('needs-action') > 0 },
    { key: 'outstanding', label: 'Awaiting Payment', value: money(outstandingValue), icon: LANE_ICONS['awaiting-payment']!, tone: 'warning', show: liveLaneCount('awaiting-payment') > 0 },
    { key: 'in-fulfilment', label: 'With Curaleaf', value: String(liveLaneCount('curaleaf')), icon: LANE_ICONS.curaleaf!, tone: 'primary', show: liveLaneCount('curaleaf') > 0 },
    { key: 'delivery', label: 'Delivery', value: String(liveLaneCount('delivery')), icon: LANE_ICONS.delivery!, tone: 'primary', show: liveLaneCount('delivery') > 0 },
    { key: 'ready', label: 'Ready to Collect', value: String(liveLaneCount('ready')), icon: LANE_ICONS.ready!, tone: 'success', show: liveLaneCount('ready') > 0 },
  ].filter(tile => tile.show);
  const callModalPrescriptions = callCuraleafModal
    ? callCuraleafModal.scope === 'selected' && callCuraleafModal.prescriptionId !== null
      ? callCuraleafModal.order.prescriptions.filter(prescription => prescription.id === callCuraleafModal.prescriptionId)
      : callCuraleafModal.order.prescriptions
    : [];

  return (
    <div className="page-body order-crm" data-tour="orders-board">
      {/* One tile per lane that currently holds work, plus the money still outstanding.
          Label and number only — the lane headings below carry the explanation. */}
      <section className="order-crm-summary order-crm-summary--compact" aria-label="Order pipeline summary">
        <p className="order-crm-summary__total">
          <strong>{activeCount}</strong> live order{activeCount === 1 ? '' : 's'}
          {activePrescriptionCount ? <span> · {activePrescriptionCount} prescription work item{activePrescriptionCount === 1 ? '' : 's'}</span> : null}
        </p>
        {tiles.length ? (
          <div className="order-crm-summary__tiles">
            {tiles.map(tile => (
              <SummaryMetric key={tile.key} label={tile.label} value={tile.value} icon={tile.icon} tone={tile.tone} />
            ))}
          </div>
        ) : null}
      </section>

      <section className="order-crm-controls">
        <div className="order-crm-search">
          <Search size={15} />
          <input
            type="search"
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder={searchScope === 'all' ? 'Search patient, order, prescription or PO reference' : `Search ${ORDER_SEARCH_SCOPES.find(scope => scope.key === searchScope)?.label.toLowerCase()}`}
            aria-label="Search orders"
          />
        </div>
        {/* The scope pills are a refinement of a search in progress, not permanent
            chrome. Searching defaults to every field, so they only appear once
            there is something to narrow. */}
        {query.trim() ? (
        <div className="order-search-scope" role="group" aria-label="Search field">
          {ORDER_SEARCH_SCOPES.map(scope => (
            <button
              type="button"
              key={scope.key}
              aria-pressed={searchScope === scope.key}
              className={searchScope === scope.key ? 'is-on' : ''}
              onClick={() => setSearchScope(scope.key)}
            >
              {scope.label}
            </button>
          ))}
        </div>
        ) : null}
        <OrderFilterControl activeFilter={activeFilter} filterCount={filterCount} onChange={setActiveFilter} />
      </section>

      {filtered.length ? (
        activeFilter === 'current' ? (
          <div className={`crm-lane-board order-board crm-lane-board--count-${boardLanes.length}`}>
            {boardLanes.map(lane => (
              <section className={`crm-lane crm-lane--${lane.key}`} key={lane.key} aria-label={`${lane.label}, ${lane.items.length} work item${lane.items.length === 1 ? '' : 's'}`}>
                <LaneHeader laneKey={lane.key} label={lane.label} detail={lane.detail} note={lane.note} count={lane.items.length} />
                <div className="crm-lane__rows">
                  {lane.sections.length > 1 || lane.alwaysShowSections
                    ? lane.sections.map(section => (
                      <div className="crm-lane__section" key={section.key} role="group" aria-label={`${section.label}, ${section.items.length} work item${section.items.length === 1 ? '' : 's'}`}>
                        <h3><span>{section.label}</span><b>{section.items.length}</b></h3>
                        {section.items.map(item => (
                          <OrderListRow key={item.key} item={item} selected={selectedOrderId === item.sourceOrder.id && selectedPrescriptionId === (item.prescription?.id ?? null)} now={now} laneLabel={lane.label} sectionKey={section.key} onSelect={() => openOrderFromBoard(item.sourceOrder.id, item.prescription?.id ?? null)} />
                        ))}
                      </div>
                    ))
                    : lane.items.map(item => (
                      <OrderListRow key={item.key} item={item} selected={selectedOrderId === item.sourceOrder.id && selectedPrescriptionId === (item.prescription?.id ?? null)} now={now} laneLabel={lane.label} onSelect={() => openOrderFromBoard(item.sourceOrder.id, item.prescription?.id ?? null)} />
                    ))}
                </div>
              </section>
            ))}
          </div>
        ) : (
          <div className={`crm-lane-board order-board${activeFilter === 'cancelled' ? '' : ' crm-lane-board--single'}`}>
            {(activeFilter === 'cancelled'
              ? [
                { key: 'needs-action', label: 'Needs Action', detail: 'Supplier or refund follow-up', records: cancellationNeedsAction },
                { key: 'resolved', label: 'Resolved & Refunded', detail: 'Closed order history', records: cancellationClosed },
              ].filter(lane => lane.records.length > 0)
              : [{ key: 'all', label: FILTER_LABELS[activeFilter], detail: `${filtered.length} result${filtered.length === 1 ? '' : 's'}`, records: filtered }]
            ).map(lane => (
              <section className={`crm-lane crm-lane--${lane.key}`} key={lane.key} aria-label={`${lane.label}, ${lane.records.length} order${lane.records.length === 1 ? '' : 's'}`}>
                <LaneHeader laneKey={lane.key} label={lane.label} detail={lane.detail} count={lane.records.length} />
                <div className="crm-lane__rows">
                  {lane.records.map(record => (
                    <OrderListRow key={record.order.id} item={buildPrescriptionWorkItems(record)[0]!} selected={selectedOrderId === record.order.id} now={now} laneLabel={lane.label} onSelect={() => openOrderFromBoard(record.order.id, null)} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )
      ) : <div className="order-crm-empty"><Package size={26} /><strong>No orders in this stage</strong><span>Try another filter or search term.</span></div>}

      {openOrders.map(entry => {
        const record = records.find(item => item.order.id === entry.id);
        if (!record) return null;
        return (
          <RecordDialog key={entry.id} label={`Order ${orderReference(record.order)}`} layer={entry.layer} onClose={() => closeOrderRecord(entry.id)}>
            <OrderDetail
              record={record}
              selectedPrescriptionId={entry.prescriptionId}
              onSelectPrescription={prescriptionId => setOpenOrders(current => current.map(item => item.id === entry.id ? { ...item, prescriptionId } : item))}
              now={now}
              placementConfirmation={placementConfirmation?.orderId === record.order.id ? placementConfirmation.message : null}
              handoutBusy={handoutBusy}
              onOpenHandout={(prescription, partial, shipmentId) => {
                setHandoutPartial(partial);
                setHandoutShipmentId(shipmentId);
                setHandoutPrescriptionId(prescription.id);
                setHandoutOrderId(record.order.id);
              }}
              manualForm={manualForms[record.order.id] ?? DEFAULT_MANUAL_FORM}
              onManualFormChange={patch => updateManualForm(record.order.id, patch)}
              onRecordManual={() => void handleRecordManualPayment(record.order)}
              onRedo={() => {
                const existingDraft = state.orders.find(order => order.organisationId === state.currentOrganisationId
                  && order.payment.status === 'none'
                  && order.redoContext?.originalOrderId === record.order.id
                  && order.redoContext?.originalPrescriptionId === (entry.prescriptionId ?? undefined));
                dispatch({ type: 'START_REDO_ORDER', sourceOrderId: record.order.id, prescriptionId: entry.prescriptionId ?? undefined });
                dispatch({ type: 'ADD_TOAST', message: existingDraft ? `Opened existing replacement ${orderReference(existingDraft)}.` : `Started a replacement draft for ${orderReference(record.order)}.`, toastType: 'info' });
              }}
              busy={submittingOrderId === record.order.id}
              fulfilmentBusyRxId={fulfilmentBusyRxId}
              onConfirmDelivery={(prescription, shipmentId) => void handleGoodsReceipt(record.order, prescription, true, shipmentId)}
              onCallCuraleaf={prescription => setCallCuraleafModal({ order: record.order, prescriptionId: prescription?.id ?? null, scope: prescription ? 'selected' : 'order' })}
              onManualPlace={prescription => void handleManualPlace(record.order, prescription)}
              onPaymentLinkResend={() => void handlePaymentLinkResend(record.order)}
              paymentLinkBusy={paymentLinkBusyOrderId === record.order.id}
              refundReferenceFor={refundId => refundReferences[refundReferenceKey(record.order.id, refundId)] ?? ''}
              onRefundReferenceChange={(refundId, value) => setRefundReferences(current => ({ ...current, [refundReferenceKey(record.order.id, refundId)]: value }))}
              onRequestRefund={composition => requestRefund(record.order, composition)}
              onConfirmRefund={refund => void confirmRefund(record.order, refund)}
              refundBusy={refundBusyOrderId === record.order.id}
              quoteReviewBusy={quoteReviewBusyOrderId === record.order.id}
              onQuoteReviewResolve={action => void handleQuoteReviewResolve(record.order, action)}
              cancellationEditorOpen={cancelOrderId === record.order.id}
              cancellationNote={cancelNote}
              cancellationBusy={cancellationBusyOrderId === record.order.id}
              onOpenCancellation={() => { setCancelOrderId(record.order.id); setCancelNote(''); }}
              onCloseCancellation={() => { setCancelOrderId(null); setCancelNote(''); }}
              onCancellationNoteChange={setCancelNote}
              onRequestCancellation={() => void requestCancellation(record.order)}
              onRequestRedraft={record.order.patientId && state.crm.some(patient => patient.id === record.order.patientId && patient.organisationId === state.currentOrganisationId && canCreateOrderForPatient(patient))
                ? () => void requestCancellation(record.order, 'redraft')
                : undefined}
              onChaseDelivery={(prescription, shipmentId) => setChaseDeliveryModal({ order: record.order, prescription, shipmentId })}
            />
          </RecordDialog>
        );
      })}
      {chaseDeliveryModal ? createPortal(
        <div ref={chaseBackdropRef} className="order-handout-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setChaseDeliveryModal(null); }}>
          <section className="curaleaf-call-modal" role="dialog" aria-modal="true" aria-labelledby="chase-curaleaf-title">
            <header className="curaleaf-call-modal__header">
              <div className="curaleaf-call-modal__header-left">
                <span className="curaleaf-call-modal__icon-pill"><PhoneCall size={20} /></span>
                <div className="curaleaf-call-modal__header-titles">
                  <span className="curaleaf-call-modal__eyebrow">Delivery & Transit Support</span>
                  <h2 id="chase-curaleaf-title" className="curaleaf-call-modal__title">Chase Delivery / Report Issue with Curaleaf</h2>
                </div>
              </div>
              <button type="button" className="curaleaf-call-modal__close" onClick={() => setChaseDeliveryModal(null)} aria-label="Close">
                <X size={18} />
              </button>
            </header>

            <p className="curaleaf-call-modal__desc">
              Contact Curaleaf Customer Services to chase this dispatched consignment or report transit discrepancies (short shipment, damaged packaging, or missing items):
            </p>

            <div className="curaleaf-call-modal__phone-card">
              <div className="curaleaf-call-modal__phone-info">
                <span className="curaleaf-call-modal__phone-label">Curaleaf Dispatch & Pharmacy Support</span>
                <strong className="curaleaf-call-modal__phone-number">0113 873 0000</strong>
              </div>
              <a href="tel:01138730000" className="curaleaf-call-modal__call-btn">
                <Phone size={13} /> Call Now
              </a>
            </div>

            <div className="curaleaf-call-modal__refs-card">
              <div className="curaleaf-call-modal__ref-item">
                <span className="curaleaf-call-modal__ref-label">PO Reference</span>
                <div className="curaleaf-call-modal__ref-value-row">
                  <code className="curaleaf-call-modal__ref-code">
                    {chaseDeliveryModal.prescription?.purchaseOrderId ?? chaseDeliveryModal.order.prescriptions.find(p => p.purchaseOrderId)?.purchaseOrderId ?? 'No Curaleaf PO created'}
                  </code>
                  <button
                    type="button"
                    className={`curaleaf-call-modal__copy-btn${copiedKey === 'chasePoRef' ? ' curaleaf-call-modal__copy-btn--copied' : ''}`}
                    disabled={!chaseDeliveryModal.prescription?.purchaseOrderId && !chaseDeliveryModal.order.prescriptions.some(p => p.purchaseOrderId)}
                    onClick={() => {
                      const ref = chaseDeliveryModal.prescription?.purchaseOrderId ?? chaseDeliveryModal.order.prescriptions.find(p => p.purchaseOrderId)?.purchaseOrderId;
                      if (!ref) return;
                      void navigator.clipboard.writeText(String(ref));
                      setCopiedKey('chasePoRef');
                      window.setTimeout(() => setCopiedKey(null), 2000);
                    }}
                  >
                    {copiedKey === 'chasePoRef' ? <Check size={11} /> : <Copy size={11} />}
                    {copiedKey === 'chasePoRef' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>

              {chaseDeliveryModal.shipmentId ? (
                <div className="curaleaf-call-modal__ref-item">
                  <span className="curaleaf-call-modal__ref-label">Consignment / Shipment ID</span>
                  <div className="curaleaf-call-modal__ref-value-row">
                    <code className="curaleaf-call-modal__ref-code">{chaseDeliveryModal.shipmentId}</code>
                    <button
                      type="button"
                      className={`curaleaf-call-modal__copy-btn${copiedKey === 'chaseShp' ? ' curaleaf-call-modal__copy-btn--copied' : ''}`}
                      onClick={() => {
                        void navigator.clipboard.writeText(chaseDeliveryModal.shipmentId || '');
                        setCopiedKey('chaseShp');
                        window.setTimeout(() => setCopiedKey(null), 2000);
                      }}
                    >
                      {copiedKey === 'chaseShp' ? <Check size={11} /> : <Copy size={11} />}
                      {copiedKey === 'chaseShp' ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
              ) : null}

              <div className="curaleaf-call-modal__ref-item">
                <span className="curaleaf-call-modal__ref-label">Order Number</span>
                <div className="curaleaf-call-modal__ref-value-row">
                  <code className="curaleaf-call-modal__ref-code">{orderReference(chaseDeliveryModal.order)}</code>
                  <button
                    type="button"
                    className={`curaleaf-call-modal__copy-btn${copiedKey === 'chaseOrderNum' ? ' curaleaf-call-modal__copy-btn--copied' : ''}`}
                    onClick={() => {
                      void navigator.clipboard.writeText(orderReference(chaseDeliveryModal.order));
                      setCopiedKey('chaseOrderNum');
                      window.setTimeout(() => setCopiedKey(null), 2000);
                    }}
                  >
                    {copiedKey === 'chaseOrderNum' ? <Check size={11} /> : <Copy size={11} />}
                    {copiedKey === 'chaseOrderNum' ? 'Copied' : 'Copy'}
                  </button>
                </div>
              </div>
            </div>

            <div className="curaleaf-call-modal__guidance">
              <Info size={16} />
              <span>
                Quote the <strong>PO Reference</strong> and <strong>Consignment ID</strong> to Curaleaf Customer Services so they can instantly locate the courier manifest with Polar Speed / DX.
              </span>
            </div>

            <footer className="curaleaf-call-modal__footer">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setChaseDeliveryModal(null)}><Check size={13} /> Done</button>
            </footer>
          </section>
        </div>,
        document.body,
      ) : null}
      {callCuraleafModal ? createPortal(
        <div ref={callBackdropRef} className="order-handout-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget) setCallCuraleafModal(null); }}>
          <section className="curaleaf-call-modal" role="dialog" aria-modal="true" aria-labelledby="call-curaleaf-title">
            <header className="curaleaf-call-modal__header">
              <div className="curaleaf-call-modal__header-left">
                <span className="curaleaf-call-modal__icon-pill"><PhoneCall size={20} /></span>
                <div className="curaleaf-call-modal__header-titles">
                  <span className="curaleaf-call-modal__eyebrow">Supplier Cancellation</span>
                  <h2 id="call-curaleaf-title" className="curaleaf-call-modal__title">Call Curaleaf to cancel</h2>
                </div>
              </div>
              <button type="button" className="curaleaf-call-modal__close" onClick={() => setCallCuraleafModal(null)} aria-label="Close">
                <X size={18} />
              </button>
            </header>

            <p className="curaleaf-call-modal__desc">
              Contact Curaleaf Customer Services if the patient changes their mind or the pharmacy needs an active prescription or purchase order cancelled. Choose the affected scope, then quote the references below.
            </p>

            {callCuraleafModal.order.prescriptions.length > 1 ? (
              <div className="curaleaf-call-modal__scope" role="group" aria-label="Cancellation call scope">
                <button type="button" aria-pressed={callCuraleafModal.scope === 'selected'} className={callCuraleafModal.scope === 'selected' ? 'is-selected' : ''} onClick={() => setCallCuraleafModal({ ...callCuraleafModal, scope: 'selected', prescriptionId: callCuraleafModal.prescriptionId ?? callCuraleafModal.order.prescriptions[0]?.id ?? null })}>Selected Prescription</button>
                <button type="button" aria-pressed={callCuraleafModal.scope === 'order'} className={callCuraleafModal.scope === 'order' ? 'is-selected' : ''} onClick={() => setCallCuraleafModal({ ...callCuraleafModal, scope: 'order' })}>Whole Order</button>
              </div>
            ) : null}

            <div className="curaleaf-call-modal__phone-card">
              <div className="curaleaf-call-modal__phone-info">
                <span className="curaleaf-call-modal__phone-label">Curaleaf Customer Support</span>
                <strong className="curaleaf-call-modal__phone-number">0113 873 0000</strong>
              </div>
              <a href="tel:01138730000" className="curaleaf-call-modal__call-btn">
                <Phone size={13} /> Call Now
              </a>
            </div>

            <div className="curaleaf-call-modal__refs-card">
              {callModalPrescriptions.flatMap(prescription => {
                const index = callCuraleafModal.order.prescriptions.findIndex(candidate => candidate.id === prescription.id);
                return [
                { key: `cancel-reference-${prescription.id}`, label: `Prescription ${index + 1} reference`, value: prescriptionReference(callCuraleafModal.order, callCuraleafModal.order.prescriptions.indexOf(prescription)), missing: 'Not recorded' },
                { key: `cancel-po-${prescription.id}`, label: `Prescription ${index + 1} PO`, value: prescription.purchaseOrderId, missing: 'No Curaleaf PO created' },
                { key: `cancel-serial-${prescription.id}`, label: `Prescription ${index + 1} serial`, value: prescription.serialNumber, missing: 'Not recorded' },
              ]; }).map(reference => (
                <div className="curaleaf-call-modal__ref-item" key={reference.key}>
                  <span className="curaleaf-call-modal__ref-label">{reference.label}</span>
                  <div className="curaleaf-call-modal__ref-value-row">
                    <code className="curaleaf-call-modal__ref-code">{reference.value ?? reference.missing}</code>
                    <button
                      type="button"
                      className={`curaleaf-call-modal__copy-btn${copiedKey === reference.key ? ' curaleaf-call-modal__copy-btn--copied' : ''}`}
                      disabled={!reference.value}
                      aria-label={`Copy ${reference.label}`}
                      onClick={() => {
                        if (!reference.value) return;
                        void navigator.clipboard.writeText(reference.value);
                        setCopiedKey(reference.key);
                        window.setTimeout(() => setCopiedKey(null), 2000);
                      }}
                    >
                      {copiedKey === reference.key ? <Check size={11} /> : <Copy size={11} />}
                      {copiedKey === reference.key ? 'Copied' : 'Copy'}
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div className="curaleaf-call-modal__guidance">
              <Info size={16} />
              <span>
                Calling does not change this HHH order. It stays in its current stage until the platform observes Curaleaf’s cancelled prescription or purchase order. It then moves to Needs action for replacement or cancellation and refund.
              </span>
            </div>

            <footer className="curaleaf-call-modal__footer">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setCallCuraleafModal(null)}><Check size={13} /> Done</button>
            </footer>
          </section>
        </div>,
        document.body,
      ) : null}
      {handoutOrderId && handoutOrder ? createPortal(
        <div ref={handoutBackdropRef} className="order-handout-backdrop" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !handoutBusy) { setHandoutOrderId(null); setHandoutPrescriptionId(null); setHandoutPartial(false); setHandoutShipmentId(undefined); } }}>
          <section className="order-handout-dialog" role="alertdialog" aria-modal="true" aria-labelledby="order-handout-title" aria-describedby="order-handout-description">
            <span className="order-handout-dialog__icon"><PackageCheck size={22} /></span>
            <div>
              <small>Patient handover</small>
              <h2 id="order-handout-title">{handoutOrder.prescriptions.length > 1 ? `Confirm prescription ${Math.max(1, handoutOrder.prescriptions.findIndex(prescription => prescription.id === handoutPrescriptionId) + 1)} handover` : handoutPartial ? 'Confirm partial handover to the patient' : 'Confirm the medicine has been handed to the patient'}</h2>
              <p id="order-handout-description">
                {handoutOrder.prescriptions.length > 1
                  ? `This records only the selected prescription’s ready consignment for ${orderReference(handoutOrder)}. Other prescriptions remain in their current stages.`
                  : handoutPartial
                  ? `This records handover of arrived packs only for ${orderReference(handoutOrder)}. Remaining packs are still awaiting dispatch.`
                  : `This completes ${orderReference(handoutOrder)} and records the handover in the audit trail.`}
              </p>
            </div>
            <footer>
              <button type="button" className="btn btn-secondary btn-sm" disabled={handoutBusy} onClick={() => { setHandoutOrderId(null); setHandoutPrescriptionId(null); setHandoutPartial(false); setHandoutShipmentId(undefined); }}><X size={13} /> Cancel</button>
              <button type="button" className="btn btn-primary btn-sm" disabled={handoutBusy} onClick={() => void handleOrderHandout(handoutOrder, handoutPrescriptionId, handoutPartial, handoutShipmentId)}>
                <Check size={13} /> {handoutBusy ? 'Recording Handover…' : handoutOrder.prescriptions.length > 1 ? 'Confirm Prescription Handover' : handoutPartial ? 'Confirm Partial Handover' : 'Confirm Handover'}
              </button>
            </footer>
          </section>
        </div>,
        document.body,
      ) : null}
    </div>
  );
}

/* Label and number only. The board underneath already explains each lane, so a third
   line of description per tile was the same sentence twice on one screen. */
function SummaryMetric({ label, value, icon: Icon, tone }: { label: string; value: string; icon: LucideIcon; tone: string }) {
  return <article className={`order-crm-metric order-crm-metric--${tone}`}><span className="order-crm-metric__icon"><Icon size={15} aria-hidden="true" /></span><span><small>{label}</small><strong>{value}</strong></span></article>;
}

/** One icon per lane, shared by the summary tiles and the lane headings so each tile
 *  and its column read as a pair. Filtered views fall back to the filter icon. */
const LANE_ICONS: Record<string, LucideIcon> = {
  'needs-action': AlertTriangle,
  'awaiting-payment': CreditCard,
  curaleaf: Package,
  delivery: Truck,
  ready: PackageCheck,
  resolved: CheckCircle2,
};

/**
 * A lane's icon, name and count. Its description (and any standing note) shows in a card
 * just above the header on hover or keyboard focus. The lane clips anything outside it, so
 * the card is drawn on the page at the header's position.
 */
function LaneHeader({ laneKey, label, detail, note, count }: { laneKey: string; label: string; detail: string; note?: string; count: number }) {
  const Icon = LANE_ICONS[laneKey] ?? ListFilter;
  const tipId = useId();
  const headerRef = useRef<HTMLElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const openTimer = useRef<number | undefined>(undefined);
  const show = () => setAnchor(headerRef.current?.getBoundingClientRect() ?? null);
  const hide = () => {
    window.clearTimeout(openTimer.current);
    setAnchor(null);
  };
  // Hover waits a moment, so a pointer crossing the headers on its way to a card or the
  // filters doesn't flash a card over them.
  const showSoon = () => {
    window.clearTimeout(openTimer.current);
    openTimer.current = window.setTimeout(show, 300);
  };
  // Keyboard focus shows it at once. A mouse click also focuses the header, and the browser
  // hands that focus back when the tab is reopened; neither should open the card.
  const showOnKeyboardFocus = (target: HTMLElement) => {
    let keyboard = true;
    try {
      keyboard = target.matches(':focus-visible');
    } catch {
      // An engine without :focus-visible: keep the old behaviour.
    }
    if (keyboard) show();
  };
  useEffect(() => {
    const timer = openTimer;
    return () => window.clearTimeout(timer.current);
  }, []);
  // The card is placed once; if the page or a lane scrolls under it, the window resizes or
  // the browser tab loses focus, it goes.
  useEffect(() => {
    if (!anchor) return undefined;
    window.addEventListener('scroll', hide, true);
    window.addEventListener('resize', hide);
    window.addEventListener('blur', hide);
    return () => {
      window.removeEventListener('scroll', hide, true);
      window.removeEventListener('resize', hide);
      window.removeEventListener('blur', hide);
    };
  }, [anchor]);
  const width = anchor ? Math.max(anchor.width, 240) : 0;
  return (
    <header
      ref={headerRef}
      className="crm-lane__header"
      tabIndex={0}
      aria-describedby={tipId}
      onMouseEnter={showSoon}
      onMouseLeave={hide}
      onFocus={event => showOnKeyboardFocus(event.currentTarget)}
      onBlur={hide}
      onKeyDown={event => {
        if (event.key === 'Escape' && anchor) {
          event.stopPropagation();
          hide();
        }
      }}
    >
      <span className="crm-lane__title"><Icon size={16} aria-hidden="true" /><strong>{label}</strong></span>
      <b>{count}</b>
      {createPortal(
        <div
          role="tooltip"
          id={tipId}
          className="crm-lane__tip"
          hidden={!anchor}
          style={anchor ? { top: anchor.top, left: Math.max(8, Math.min(anchor.left, window.innerWidth - width - 8)), width } : undefined}
        >
          <p>{detail}</p>
          {note ? <p className="crm-lane__tip-note">{note}</p> : null}
        </div>,
        document.body,
      )}
    </header>
  );
}

/** Header button text: the full words, or a shorter form when the dialog is phone width. */
function ActionLabel({ long, short }: { long: string; short: string }) {
  return (
    <>
      <span className="order-action-label--long">{long}</span>
      <span className="order-action-label--short" aria-hidden="true">{short}</span>
    </>
  );
}

function OrderListRow({ item, selected, laneLabel, sectionKey, onSelect }: { item: PrescriptionWorkItem; selected: boolean; now: Date; laneLabel?: string; sectionKey?: string; onSelect: () => void }) {
  const { record, sourceOrder, prescription } = item;
  const meta = recordStageMeta(record);
  const Icon = meta.icon;
  const patientName = record.patient?.name ?? 'Unknown patient';
  const cancellationResolution = orderCancellationResolution(record.order);
  const isCancellation = cancellationResolution !== 'none';
  // Cards speak pharmacy, not supplier: the lane header may say "with Curaleaf", the
  // card says what the pharmacy is waiting for. A split order already carries its own
  // stage-aware label from `recordStageMeta`, so it is left alone here.
  const cardLabel = recordCardTag(record);
  // A tag that repeats the heading directly above it is pure noise — five cards under a
  // "Quote review" section do not each need to say "Quote review". The status stays in
  // the accessible name, so nothing is lost for a screen reader.
  // The full label counts too: a "Ready" card under "Ready to Collect" says nothing new.
  const headingKey = sectionKey ?? orderBoardSlug(laneLabel ?? '');
  const showTag = orderBoardSlug(cardLabel) !== headingKey && orderBoardSlug(recordStatusLabel(record)) !== headingKey;
  const rxCount = sourceOrder.prescriptions.length;
  const placedCount = sourceOrder.prescriptions.filter(candidate => Boolean(candidate.purchaseOrderId)).length;
  const mixedPlaced = !prescription && rxCount > 1 && placedCount > 0 && placedCount < rxCount;
  const listReference = prescription && item.prescriptionIndex !== null
    ? prescriptionReference(sourceOrder, item.prescriptionIndex)
    : orderReference(sourceOrder);
  const workLabel = prescriptionWorkItemLabel(item);
  const workValue = prescription ? rxRevenue(prescription) : sourceOrder.payment.amount;
  // "Rx 1 of 1" and "1 prescription" add nothing on a card; they stay in the accessible name.
  const metaParts = [
    `${sourceOrder.redoContext ? 'Replacement ' : ''}${listReference}`,
    rxCount > 1 ? workLabel : null,
    mixedPlaced ? `${placedCount} of ${rxCount} placed` : null,
    formatDate(sourceOrder.date),
  ].filter((part): part is string => Boolean(part));
  return (
    <button
      type="button"
      className={`order-crm-row order-board-card order-crm-row--${meta.tone}${isCancellation ? ' order-crm-row--cancelled' : ''}${selected ? ' selected' : ''}`}
      aria-pressed={selected}
      aria-label={`${compactPatientName(patientName)}, order ${listReference}, ${workLabel}, ${cardLabel}, ${money(workValue)}, ${formatDate(sourceOrder.date)}. ${meta.description}`}
      title={meta.description}
      onClick={onSelect}
    >
      <span className={`order-crm-row__stage order-tone--${meta.tone}`}><Icon size={15} aria-hidden="true" /></span>
      <strong className="order-board-card__name" title={patientName}>{compactPatientName(patientName)}</strong>
      <strong className="order-board-card__money">{money(workValue)}</strong>
      <span className="order-board-card__meta">{metaParts.map(part => <span key={part}>{part}</span>)}</span>
      {showTag ? (
        <span className="order-board-card__tag">
          <span className={`order-stage-pill order-tone--${meta.tone}`}>{cardLabel}</span>
        </span>
      ) : null}
    </button>
  );
}

function ExpiryCountdown({ order, now }: { order: PatientOrder; now: Date }) {
  if (order.payment.status === 'none') return null;
  if (order.prescriptions.every(rx => rx.status === 'collected' || rx.status === 'cancelled')) return null;
  if (order.isExpired || order.unresolvedReason === 'expired') return null;

  const entryDate = new Date(order.date);
  const expiryDate = order.cycleExpiresAt ? new Date(order.cycleExpiresAt) : (() => {
    const d = new Date(entryDate);
    d.setDate(d.getDate() + 28);
    return d;
  })();

  const msLeft = expiryDate.getTime() - now.getTime();
  const daysLeft = Math.ceil(msLeft / (1000 * 60 * 60 * 24));

  if (daysLeft > 14) return null;

  const tone = daysLeft <= 0 ? 'danger' : daysLeft <= 5 ? 'warning' : 'neutral';
  const label = daysLeft <= 0
    ? '28-Day CD window expired — Prescription re-issue required'
    : daysLeft === 1
      ? '1 day remaining on 28-day CD window'
      : `${daysLeft} days remaining on 28-day CD window`;

  return (
    <div className={`expiry-countdown-pill expiry-countdown-pill--${tone}`}>
      <Clock3 size={14} />
      <span>{label}</span>
    </div>
  );
}

function ReplacementLineage({ order, allOrders }: { order: PatientOrder; allOrders: PatientOrder[] }) {
  const { dispatch } = useApp();

  const childOrder = order.redoneByOrderId
    ? allOrders.find(o => o.backendId === order.redoneByOrderId || String(o.id) === String(order.redoneByOrderId) || o.redoContext?.originalBackendId === order.backendId)
    : allOrders.find(o => o.redoContext?.originalOrderId === order.id);

  const parentOrder = order.redoContext
    ? allOrders.find(o => o.id === order.redoContext!.originalOrderId || o.backendId === order.redoContext!.originalBackendId)
    : null;

  if (!childOrder && !parentOrder) return null;

  return (
    <>
      {childOrder ? (
        <div className="order-lineage-banner order-lineage-banner--parent" onClick={() => dispatch({ type: 'SET_ACTIVE_ORDER', orderId: childOrder.id })} role="button" tabIndex={0}>
          <RefreshCw size={14} />
          <span>Replaced by Order {orderReference(childOrder)} →</span>
        </div>
      ) : null}
      {parentOrder ? (
        <div className="order-lineage-banner order-lineage-banner--child" onClick={() => dispatch({ type: 'SET_ACTIVE_ORDER', orderId: parentOrder.id })} role="button" tabIndex={0}>
          <RefreshCw size={14} />
          <span>Replacement of Order {orderReference(parentOrder)} ({order.redoContext?.reason === 'expired' ? '28-day CD expiry' : order.redoContext?.reason ?? 'replacement'}) →</span>
        </div>
      ) : null}
    </>
  );
}

function OrderDetail({ record, selectedPrescriptionId, onSelectPrescription, now, placementConfirmation, handoutBusy, onOpenHandout, manualForm, onManualFormChange, onRecordManual, onRedo, busy, fulfilmentBusyRxId, onConfirmDelivery, onCallCuraleaf, onManualPlace, onPaymentLinkResend, paymentLinkBusy, refundReferenceFor, onRefundReferenceChange, onRequestRefund, onConfirmRefund, refundBusy, quoteReviewBusy, onQuoteReviewResolve, cancellationEditorOpen, cancellationNote, cancellationBusy, onOpenCancellation, onCloseCancellation, onCancellationNoteChange, onRequestCancellation, onRequestRedraft, onChaseDelivery }: {
  record: OrderRecord;
  selectedPrescriptionId: number | null;
  onSelectPrescription: (prescriptionId: number) => void;
  now: Date;
  placementConfirmation: string | null;
  handoutBusy: boolean;
  onOpenHandout: (prescription: Prescription, partial: boolean, shipmentId?: string) => void;
  manualForm: ManualPaymentForm;
  onManualFormChange: (patch: Partial<ManualPaymentForm>) => void;
  onRecordManual: () => void;
  onRedo: () => void;
  busy: boolean;
  fulfilmentBusyRxId: number | null;
  onConfirmDelivery: (prescription: Prescription, shipmentId?: string) => void;
  onCallCuraleaf: (prescription?: Prescription) => void;
  onManualPlace: (prescription: Prescription) => void;
  onPaymentLinkResend: () => void;
  paymentLinkBusy: boolean;
  refundReferenceFor: (refundId: string) => string;
  onRefundReferenceChange: (refundId: string, value: string) => void;
  onRequestRefund: (composition: RefundRequestInput) => Promise<boolean>;
  onConfirmRefund: (refund?: OrderRefundState) => void;
  refundBusy: boolean;
  quoteReviewBusy: boolean;
  onQuoteReviewResolve: (action: 'absorb' | 'refresh') => void;
  cancellationEditorOpen: boolean;
  cancellationNote: string;
  cancellationBusy: boolean;
  onOpenCancellation: () => void;
  onCloseCancellation: () => void;
  onCancellationNoteChange: (note: string) => void;
  onRequestCancellation: () => void;
  /** Cancel, then start a new draft with the same details. Absent when the patient cannot take a new order. */
  onRequestRedraft?: () => void;
  onChaseDelivery?: (prescription?: Prescription, shipmentId?: string) => void;
}) {
  const [showOrderDetails, setShowOrderDetails] = useState(false);
  const [copiedDetailKey, setCopiedDetailKey] = useState<string | null>(null);
  const [viewingPrescriptionCopy, setViewingPrescriptionCopy] = useState(false);
  const { state, dispatch } = useApp();
  // Demo mode and local preview both run on the demo data set, so neither writes to the server.
  const sandboxPortal = isLocalPortalPreview || state.demoMode;
  const { order, patient, stage } = record;
  const prescriptionWorkItems = buildPrescriptionWorkItems(record).filter(item => item.prescription);
  const defaultPrescriptionItem = [...prescriptionWorkItems].sort((left, right) => orderRecordPriority(left.record) - orderRecordPriority(right.record))[0] ?? null;
  const selectedPrescriptionItem = prescriptionWorkItems.find(item => item.prescription?.id === selectedPrescriptionId) ?? defaultPrescriptionItem;
  const selectedPrescription = selectedPrescriptionItem?.prescription ?? null;
  const selectedPrescriptionIndex = selectedPrescriptionItem?.prescriptionIndex ?? 0;
  const selectedDisplayOrder = selectedPrescriptionItem?.record.order ?? order;
  const selectedStage = selectedPrescriptionItem?.record.stage ?? stage;
  const hasUnaffectedSibling = Boolean(selectedPrescription && order.prescriptions.some(prescription =>
    prescription.id !== selectedPrescription.id && !prescriptionIsCancelled(prescription),
  ));
  const pharmacy = state.organisations.find(organisation => organisation.id === state.currentOrganisationId);
  const meta = recordStageMeta(record);
  const selectedMeta = selectedPrescriptionItem ? recordStageMeta(selectedPrescriptionItem.record) : meta;
  const fulfilmentHeadline = orderFulfilmentHeadline(order);
  const Icon = selectedMeta.icon;
  const cancellationResolution = orderCancellationResolution(order);
  const typedResolutionClosed = ['REPLACED', 'REFUNDED', 'SPLIT_RESOLVED'].includes(order.resolution?.status ?? '');
  const cancellationClosed = ['resolved', 'refunded'].includes(cancellationResolution) || typedResolutionClosed;
  const placedCount = order.prescriptions.filter(prescription => Boolean(prescription.purchaseOrderId)).length;
  const purchaseOrderReferences = [...new Set(order.prescriptions.flatMap(prescription => prescription.purchaseOrderId ? [prescription.purchaseOrderId] : []))];
  const sharesLegacyPurchaseOrder = placedCount > 1 && new Set(order.prescriptions.filter(prescription => prescription.placed && prescription.purchaseOrderId).map(prescription => prescription.purchaseOrderId)).size === 1;
  const paymentStatusLabel = order.payment.status === 'paid' ? 'paid' : order.payment.status === 'sent' ? 'awaiting payment' : order.payment.status === 'cancelled' ? 'cancelled' : 'unpaid';
  const isDraftOrder = order.payment.status === 'none';
  const hhhReference = selectedPrescription
    ? prescriptionReference(order, order.prescriptions.indexOf(selectedPrescription))
    : orderReference(order).replace(/^#/, '');
  const purchaseOrderSummary = purchaseOrderReferences.length === 1
    ? `Curaleaf PO ${purchaseOrderReferences[0]}`
    : purchaseOrderReferences.length > 1
      ? `${purchaseOrderReferences.length} Curaleaf POs`
      : null;
  const headerReference = isDraftOrder
    ? `Draft order · not submitted · ${order.prescriptions.length} prescription${order.prescriptions.length === 1 ? '' : 's'}`
    : [
      purchaseOrderSummary,
      `${order.redoContext ? 'Replacement order' : 'Order'} #${hhhReference}`,
      paymentStatusLabel,
      `${order.prescriptions.length} prescription${order.prescriptions.length === 1 ? '' : 's'}`,
      order.redoContext?.originalOrderNumber ? `replaces #${order.redoContext.originalOrderNumber}` : null,
    ].filter(Boolean).join(' · ');
  const mayCancel = orderPaymentAllowsManualCancellation(order)
    && !order.cancellation
    && !['collected', 'cancelled'].includes(stage)
    && (quoteReviewIsOpen(order) || !orderRequiresCuraleafCancel(order));
  const hasCuraleafOrder = orderRequiresCuraleafCancel(selectedDisplayOrder);
  const mayCallCuraleafToCancel = order.payment.status === 'paid'
    && hasCuraleafOrder
    && !cancellationClosed
    && !supplierCancelledAfterCall(selectedDisplayOrder)
    && !['delivered', 'ready', 'collected', 'archived', 'cancelled', 'rejected'].includes(selectedStage);
  const useFulfilmentHeadline = placedCount > 0 && stage !== 'awaiting-payment'
    && cancellationResolution === 'none' && !quoteReviewIsOpen(order)
    && !['rejected', 'archived', 'cancelled'].includes(stage);
  const headerStatusLabel = useFulfilmentHeadline && fulfilmentHeadline
    ? fulfilmentHeadline.label
    : selectedMeta.label;
  const headerStatusTone = headerStatusLabel === 'Split Fulfilment' || headerStatusLabel === 'Split Delivery'
    ? 'partial'
    : selectedMeta.tone;

  const openPatientRecord = () => {
    if (!order.patientId) return;
    // Stay on Orders: Patients is keep-alive mounted and opens a portaled dialog.
    dispatch({
      type: 'SET_NAVIGATION_TARGET',
      target: { kind: 'patient', id: order.patientId },
    });
  };

  const viewablePrescription = selectedPrescription ?? order.prescriptions[0] ?? null;
  const prescriptionCopyClosed = ['collected', 'cancelled', 'rejected', 'archived'].includes(selectedStage);
  const canViewPrescriptionCopy = orderPrescriptionCopyViewable(viewablePrescription?.fileId, prescriptionCopyClosed);

  const openPrescriptionCopy = async () => {
    const fileId = viewablePrescription?.fileId?.trim();
    if (!fileId || viewingPrescriptionCopy) return;
    setViewingPrescriptionCopy(true);
    try {
      if (!isPersistedPrescriptionFileId(fileId) || sandboxPortal) {
        if (!openTrainingPrescriptionPreview()) {
          dispatch({ type: 'ADD_TOAST', message: 'Allow pop-ups to view the prescription copy.', toastType: 'warning' });
        }
        return;
      }
      const { downloadUrl } = await getPrescriptionFileDownloadUrl(fileId, state.currentOrganisationId);
      const opened = window.open(downloadUrl, '_blank', 'noopener,noreferrer');
      if (!opened) dispatch({ type: 'ADD_TOAST', message: 'Allow pop-ups to view the prescription copy.', toastType: 'warning' });
    } catch (error) {
      const missing = error instanceof ApiRequestError && (error.status === 404 || error.code === 'NOT_FOUND');
      dispatch({
        type: 'ADD_TOAST',
        message: missing ? 'The prescription copy is no longer available.' : 'The prescription copy could not be opened.',
        toastType: 'error',
      });
    } finally {
      setViewingPrescriptionCopy(false);
    }
  };

  const handleCopy = (key: string, text: string) => {
    void navigator.clipboard.writeText(text);
    setCopiedDetailKey(key);
    window.setTimeout(() => setCopiedDetailKey(null), 2000);
  };

  const resolveProductName = (item: { name?: string; productId: string; formulaId?: string }): string => {
    const isGeneric = !item.name || ['Curaleaf prescription item', 'Curaleaf formulary product', 'Curaleaf medication', 'Curaleaf medicine', 'Prescribed product'].includes(item.name);
    if (!isGeneric) return item.name ?? 'Curaleaf medicine';
    const cat = state.catalogue.find(c => c.id === item.productId || (item.formulaId && c.formulaId === item.formulaId));
    return cat?.name ?? item.name ?? 'Curaleaf medicine';
  };
  // Unpaid orders are listed as one order, not per prescription, so nothing is selected yet.
  const phasePrescription = selectedPrescription ?? order.prescriptions[0] ?? null;
  const phase: OrderPhase | null = phasePrescription
    ? orderPhase({ order, displayOrder: selectedDisplayOrder, prescription: phasePrescription, stage: selectedStage })
    : null;
  // The chip uses the same label as the board card for this prescription.
  const pillLabel = phase ? recordStatusLabel(selectedPrescriptionItem?.record ?? record) : headerStatusLabel;
  const pillTone = phase ? selectedMeta.tone : headerStatusTone;
  // What is in the order, as the patient record shows it. Once a multi-prescription order
  // is paid, the switcher picks a prescription and only its medicines are listed; before
  // that it is one basket, so every medicine shows, marked by Rx.
  const showsOnePrescription = Boolean(selectedPrescription) && order.prescriptions.length > 1;
  const orderLines: LineItem[] = (showsOnePrescription ? [selectedPrescription!] : order.prescriptions).flatMap(prescription => {
    const rxIndex = order.prescriptions.indexOf(prescription);
    return prescription.items.map(item => ({
      ...item,
      name: `${resolveProductName(item)}${!showsOnePrescription && order.prescriptions.length > 1 ? ` (Rx ${rxIndex + 1})` : ''}`,
    }));
  });
  const orderPackTotal = orderLines.reduce((sum, item) => sum + item.qty, 0);
  const orderItemsSummary = `${orderLines.length} medicine${orderLines.length === 1 ? '' : 's'}, ${orderPackTotal} pack${orderPackTotal === 1 ? '' : 's'}`;
  const orderLinesHeading = showsOnePrescription ? `In Rx ${selectedPrescriptionIndex + 1}` : 'In this order';
  const orderLinesBlock = orderLines.length ? (
    <section className="order-crm-record__items" aria-labelledby={`order-items-${order.id}`}>
      <p className="order-crm-record__items-head">
        <small id={`order-items-${order.id}`}>{orderLinesHeading}</small>
        <span>{orderItemsSummary}</span>
      </p>
      <OrderLinesTable
        className="order-crm-record__lines"
        lines={orderLines}
        labelledBy={`order-items-${order.id}`}
        renderName={(item, label) => <MedicineFacts name={item.name} item={item}>{label}</MedicineFacts>}
      />
    </section>
  ) : null;
  // Cancelling replaces the task that offered it, so the question opens where it was asked.
  const cancelPanel = !cancellationClosed && cancellationEditorOpen && mayCancel ? (
    <OrderCancellationPanel
      order={order}
      editorOpen={cancellationEditorOpen}
      note={cancellationNote}
      busy={cancellationBusy}
      onClose={onCloseCancellation}
      onNoteChange={onCancellationNoteChange}
      onRequest={() => {
        if (orderPaymentAllowsManualCancellation(order)) onRequestCancellation();
      }}
      // A draft is still being written, so it is edited, not redrafted.
      onRedraft={onRequestRedraft && (phase?.kind === 'take-payment' || phase?.kind === 'payment-link')
        ? () => { if (orderPaymentAllowsManualCancellation(order)) onRequestRedraft(); }
        : undefined}
    />
  ) : null;
  const curaleafCallNeeded = order.curaleafCancellation?.status === 'contact_required'
    || order.cancellation?.status === 'curaleaf_contact_required'
    || mayCallCuraleafToCancel;

  return (
    <article className={`order-crm-record order-crm-record--${selectedMeta.tone}`}>
      <div className="order-crm-record__hero">
        <div className="order-crm-record__identity">
          <span className={`order-crm-record__stage order-tone--${selectedMeta.tone}`}><Icon size={20} aria-hidden="true" /></span>
          <div className="order-crm-record__titles">
            <strong>{patient?.name ?? 'Unknown patient'}</strong>
            <span className="order-crm-record__ref">{headerReference}</span>
          </div>
        </div>
        <div className="order-crm-record__hero-end">
          <span className={`order-stage-pill order-tone--${pillTone}`}>{pillLabel}</span>
          <RecordDialogClose />
        </div>
      </div>
      <header className="order-crm-record__header">
        <div className="order-crm-record__toolbar">
          <div className="order-crm-record__value">
            <small>Patient total</small>
            <strong>{money(order.payment.amount)}</strong>
            <span className="order-crm-record__opened">Order created {formatDate(order.date)}</span>
          </div>
          <div className="order-crm-record__actions" role="group" aria-label="Order actions">
            {canViewPrescriptionCopy ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={viewingPrescriptionCopy}
                aria-busy={viewingPrescriptionCopy}
                aria-label={viewingPrescriptionCopy ? 'Opening prescription' : 'View Prescription'}
                onClick={() => void openPrescriptionCopy()}
              >
                <FileText size={13} aria-hidden="true" />
                {viewingPrescriptionCopy ? 'Opening…' : <ActionLabel long="View Prescription" short="Prescription" />}
              </button>
            ) : null}
            {order.patientId ? (
              <button type="button" className="btn btn-secondary btn-sm" aria-label="Open Patient" onClick={openPatientRecord}><User size={13} aria-hidden="true" /> <ActionLabel long="Open Patient" short="Patient" /></button>
            ) : null}
          </div>
        </div>
      </header>

      {placementConfirmation ? <div className="order-placement-confirmation"><CheckCircle2 size={17} /><span><strong>Order Placed with Curaleaf</strong><small>{placementConfirmation}</small></span></div> : null}

      {order.prescriptions.length > 1 ? (
        <PrescriptionSwitcher
          items={prescriptionWorkItems}
          selectedPrescriptionId={selectedPrescription?.id ?? null}
          onSelect={onSelectPrescription}
        />
      ) : null}

      {phase ? null : cancelPanel}

      {phase && phasePrescription ? (
        <div role="tabpanel" id={`order-rx-panel-${phasePrescription.id}`} aria-labelledby={order.prescriptions.length > 1 ? `order-rx-tab-${phasePrescription.id}` : undefined}>
          {orderLinesBlock}
          <OrderPhaseView
            key={phasePrescription.id}
            order={order}
            displayOrder={selectedDisplayOrder}
            prescription={phasePrescription}
            index={selectedPrescriptionIndex}
            phase={phase}
            label={pillLabel}
            now={now}
            resolveProductName={resolveProductName}
            manualForm={manualForm}
            onManualFormChange={onManualFormChange}
            onRecordManual={onRecordManual}
            paymentBusy={busy}
            paymentLinkBusy={paymentLinkBusy}
            onPaymentLinkResend={onPaymentLinkResend}
            fulfilmentBusy={fulfilmentBusyRxId === phasePrescription.id}
            onManualPlace={() => onManualPlace(phasePrescription)}
            quoteReviewBusy={quoteReviewBusy || refundBusy || cancellationBusy}
            onQuoteReviewResolve={onQuoteReviewResolve}
            canCancelOrder={mayCancel && !cancellationEditorOpen}
            onCancelOrder={onOpenCancellation}
            onAcceptDelivery={shipmentId => onConfirmDelivery(phasePrescription, shipmentId)}
            onReportProblem={onChaseDelivery ? shipmentId => onChaseDelivery(phasePrescription, shipmentId) : undefined}
            handoutBusy={handoutBusy}
            onHandOver={(partial, shipmentId) => onOpenHandout(phasePrescription, partial, shipmentId)}
            mayCallCuraleaf={curaleafCallNeeded}
            onCallCuraleaf={() => onCallCuraleaf(phasePrescription)}
            cancelPanel={cancelPanel}
            canReplace={!hasCuraleafOrder}
            partialPrescription={hasUnaffectedSibling}
            onReplace={onRedo}
            refundBusy={refundBusy}
            refundReferenceFor={refundReferenceFor}
            onRefundReferenceChange={onRefundReferenceChange}
            onRequestRefund={onRequestRefund}
            onConfirmRefund={onConfirmRefund}
          />
        </div>
      ) : null}

      <ReplacementLineage order={order} allOrders={state.orders} />

      <div className="order-crm-record__body">
        <section className="order-crm-main">
          {sharesLegacyPurchaseOrder ? (
            <p className="order-crm-legacy-po" role="note">These prescriptions currently share one Curaleaf purchase-order reference. New multi-Rx placements should create a separate Curaleaf order per prescription.</p>
          ) : null}
          <OrderDetailsDrawer
            order={order}
            selectedPrescription={selectedPrescription}
            selectedPrescriptionIndex={selectedPrescriptionIndex}
            pharmacyName={pharmacy?.name || null}
            showOrderDetails={showOrderDetails}
            onToggle={() => setShowOrderDetails(prev => !prev)}
            copiedDetailKey={copiedDetailKey}
            onCopy={handleCopy}
            resolveProductName={resolveProductName}
          />
        </section>
      </div>
    </article>
  );
}

function londonDateKey(value: Date | string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(value)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function deliveryGuidanceForOrder(order: PatientOrder) {
  const inTransitAt = order.prescriptions.map(prescription => prescription.latestShipmentAt).find(Boolean);
  const placedAt = order.prescriptions.map(prescription => prescription.placedAt).find(Boolean)
    || order.payment.paidAt
    || order.date
    || new Date();
  return curaleafDeliveryGuidance(inTransitAt || placedAt);
}

function deliveryRange(guidance: NonNullable<ReturnType<typeof curaleafDeliveryGuidance>>) {
  return `${formatDeliveryDate(guidance.windowStart)} – ${formatDeliveryDate(guidance.windowEnd)}`;
}

function formatQuoteReviewValue(value: string | boolean) {
  if (typeof value === 'boolean') return value ? 'In Stock' : 'Out of Stock';
  if (value === 'missing') return 'Not stored';
  if (value === 'present') return 'Available';
  const pence = Number(value);
  if (Number.isFinite(pence) && String(value).trim() !== '') return money(pence / 100);
  return String(value);
}

function quoteReviewFieldLabel(field: string) {
  if (field === 'inStock') return 'Stock';
  if (field === 'patientPackPrice') return 'Patient pack price';
  if (field === 'wholesalePackPrice') return 'Wholesale pack price (excl. VAT)';
  if (field === 'shippingPrice') return 'Shipping';
  if (field === 'missingOriginalQuote') return 'Paid quote';
  return field;
}

/**
 * The cancel question. It takes the place of the task that offered it (Take payment,
 * the payment link, the draft, a quote review), and Keep order puts that task back.
 */
function OrderCancellationPanel({ order, editorOpen, note, busy, onClose, onNoteChange, onRequest, onRedraft }: {
  order: PatientOrder;
  editorOpen: boolean;
  note: string;
  busy: boolean;
  onClose: () => void;
  onNoteChange: (note: string) => void;
  onRequest: () => void;
  /** Cancel, then copy this order into a new draft to fix what was entered wrong. */
  onRedraft?: () => void;
}) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [confirming, setConfirming] = useState<'cancel' | 'redraft' | null>(null);
  const wasBusy = useRef(busy);
  // The button that opened it is gone, so the question takes focus.
  useEffect(() => {
    if (editorOpen) titleRef.current?.focus();
  }, [editorOpen]);
  // A failed request leaves the order as it was: close the confirm and show the question again.
  useEffect(() => {
    if (wasBusy.current && !busy) setConfirming(null);
    wasBusy.current = busy;
  }, [busy]);
  if (!editorOpen || order.cancellation) return null;
  // Only an unpaid order reaches this question; a link may already be with the patient.
  const linkSent = order.payment.route === 'worldpay' && order.payment.status === 'sent';
  const reference = orderReference(order);
  return (
    <section className="order-task order-task--cancel" aria-labelledby="order-cancel-title" aria-describedby="order-cancel-detail">
      <header className="order-task__header">
        <h3 id="order-cancel-title" ref={titleRef} tabIndex={-1}>Cancel {reference}?</h3>
        <p id="order-cancel-detail">
          {linkSent ? 'The patient has a payment link for this order.' : 'No payment has been taken.'}
          {onRedraft ? ' If something was entered wrong, create a new draft with the same details instead.' : null}
        </p>
      </header>
      <div className="order-task__body">
        <label className="order-task__field">
          <span>Cancellation note (optional)</span>
          <textarea
            className="input"
            value={note}
            onChange={event => onNoteChange(event.target.value)}
            placeholder="What was wrong with this order"
            rows={2}
          />
        </label>
      </div>
      <footer className="order-task__footer">
        <span aria-hidden="true" />
        <div className="order-task__actions">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>Keep Order</button>
          {onRedraft ? (
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirming('redraft')}>
              <Copy size={14} aria-hidden="true" /> Create New Draft
            </button>
          ) : null}
          <button type="button" className="btn btn-danger" disabled={busy} onClick={() => setConfirming('cancel')}>
            <XCircle size={14} aria-hidden="true" /> Cancel Order
          </button>
        </div>
      </footer>
      {confirming ? (
        <ConfirmDialog
          tone={confirming === 'cancel' ? 'danger' : 'primary'}
          icon={confirming === 'cancel' ? XCircle : Copy}
          body={confirming === 'cancel'
            ? `This will cancel ${reference}${linkSent ? ' and stop the patient\'s payment link' : ''}. It can't be undone.`
            : `This will cancel ${reference}${linkSent ? ', stop the patient\'s payment link' : ''} and open a new draft with the same patient, prescriptions and medicines. The cancellation can't be undone.`}
          busy={busy}
          busyLabel={confirming === 'cancel' ? 'Cancelling…' : 'Creating draft…'}
          onClose={() => setConfirming(null)}
          onConfirm={() => {
            if (confirming === 'cancel') onRequest();
            else onRedraft?.();
          }}
        />
      ) : null}
    </section>
  );
}

function PrescriptionSwitcher({ items, selectedPrescriptionId, onSelect }: {
  items: PrescriptionWorkItem[];
  selectedPrescriptionId: number | null;
  onSelect: (prescriptionId: number) => void;
}) {
  const placedCount = items.filter(item => Boolean(item.prescription?.purchaseOrderId)).length;
  const distinctPoCount = new Set(
    items.flatMap(item => item.prescription?.purchaseOrderId ? [item.prescription.purchaseOrderId] : []),
  ).size;
  const sharedPoReference = placedCount > 1 && distinctPoCount === 1;
  const subtitle = sharedPoReference
    ? `1 payment · ${items.length} prescriptions · one Curaleaf PO on file`
    : placedCount === 0
      ? `1 payment · ${items.length} Curaleaf order${items.length === 1 ? '' : 's'} to place`
      : placedCount < items.length
        ? `1 payment · ${placedCount} of ${items.length} Curaleaf orders placed`
        : `1 payment · ${items.length} separate Curaleaf order${items.length === 1 ? '' : 's'}`;

  const moveSelection = (currentIndex: number, direction: number) => {
    const next = items[(currentIndex + direction + items.length) % items.length]?.prescription;
    if (next) onSelect(next.id);
  };

  return (
    <section className="order-rx-switcher" aria-label="Choose Curaleaf order">
      <header className="order-rx-switcher__header">
        <div className="order-rx-switcher__intro">
          <strong>Switch Curaleaf Order</strong>
          <small>{subtitle}</small>
        </div>
        <label className="order-rx-switcher__mobile">
          <span className="sr-only">Selected Curaleaf order</span>
          <select value={selectedPrescriptionId ?? ''} onChange={event => onSelect(Number(event.target.value))}>
            {items.map(item => item.prescription ? (
              <option value={item.prescription.id} key={item.key}>{prescriptionWorkItemLabel(item)} · {recordCardTag(item.record)}</option>
            ) : null)}
          </select>
        </label>
      </header>
      <div className="order-rx-switcher__tabs" role="tablist" aria-label="Curaleaf orders on this payment">
        {items.map((item, index) => {
          const prescription = item.prescription;
          if (!prescription) return null;
          const selected = prescription.id === selectedPrescriptionId;
          const status = recordCardTag(item.record);
          const meta = recordStageMeta(item.record);
          const packCount = (prescription.fulfilmentLines ?? []).reduce((sum, line) => sum + (line.ordered ?? 0), 0)
            || prescription.items.reduce((sum, line) => sum + line.qty, 0);
          return (
            <button
              type="button"
              role="tab"
              id={`order-rx-tab-${prescription.id}`}
              aria-selected={selected}
              aria-controls={`order-rx-panel-${prescription.id}`}
              tabIndex={selected ? 0 : -1}
              className={`order-rx-switcher__tab${selected ? ' is-selected' : ''}`}
              key={item.key}
              onClick={() => onSelect(prescription.id)}
              onKeyDown={event => {
                if (event.key === 'ArrowRight') { event.preventDefault(); moveSelection(index, 1); }
                if (event.key === 'ArrowLeft') { event.preventDefault(); moveSelection(index, -1); }
                if (event.key === 'Home') { event.preventDefault(); items[0]?.prescription && onSelect(items[0].prescription.id); }
                if (event.key === 'End') { event.preventDefault(); items.at(-1)?.prescription && onSelect(items.at(-1)!.prescription!.id); }
              }}
            >
              <span className="order-rx-switcher__index" aria-hidden="true">{index + 1}</span>
              <span className="order-rx-switcher__copy">
                <strong>Rx {index + 1}</strong>
                <span className={`order-rx-switcher__status order-tone--${meta.tone}`}>{status}</span>
              </span>
              {packCount > 0 ? <em className="order-rx-switcher__packs">{packCount} pack{packCount === 1 ? '' : 's'}</em> : null}
            </button>
          );
        })}
      </div>
    </section>
  );
}

const packLabel = (count: number) => `${count} pack${count === 1 ? '' : 's'}`;
const isAre = (count: number) => (count === 1 ? 'is' : 'are');
const itThem = (count: number) => (count === 1 ? 'it' : 'them');
const londonClock = (value: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hour12: false }).format(value);
const londonDay = (value: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'long', day: 'numeric', month: 'short' }).format(value);

/** When a check-in made now would email the patient: before 15:00 on a working day it goes straight away. */
function collectionEmailWhen(now: Date) {
  const email = collectionEmailNotice(now);
  return email.immediate ? 'straight away' : `at ${londonClock(email.sendAt)} on ${londonDay(email.sendAt)}`;
}

/** Part 2 of the order layout: one plain sentence saying what is happening and who has the order. */
function PhaseNow({ icon: Icon, alert = false, children }: { icon: LucideIcon; alert?: boolean; children: ReactNode }) {
  return (
    <p className={`order-phase__now${alert ? ' is-overdue' : ''}`} role="status">
      <Icon size={18} aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

/** Part 3: the one thing the pharmacy needs to do, with its button in the footer. */
function PhaseTask({ id, title, detail, children, note, actions }: {
  id: string;
  title: string;
  detail?: ReactNode;
  children?: ReactNode;
  note?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section className="order-task" aria-labelledby={id}>
      <header className="order-task__header">
        <h3 id={id}>{title}</h3>
        {detail ? <p>{detail}</p> : null}
      </header>
      {children ? <div className="order-task__body">{children}</div> : null}
      {note || actions ? (
        <footer className="order-task__footer">
          {note ? <p>{note}</p> : <span aria-hidden="true" />}
          {actions ? <div className="order-task__actions">{actions}</div> : null}
        </footer>
      ) : null}
    </section>
  );
}

/** Part 3 when nothing is needed: says so, and names who the order is waiting on. */
function PhaseIdle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <section className="order-task order-task--idle" aria-label="Nothing to do">
      <p><strong>Nothing to do.</strong> {children}</p>
      {action ? <div className="order-task__actions">{action}</div> : null}
    </section>
  );
}

/** `key` is the product id, so a line can be matched to what was ordered and priced. */
type PackListLine = { key: string; name: string; packs: number };

function PackList({ id, heading, lines, items }: { id: string; heading: string; lines: PackListLine[]; items?: readonly LineItem[] }) {
  return (
    <>
      <h4 id={id}>{heading}</h4>
      <ul aria-labelledby={id}>
        {lines.map(line => (
          <MedicineLine key={line.key} name={line.name} packs={packLabel(line.packs)} item={items?.find(item => item.productId === line.key)} />
        ))}
      </ul>
    </>
  );
}

/** One medicine in a list, with its facts card. */
function MedicineLine({ name, packs, item }: { name: string; packs: string; item?: LineItem }) {
  return (
    <MedicineFacts element="li" name={name} item={item}>
      <span>{name}</span><strong>{packs}</strong>
    </MedicineFacts>
  );
}

/**
 * Hovering or focusing a medicine shows its price and what it is; Escape hides the card
 * without closing the order. Screen readers hear the same facts as the item's description,
 * so nothing is hover-only. `element` lets it be a list item or a name inside a table cell.
 */
function MedicineFacts({ element: Tag = 'span', name, item, children }: { element?: 'li' | 'span'; name: string; item?: LineItem; children: ReactNode }) {
  const { state } = useApp();
  const tipId = useId();
  const [open, setOpen] = useState(false);
  const openTimer = useRef<number | undefined>(undefined);
  const hide = () => {
    window.clearTimeout(openTimer.current);
    setOpen(false);
  };
  // As on the Orders board's lane headers: hover waits a moment, so a pointer crossing the
  // list doesn't flash cards over it; only keyboard focus opens it at once (a mouse click
  // focuses the item too, and the browser hands focus back when the tab is reopened).
  const showSoon = () => {
    window.clearTimeout(openTimer.current);
    openTimer.current = window.setTimeout(() => setOpen(true), 300);
  };
  const showOnKeyboardFocus = (target: HTMLElement) => {
    let keyboard = true;
    try {
      keyboard = target.matches(':focus-visible');
    } catch {
      // An engine without :focus-visible: keep the old behaviour.
    }
    if (keyboard) setOpen(true);
  };
  useEffect(() => {
    const timer = openTimer;
    return () => window.clearTimeout(timer.current);
  }, []);
  // A scroll, resize or leaving the browser tab closes it, as with the lane cards.
  useEffect(() => {
    if (!open) return undefined;
    const close = () => setOpen(false);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [open]);
  const facts = medicineFacts(item, state.catalogue);
  if (!facts.length) return <Tag>{children}</Tag>;
  return (
    <Tag
      className={`medicine-line${Tag === 'span' ? ' medicine-line--inline' : ''}`}
      tabIndex={0}
      aria-describedby={tipId}
      onMouseEnter={showSoon}
      onMouseLeave={hide}
      onFocus={event => showOnKeyboardFocus(event.currentTarget)}
      onBlur={hide}
      onKeyDown={event => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          hide();
        }
      }}
    >
      {children}
      <span role="tooltip" id={tipId} className="medicine-tip" hidden={!open}>
        <span className="medicine-tip__card">
          <span className="medicine-tip__name">{name}</span>
          {facts.map(([label, value]) => (
            <span className="medicine-tip__row" key={label}><span>{label}</span><b>{value}</b></span>
          ))}
        </span>
      </span>
    </Tag>
  );
}

const TRACKER_STATE_WORDS: Record<OrderStageStep['state'], string> = {
  complete: 'done',
  active: 'in progress',
  partial: 'partly done',
  pending: 'not started',
};

/**
 * Under the "what is happening" sentence: the six steps in one compact row. Before Curaleaf has a
 * PO, Stock Ordered says what it is waiting on. Only steps under way show their detail;
 * the order details hold the full history.
 */
function PhaseTracker({ order, prescription, preOrder }: { order: PatientOrder; prescription: Prescription; preOrder: string }) {
  const steps = buildPrescriptionStageRail(order, prescription).dispensing ?? buildPreOrderSteps(preOrder);
  // On a phone the row becomes one line: the step in progress, or the last one reached.
  const activeIndex = steps.findIndex(entry => entry.state === 'active');
  const reachedIndex = steps.map(entry => entry.state !== 'pending').lastIndexOf(true);
  const currentIndex = activeIndex >= 0 ? activeIndex : Math.max(reachedIndex, 0);
  const current = steps[currentIndex];
  return (
    <section className="order-tracker" aria-label="Prescription fulfilment progress">
      {current ? (
        <div className="order-tracker__summary">
          <span className="order-tracker__bar" aria-hidden="true">
            {steps.map(entry => <span key={entry.key} className={`is-${entry.state}`} />)}
          </span>
          <p>
            <strong>Step {currentIndex + 1} of {steps.length}: {current.label}{current.detail ? <span className="sr-only">,</span> : null}</strong>
            {current.detail ? <small>{current.detail}</small> : null}
          </p>
        </div>
      ) : null}
      <ol className="order-tracker__steps">
        {steps.map((entry, index) => (
          <li key={entry.key} className={`is-${entry.state}`} aria-current={entry.state === 'active' ? 'step' : undefined}>
            <span className="order-tracker__marker" aria-hidden="true">
              {entry.state === 'complete' ? <Check size={12} strokeWidth={2.5} /> : index + 1}
            </span>
            <span className="order-tracker__copy">
              <strong>{entry.label}<span className="sr-only">, {TRACKER_STATE_WORDS[entry.state]}</span></strong>
              {entry.detail && (entry.state === 'active' || entry.state === 'partial') ? <small>{entry.detail}</small> : null}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

function shippedSentence(parcel: StockShippedPhase, expectedBy: string | null, overdue: boolean) {
  const { arrivingPacks: arriving, totalPacks: total, receivedPacks: received, stillWithCuraleafPacks: left, otherParcelPacks: other } = parcel;
  const subject = arriving < total ? `${arriving} of ${packLabel(total)}` : packLabel(arriving);
  const head = overdue && expectedBy
    ? `${subject} ${arriving === 1 ? 'was' : 'were'} due by ${expectedBy} and ${arriving === 1 ? 'has' : 'have'} not been checked in.`
    : `${subject} ${isAre(arriving)} with the courier${expectedBy ? `, expected by ${expectedBy}` : ''}.`;
  const onlyRemainder = received === 0 && other === 0;
  return [
    head,
    received > 0 ? `${packLabel(received)} ${isAre(received)} already checked in.` : null,
    other > 0 ? `${packLabel(other)} ${isAre(other)} in another parcel.` : null,
    left > 0
      ? onlyRemainder
        ? left === 1 ? 'The other pack is still with Curaleaf.' : `The other ${left} packs are still with Curaleaf.`
        : `${packLabel(left)} ${isAre(left)} still with Curaleaf.`
      : null,
  ].filter(Boolean).join(' ');
}

/** The goods-in check, shown above the parcel's medicines. */
const PARCEL_CHECKS = ['Each medicine is on this list', 'The pack count matches', 'Packaging is sealed and undamaged'] as const;

function ParcelTask({ prescription, parcel, now, overdue, busy, nameFor, onAccept, onReportProblem, primary = true }: {
  prescription: Prescription;
  parcel: StockShippedPhase;
  now: Date;
  overdue: boolean;
  busy: boolean;
  nameFor: (productId: string) => string;
  onAccept: () => void;
  onReportProblem?: () => void;
  /** False when a handover is the main task and this parcel is the second card. */
  primary?: boolean;
}) {
  const later = parcel.stillToCome.reduce((sum, line) => sum + line.packs, 0);
  const confirmStep = useConfirmStep();
  return (
    <PhaseTask
      id={`parcel-task-${prescription.id}`}
      title={overdue ? 'Has the parcel arrived?' : primary ? 'When the parcel arrives, check it' : 'When the next parcel arrives, check it'}
      detail={overdue
        ? 'If it has, check it against this list before you accept it. If not, chase Curaleaf.'
        : 'Check it against this list before you accept it.'}
      note={`When you accept, the patient is emailed ${collectionEmailWhen(now)} that ${parcel.arrivingPacks === 1 ? 'it is' : 'they are'} ready to collect.`}
      actions={(
        <>
          {onReportProblem ? (
            <button type="button" className="btn btn-secondary" onClick={onReportProblem}>
              <PhoneCall size={14} aria-hidden="true" /> {overdue ? 'Not Arrived' : 'Report a Problem'}
            </button>
          ) : null}
          <button
            type="button"
            className={`btn ${primary ? 'btn-primary' : 'btn-secondary'}`}
            disabled={busy}
            onClick={() => confirmStep.ask({
              icon: PackageCheck,
              body: `This will record ${packLabel(parcel.arrivingPacks)} as received and email the patient ${collectionEmailWhen(now)} that ${parcel.arrivingPacks === 1 ? 'it is' : 'they are'} ready to collect. It can't be undone.`,
              onConfirm: onAccept,
            })}
          >
            <PackageCheck size={15} aria-hidden="true" />
            {busy ? 'Recording Delivery…' : `Accept Delivery (${packLabel(parcel.arrivingPacks)})`}
          </button>
          {confirmStep.dialog}
        </>
      )}
    >
      <ul className="parcel-check__checks" aria-label="What to check">
        {PARCEL_CHECKS.map(check => <li key={check}><Check size={14} aria-hidden="true" />{check}</li>)}
      </ul>
      <div className="parcel-check">
        <div className="parcel-check__head" aria-hidden="true"><span>Medicine</span><span>In this parcel</span></div>
        <ul className="parcel-check__lines" aria-label="Medicines in this parcel">
          {parcelCheckRows(parcel).map(row => {
            const name = nameFor(row.productId);
            return (
              <MedicineFacts key={row.productId} element="li" name={name} item={prescription.items.find(item => item.productId === row.productId)}>
                <span className="parcel-check__name">
                  {name}
                  {row.toFollow ? <small>{packLabel(row.toFollow)} to follow</small> : null}
                </span>
                <strong className={row.inParcel ? undefined : 'is-none'}>
                  {row.inParcel ? packLabel(row.inParcel) : 'None'}
                  <span className="sr-only"> in this parcel</span>
                </strong>
              </MedicineFacts>
            );
          })}
        </ul>
      </div>
      {later ? (
        <p className="order-task__later-note">
          {later === 1 ? 'The pack to follow' : `The ${later} packs to follow`}{' '}
          {parcel.stillWithCuraleafPacks > 0
            ? `${later === 1 ? 'comes' : 'come'} separately from Curaleaf.`
            : `${later === 1 ? 'is' : 'are'} on the way in another parcel.`} This is not a short delivery.
        </p>
      ) : null}
    </PhaseTask>
  );
}

/**
 * What the patient's payment covers, line by line: each medicine with its packs and price,
 * any discount, then any dispensing or delivery charge. With a refund, a second column shows what goes
 * back for each line, so staff can see exactly what they are refunding.
 */
function PaymentBreakdown({ order, refund, heading, totalLabel, nameFor, card = false, prescriptionId }: {
  /** The whole order: one payment covers every prescription on it. */
  order: PatientOrder;
  refund?: PatientOrder['refund'];
  heading: string;
  totalLabel: string;
  nameFor: (item: { name?: string; productId: string; formulaId?: string }) => string;
  /** Its own card, when the phase has no task card to sit in. */
  card?: boolean;
  /** List only this prescription, when the task is about it alone. */
  prescriptionId?: number;
}) {
  const rows = paymentBreakdownRows(order, refund, nameFor, prescriptionId);
  const scoped = prescriptionId !== undefined && order.prescriptions.length > 1;
  // One prescription's list adds up its own lines; the whole order shows what was taken.
  const paidPence = scoped ? rows.reduce((sum, row) => sum + row.paidPence, 0) : Math.round(order.payment.amount * 100);
  const id = `breakdown-${order.id}-${refund ? 'refund' : 'paid'}`;
  return (
    <div className={`order-breakdown${card ? ' order-breakdown--card' : ''}`}>
      <h4 id={id}>{heading}</h4>
      <table aria-labelledby={id}>
        <thead>
          <tr>
            <th scope="col">Item</th>
            <th scope="col">{refund ? 'Paid' : 'Price'}</th>
            {refund ? <th scope="col">Refund</th> : null}
          </tr>
        </thead>
        <tbody>
          {/* row.key names the medicine for refund matching, so two prescriptions with the
              same medicine share it; the position keeps each table row distinct. */}
          {rows.map((row, index) => (
            <tr key={`${row.key}:${index}`}>
              <th scope="row">{row.label}</th>
              {/* The discount row is negative: −£5.00, with a true minus sign. A medicine
                  shows Curaleaf's RRP for its packs under its price when the two differ. */}
              <td>
                {row.paidPence < 0 ? `−${money(-row.paidPence / 100)}` : money(row.paidPence / 100)}
                {row.rrpPence != null ? <PriceVsRrp price={row.paidPence / 100} rrp={row.rrpPence / 100} /> : null}
              </td>
              {refund ? (
                <td className={row.refundPence === 0 ? 'is-kept' : undefined}>
                  {row.refundPence === null ? '–' : row.refundPence === 0 ? 'Not Refunded' : row.refundPence < 0 ? `−${money(-row.refundPence / 100)}` : money(row.refundPence / 100)}
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">{totalLabel}</th>
            <td>{money(paidPence / 100)}</td>
            {refund ? <td>{money(refund.amountPence / 100)}</td> : null}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

function TakePaymentTask({ order, form, busy, onChange, onRecord, breakdown, cancel }: {
  order: PatientOrder;
  form: ManualPaymentForm;
  busy: boolean;
  onChange: (patch: Partial<ManualPaymentForm>) => void;
  onRecord: () => void;
  breakdown: ReactNode;
  /** Cancel order, beside Payment taken: it only applies while the order is unpaid. */
  cancel?: ReactNode;
}) {
  const [referenceError, setReferenceError] = useState<string | null>(null);
  const referenceRef = useRef<HTMLInputElement>(null);
  const id = `take-payment-${order.id}`;
  return (
    <PhaseTask
      id={id}
      title="Take payment"
      detail="Take the payment on your till, then record it here."
      actions={(
        <>
        {cancel}
        <button
          type="button"
          className="btn btn-primary"
          disabled={!form.confirmed || busy}
          onClick={() => {
            if (!form.reference.trim()) {
              setReferenceError('Enter the receipt reference for this payment.');
              referenceRef.current?.focus();
              return;
            }
            setReferenceError(null);
            onRecord();
          }}
        >
          <CheckCircle2 size={15} aria-hidden="true" /> {busy ? 'Saving…' : 'Payment Taken'}
        </button>
        </>
      )}
    >
      {breakdown}
      <div className="order-crm-manual-payment">
        <div className="order-crm-manual-payment__fields">
          <label>
            <span>Payment method</span>
            <select className="input select" value={form.tender} onChange={event => onChange({ tender: event.target.value as ManualTender })}>
              <option value="epos-card">EPOS Card</option>
              <option value="cash">Cash</option>
              <option value="bank-transfer">Bank Transfer</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label>
            <span id={`${id}-reference-label`}>Receipt reference</span>
            <input
              ref={referenceRef}
              className="input"
              value={form.reference}
              aria-labelledby={`${id}-reference-label`}
              aria-invalid={referenceError ? true : undefined}
              aria-describedby={referenceError ? `${id}-reference-error` : undefined}
              onChange={event => {
                if (referenceError) setReferenceError(null);
                onChange({ reference: event.target.value });
              }}
              placeholder="TILL-1048"
            />
            {referenceError ? <small id={`${id}-reference-error`} className="order-field-error">{referenceError}</small> : null}
          </label>
        </div>
        <label><span>Note (Optional)</span><textarea className="input" value={form.notes} onChange={event => onChange({ notes: event.target.value })} /></label>
        <label className="payment-confirmation">
          <input type="checkbox" checked={form.confirmed} onChange={event => onChange({ confirmed: event.target.checked })} />
          <span><strong>I confirm {money(order.payment.amount)} has been received</strong><small>This creates the pharmacy payment record.</small></span>
        </label>
      </div>
    </PhaseTask>
  );
}

function quoteReviewFacts(order: PatientOrder) {
  const review = order.quoteReview;
  const quoteCheck = order.activeQuoteCheck;
  const delta = review?.patientDeltaPence ?? quoteCheck?.patientDeltaPence ?? 0;
  const missingBaseline = quoteCheck?.status === 'RECONCILIATION_REQUIRED' || Boolean(review?.differences?.some(difference => difference.field === 'missingOriginalQuote'));
  const outOfStock = quoteCheck?.status === 'OUT_OF_STOCK' || review?.type === 'out_of_stock';
  return { review, delta, missingBaseline, outOfStock };
}

function quoteReviewSentence(order: PatientOrder) {
  const { delta, missingBaseline, outOfStock } = quoteReviewFacts(order);
  if (outOfStock) return 'Curaleaf says a medicine on this order is out of stock. The order is held, and the patient’s payment stays on it.';
  if (missingBaseline) return 'The price the patient paid could not be checked against Curaleaf’s quote. The order is held until it is.';
  const change = money(Math.abs(delta) / 100);
  if (delta > 0) return `Curaleaf’s price went up ${change} after the patient paid. The patient still pays ${money(order.payment.amount)}; the pharmacy covers ${change}.`;
  if (delta < 0) return `Curaleaf’s price went down ${change} after the patient paid. The patient still pays ${money(order.payment.amount)}.`;
  return 'Curaleaf’s cost changed after the patient paid. The patient still pays the same.';
}

function QuoteReviewTask({ order, busy, canCancelOrder, onResolve, onCancelOrder }: {
  order: PatientOrder;
  busy: boolean;
  canCancelOrder: boolean;
  onResolve: (action: 'absorb' | 'refresh') => void;
  onCancelOrder: () => void;
}) {
  const { review, delta, missingBaseline, outOfStock } = quoteReviewFacts(order);
  const recheck = outOfStock || missingBaseline;
  const change = money(Math.abs(delta) / 100);
  const title = recheck
    ? 'Check the quote again'
    : delta !== 0 ? `Accept the ${change} ${delta > 0 ? 'Increase' : 'Decrease'}?` : 'Accept the price change?';
  const detail = recheck
    ? outOfStock ? 'Do this once Curaleaf has the medicine back in stock.' : 'The order goes to Curaleaf once the quote checks out.'
    : 'Curaleaf then gets the order. The patient is not asked to pay more.';
  const confirmStep = useConfirmStep();
  // Checking the quote again changes nothing, so only accepting asks first.
  const accept = () => confirmStep.ask({
    icon: CheckCircle2,
    body: delta > 0
      ? `This will accept Curaleaf’s new price and send the order to Curaleaf. The pharmacy covers the ${change} increase; the patient still pays ${money(order.payment.amount)}.`
      : `This will accept Curaleaf’s new price and send the order to Curaleaf. The patient still pays ${money(order.payment.amount)}.`,
    onConfirm: () => onResolve('absorb'),
  });
  return (
    <PhaseTask
      id={`quote-review-${order.id}`}
      title={title}
      detail={detail}
      actions={(
        <>
          {/* Cancelling a paid order is a refund, handled elsewhere; the dialog's own close button just closes. */}
          {canCancelOrder ? (
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={onCancelOrder}>
              <XCircle size={14} aria-hidden="true" /> Cancel Order
            </button>
          ) : null}
          {confirmStep.dialog}
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => (recheck ? onResolve('refresh') : accept())}>
            {recheck ? <RefreshCw size={14} aria-hidden="true" /> : <CheckCircle2 size={15} aria-hidden="true" />}
            {busy ? (recheck ? 'Checking…' : 'Saving…') : recheck ? 'Check Quote' : delta !== 0 ? `Accept ${change} ${delta > 0 ? 'Increase' : 'Decrease'}` : 'Accept Price Change'}
          </button>
        </>
      )}
    >
      {review?.differences?.length ? (
        <dl className="order-task__changes">
          {review.differences.map((difference, index) => (
            <div key={`${difference.field}-${difference.packId ?? index}`}>
              <dt>{quoteReviewFieldLabel(difference.field)}</dt>
              <dd>{formatQuoteReviewValue(difference.previous)} → {formatQuoteReviewValue(difference.latest)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </PhaseTask>
  );
}

/** Where the refund is done, named with the payment reference wherever a refund shows. */
function refundMethod(order: PatientOrder) {
  return order.refund?.method === 'worldpay_api' ? 'through Worldpay' : order.payment.route === 'worldpay' ? 'in the Worldpay portal' : 'on ePOS';
}

function refundPaymentReference(order: PatientOrder) {
  return order.refund?.paymentReference ?? order.payment.ref ?? null;
}

/**
 * The one Refund or Replace task, for a whole order or one prescription on it. Replace is
 * the same either way. Refund takes one of two routes on the server: a prescription Curaleaf
 * has cancelled is refunded on its own from the order's shared payment; anything else
 * (expired, rejected, cancelled before it reached Curaleaf) refunds the whole payment.
 */
function ReplaceOrRefundTask({ order, displayOrder, prescription, index, perPrescription, canReplace, partialPrescription, busy, onReplace, onRequestRefund, breakdown }: {
  /** The whole order: one payment, shared by its prescriptions. */
  order: PatientOrder;
  /** The selected prescription's view of the order. */
  displayOrder: PatientOrder;
  prescription: Prescription;
  index: number;
  /** Curaleaf cancelled this prescription, so it can be refunded on its own. */
  perPrescription: boolean;
  canReplace: boolean;
  /** Another prescription on the order is still live. */
  partialPrescription: boolean;
  busy: boolean;
  onReplace: () => void;
  onRequestRefund: (composition: RefundRequestInput) => Promise<boolean>;
  breakdown: ReactNode;
}) {
  const [refundDialogOpen, setRefundDialogOpen] = useState(false);
  const reference = refundPaymentReference(displayOrder);
  const multi = order.prescriptions.length > 1;
  const label = `Rx ${index + 1}`;
  const own = perPrescription ? prescriptionResolution(order, prescription) : null;

  if (own?.replacement) {
    const carried = own.replacement.amountPence ? `: ${money(own.replacement.amountPence / 100)} carried over` : '';
    return (
      <PhaseIdle>
        {label} was replaced using the paid balance{carried}.{' '}
        {own.replacement.carriedChargesPence
          ? 'Dispensing and delivery moved with it, as the last prescription to leave the order.'
          : 'Dispensing and delivery stayed on this order.'}
      </PhaseIdle>
    );
  }

  // A whole-payment refund would take money another live prescription still needs.
  const canRefund = perPrescription || !partialPrescription;
  // A refund awaiting confirmation on the payment holds the balance a replacement would use.
  // (This prescription's own refund moves it on to Refund due, so it never shows here.)
  const replaceOpen = canReplace && !own?.paymentHeld;
  const subject = multi ? label : 'the order';
  // Dispensing and delivery were paid once for the whole order; name them and who shares them.
  const others = order.prescriptions.flatMap((other, otherIndex) => (other.id === prescription.id ? [] : [`Rx ${otherIndex + 1}`])).join(' and ');
  const shared = [
    order.dispensingFee ? `dispensing (${money(order.dispensingFee)})` : '',
    order.pharmacyDelivery ? `delivery (${money(order.pharmacyDelivery)})` : '',
  ].filter(Boolean);
  const sharedPhrase = shared.join(' and ');
  const sharedNote = shared.length
    ? `${sharedPhrase.charAt(0).toUpperCase()}${sharedPhrase.slice(1)} ${shared.length === 1 ? 'is' : 'are'} shared with ${others}. ${partialPrescription
      ? `A replacement leaves ${shared.length === 1 ? 'it' : 'them'} on this order while ${others} ${order.prescriptions.length > 2 ? 'are' : 'is'} still active.`
      : `As the last prescription to leave, a replacement takes ${shared.length === 1 ? 'it' : 'them'} along, unless part of the order has shipped.`}`
    : '';
  const title = replaceOpen && canRefund ? (multi ? `Refund or Replace ${label}` : 'Refund the patient or replace the order')
    : replaceOpen ? `Replace ${subject}`
      : multi ? `Refund ${label}` : 'Refund the patient';
  const detail = replaceOpen && canRefund
    ? 'Refunding gives the money back. Replacing starts a new order paid from what the patient has already paid.'
    : replaceOpen
      ? 'Replacing starts a new order paid from what the patient has already paid.'
      : undefined;
  return (
    <PhaseTask
      id={`resolve-${order.id}-${prescription.id}`}
      title={title}
      detail={detail}
      note={reference ? <>Paid {displayOrder.payment.route === 'worldpay' ? 'through Worldpay' : 'on ePOS'}, payment <code>{reference}</code></> : null}
      actions={(
        <>
          {canRefund ? (
            <button
              type="button"
              className={`btn ${replaceOpen ? 'btn-secondary' : 'btn-primary'}`}
              disabled={busy}
              onClick={() => setRefundDialogOpen(true)}
            >
              <Banknote size={14} aria-hidden="true" /> Refund
            </button>
          ) : null}
          {replaceOpen ? (
            <button type="button" className="btn btn-primary" onClick={onReplace}>
              <RefreshCw size={14} aria-hidden="true" /> Replace Using Paid Balance
            </button>
          ) : null}
        </>
      )}
    >
      {breakdown}
      {multi && perPrescription ? (
        <p className="order-task__aside">
          Only {label}’s unshipped medicines are refunded or replaced.{sharedNote ? ` ${sharedNote}` : ''}
        </p>
      ) : null}
      {!canRefund ? (
        <p className="order-task__aside">
          Curaleaf hasn’t cancelled {label}, so it can’t be refunded on its own, and the payment also covers another
          prescription that is still active. A refund needs finance to split the payment. HHH will not refund the whole order.
        </p>
      ) : null}
      {refundDialogOpen && perPrescription ? (
        <PrescriptionRefundDialog order={order} prescription={prescription} index={index} onClose={() => setRefundDialogOpen(false)} />
      ) : null}
      {refundDialogOpen && !perPrescription && canRefund ? (
        <OrderRefundDialog
          order={displayOrder}
          busy={busy}
          onClose={() => { if (!busy) setRefundDialogOpen(false); }}
          onSubmit={async input => {
            const ok = await onRequestRefund(input);
            if (ok) setRefundDialogOpen(false);
          }}
        />
      ) : null}
    </PhaseTask>
  );
}

function RefundDueTask({ order, busy, refundReferenceFor, onRefundReferenceChange, onConfirmRefund, breakdown }: {
  order: PatientOrder;
  busy: boolean;
  refundReferenceFor: (refundId: string) => string;
  onRefundReferenceChange: (refundId: string, value: string) => void;
  onConfirmRefund: (refund?: OrderRefundState) => void;
  breakdown: ReactNode;
}) {
  const confirmStep = useConfirmStep();
  const refund = order.refund;
  if (!refund) return null;
  // The reference belongs to this refund: with one refund per prescription, each starts empty.
  const refundReference = refundReferenceFor(refund.id);
  const worldpay = refundMethod(order) !== 'on ePOS';
  const id = `refund-due-${order.id}`;
  return (
    <PhaseTask
      id={id}
      title="Refund the patient"
      actions={(
        <>
          {confirmStep.dialog}
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || refundReference.trim().length < 3}
            onClick={() => confirmStep.ask({
              icon: CheckCircle2,
              body: `This will record the ${money(refund.amountPence / 100)} refund as done, with reference ${refundReference.trim()}, and close ${refund.prescriptionId ? 'this prescription' : 'the order'}. It can't be undone.`,
              onConfirm: () => onConfirmRefund(refund),
            })}
          >
            <CheckCircle2 size={15} aria-hidden="true" /> {busy ? 'Recording…' : 'Submit Refund Reference'}
          </button>
        </>
      )}
    >
      {breakdown}
      <label className="order-task__field">
        <span>Refund reference</span>
        <input
          className="input"
          value={refundReference}
          onChange={event => onRefundReferenceChange(refund.id, event.target.value)}
          placeholder={worldpay ? 'Worldpay refund ID' : 'ePOS refund reference'}
        />
      </label>
    </PhaseTask>
  );
}

type OrderPhaseViewProps = {
  order: PatientOrder;
  displayOrder: PatientOrder;
  prescription: Prescription;
  index: number;
  phase: OrderPhase;
  label: string;
  now: Date;
  resolveProductName: (item: { name?: string; productId: string; formulaId?: string }) => string;
  manualForm: ManualPaymentForm;
  onManualFormChange: (patch: Partial<ManualPaymentForm>) => void;
  onRecordManual: () => void;
  paymentBusy: boolean;
  paymentLinkBusy: boolean;
  onPaymentLinkResend: () => void;
  fulfilmentBusy: boolean;
  onManualPlace: () => void;
  quoteReviewBusy: boolean;
  onQuoteReviewResolve: (action: 'absorb' | 'refresh') => void;
  canCancelOrder: boolean;
  onCancelOrder: () => void;
  onAcceptDelivery: (shipmentId?: string) => void;
  onReportProblem?: (shipmentId?: string) => void;
  handoutBusy: boolean;
  onHandOver: (partial: boolean, shipmentId?: string) => void;
  mayCallCuraleaf: boolean;
  onCallCuraleaf: () => void;
  /** The open cancel question, shown in place of the task until Keep order. */
  cancelPanel: ReactNode;
  canReplace: boolean;
  partialPrescription: boolean;
  onReplace: () => void;
  refundBusy: boolean;
  refundReferenceFor: (refundId: string) => string;
  onRefundReferenceChange: (refundId: string, value: string) => void;
  onRequestRefund: (composition: RefundRequestInput) => Promise<boolean>;
  onConfirmRefund: (refund?: OrderRefundState) => void;
};

const PRE_ORDER_STEP: Partial<Record<OrderPhaseKind, string>> = {
  'take-payment': 'Waiting for payment',
  'payment-link': 'Waiting for payment',
  draft: 'Not sent yet',
  'place-manually': 'Waiting for you to send',
  sending: 'Sending to Curaleaf',
  'curaleaf-check': 'Curaleaf checking',
  'curaleaf-needs-copy': 'Curaleaf needs a clearer copy',
  'placement-stuck': 'Paused',
  'quote-review': 'On hold: price check',
};

/** Phases where the order is still moving through the six steps, so the tracker shows. */
const TRACKED_PHASES: OrderPhaseKind[] = ['take-payment', 'payment-link', 'draft', 'place-manually', 'sending', 'curaleaf-check', 'curaleaf-needs-copy', 'placement-stuck', 'quote-review', 'lab', 'shipped', 'ready', 'collected'];

/**
 * The order dialog, one prescription at a time, in the same parts for every phase: what
 * is happening, the 28-day warning when it applies, the six-step tracker (while the order
 * is still moving), and the one thing to do (or nothing, and who it is waiting on). The
 * header chip carries the status.
 */
function OrderPhaseView(props: OrderPhaseViewProps) {
  const { order, displayOrder, prescription, phase, now } = props;
  // Keep order puts the task back: focus returns to the Cancel order button in it.
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const confirmStep = useConfirmStep();
  const cancelling = Boolean(props.cancelPanel);
  const wasCancelling = useRef(cancelling);
  useEffect(() => {
    if (wasCancelling.current && !cancelling) cancelButtonRef.current?.focus();
    wasCancelling.current = cancelling;
  }, [cancelling]);
  const nameFor = (productId: string) => {
    const item = prescription.items.find(candidate => candidate.productId === productId);
    return item ? props.resolveProductName(item) : 'Curaleaf medicine';
  };
  const guidance = deliveryGuidanceForOrder({ ...displayOrder, prescriptions: [prescription] });
  const expectedBy = guidance ? formatDeliveryDate(guidance.windowEnd) : null;
  const pastExpected = guidance ? londonDateKey(now) > guidance.windowEnd : false;
  const paid = money(order.payment.amount);
  const reportProblem = (shipmentId?: string) => (props.onReportProblem ? () => props.onReportProblem?.(shipmentId) : undefined);

  // The server refunds a prescription on its own only once Curaleaf has cancelled it.
  const prescriptionRefundable = Boolean(order.prescriptionRefundsEnabled && order.backendId && prescription.backendId && prescriptionIsCancelled(prescription));

  let happening: ReactNode = null;
  let icon: LucideIcon = Clock3;
  let alert = false;
  let task: ReactNode = null;
  let afterTask: ReactNode = null;
  const multi = order.prescriptions.length > 1;
  const rxLabel = `Rx ${props.index + 1}`;
  // On an order with several prescriptions, a task about one of them lists only its lines:
  // a refund taken for that prescription, or (passed in) its refund-or-replace.
  const breakdown = (heading: string, options: { refund?: boolean; due?: boolean; card?: boolean; scoped?: boolean } = {}) => {
    const scoped = multi && (options.scoped ?? Boolean(options.refund && displayOrder.refund?.prescriptionId));
    return (
      <PaymentBreakdown
        order={order}
        refund={options.refund ? displayOrder.refund : undefined}
        heading={scoped && options.scoped === undefined ? `${heading} for ${rxLabel}` : heading}
        totalLabel={options.due ? 'To Pay' : options.refund ? 'Total' : 'Paid'}
        nameFor={props.resolveProductName}
        card={options.card}
        prescriptionId={scoped ? prescription.id : undefined}
      />
    );
  };

  // The pharmacy can cancel only while the order awaits payment, so Cancel order sits
  // with the payment tasks. Once paid there is no pharmacy cancel.
  const cancelOrder = props.canCancelOrder ? (
    <button ref={cancelButtonRef} type="button" className="btn btn-secondary" onClick={props.onCancelOrder}>
      <XCircle size={14} aria-hidden="true" /> Cancel Order
    </button>
  ) : null;

  switch (phase.kind) {
    case 'take-payment':
      icon = Banknote;
      happening = `The patient owes ${paid}. Once you take payment, the order goes to Curaleaf.`;
      task = <TakePaymentTask order={order} form={props.manualForm} busy={props.paymentBusy} onChange={props.onManualFormChange} onRecord={props.onRecordManual} breakdown={breakdown('What the patient is paying for', { due: true })} cancel={cancelOrder} />;
      break;
    case 'payment-link':
      happening = `Payment link for ${paid} sent ${formatDate(order.payment.sentAt, true)}. Waiting for the patient to pay.`;
      task = (
        <PhaseIdle action={(
          <>
            {cancelOrder}
            <button
              type="button"
              className="btn btn-secondary"
              disabled={props.paymentLinkBusy}
              onClick={() => confirmStep.ask({
                icon: RefreshCw,
                body: `This will stop the patient's current payment link working and create a new one for ${paid}. The new link is copied for you to send.`,
                onConfirm: props.onPaymentLinkResend,
              })}
            >
              <RefreshCw size={14} aria-hidden="true" /> {props.paymentLinkBusy ? 'Sending…' : 'Send a New Link'}
            </button>
          </>
        )}>
          The order moves on by itself when the patient pays. A new link stops the old one working.
        </PhaseIdle>
      );
      break;
    case 'draft':
      icon = FileText;
      happening = 'This order has not been sent to the patient for payment yet.';
      task = <PhaseIdle action={cancelOrder}>Finish the order and send it to the patient to pay.</PhaseIdle>;
      break;
    case 'place-manually':
      icon = Send;
      happening = `Paid. Automatic sending is off for this pharmacy, so the order waits for you.`;
      task = (
        <PhaseTask
          id={`place-${prescription.id}`}
          title="Send the order to Curaleaf"
          detail="Curaleaf’s price is checked again when you send it."
          actions={(
            <button
              type="button"
              className="btn btn-primary"
              disabled={props.fulfilmentBusy}
              onClick={() => confirmStep.ask({
                icon: Send,
                body: 'This will send the order to Curaleaf. Curaleaf’s price is checked again before it goes.',
                onConfirm: props.onManualPlace,
              })}
            >
              <Send size={14} aria-hidden="true" /> {props.fulfilmentBusy ? 'Placing…' : 'Place Prescription'}
            </button>
          )}
        />
      );
      break;
    case 'sending':
      icon = Send;
      happening = 'Paid. Sending the order to Curaleaf.';
      task = <PhaseIdle>Curaleaf gets the order automatically.</PhaseIdle>;
      break;
    case 'curaleaf-check': {
      happening = phase.waitingOn === 'prescriber'
        ? 'Curaleaf is checking the prescriber before it accepts the order.'
        : 'Curaleaf is checking the prescription.';
      alert = Boolean(phase.followUpOverdue);
      const followUp = phase.followUpAt
        ? phase.followUpOverdue
          ? ` A follow-up call to Curaleaf was due ${formatDate(phase.followUpAt, true)}.`
          : ` If nothing changes by ${formatDate(phase.followUpAt, true)}, call Curaleaf.`
        : '';
      task = <PhaseIdle>Curaleaf is checking it. We check with them automatically and send the order as soon as they approve it.{followUp}</PhaseIdle>;
      break;
    }
    case 'curaleaf-needs-copy':
      icon = AlertTriangle;
      alert = true;
      happening = 'Curaleaf asked for a clearer copy of the prescription.';
      task = (
        <PhaseTask
          id={`copy-${prescription.id}`}
          title="Send Curaleaf a clearer copy"
          detail="Call Curaleaf, then upload a legible copy. Keep this order: do not replace or refund it while Curaleaf waits for the copy."
          note={phase.followUpAt ? `${phase.followUpOverdue ? 'Follow-up was due' : 'Follow up by'} ${formatDate(phase.followUpAt, true)}.` : null}
        />
      );
      break;
    case 'placement-stuck':
      icon = AlertTriangle;
      alert = true;
      happening = phase.terminal ? 'Curaleaf cannot accept this order as it is.' : 'Sending to Curaleaf is paused because some details need correcting.';
      task = (
        <PhaseTask
          id={`stuck-${prescription.id}`}
          title={phase.terminal ? 'Decide what happens to this order' : 'Correct the details, then try again'}
          detail={phase.terminal
            ? 'It cannot be sent automatically. Check the pharmacy task for this order before you replace or refund it.'
            : 'Check the pharmacy task for this order before you try again. No refund has been started.'}
        />
      );
      break;
    case 'quote-review':
      icon = AlertTriangle;
      happening = quoteReviewSentence(displayOrder);
      task = (
        <QuoteReviewTask
          order={displayOrder}
          busy={props.quoteReviewBusy}
          canCancelOrder={props.canCancelOrder}
          onResolve={props.onQuoteReviewResolve}
          onCancelOrder={props.onCancelOrder}
        />
      );
      break;
    case 'lab': {
      icon = Package;
      const { total, accepted, collected, withCuraleaf } = phase.packs;
      const when = guidance
        ? pastExpected ? ` It was expected by ${expectedBy}.` : ` Expected ${deliveryRange(guidance)}.`
        : '';
      happening = collected > 0
        ? `${collected} of ${packLabel(total)} collected. ${withCuraleaf === 1 ? 'The other pack is' : `The other ${withCuraleaf} packs are`} still with Curaleaf.${when}`
        : accepted >= total
          ? `Curaleaf’s lab has accepted ${total === 1 ? 'the pack' : `all ${total} packs`} and is packing ${itThem(total)}.${when}`
          : accepted > 0
            ? `Curaleaf’s lab has accepted ${accepted} of ${packLabel(total)}.${when}`
            : `Curaleaf has the order. Their lab has not accepted it yet.${when}`;
      alert = pastExpected;
      task = (
        <PhaseIdle action={pastExpected && props.onReportProblem ? (
          <button type="button" className="btn btn-secondary" onClick={() => props.onReportProblem?.()}>
            <PhoneCall size={14} aria-hidden="true" /> Chase Curaleaf
          </button>
        ) : undefined}>
          {collected > 0
            ? 'Curaleaf sends the rest next.'
            : accepted > 0
              ? 'Curaleaf ships it next. Check it in when it arrives.'
              : 'Curaleaf’s lab accepts it next, then ships it. Check it in when it arrives.'}
        </PhaseIdle>
      );
      break;
    }
    case 'shipped':
      icon = pastExpected ? AlertTriangle : Truck;
      alert = pastExpected;
      happening = shippedSentence(phase.parcel, expectedBy, pastExpected);
      task = (
        <ParcelTask
          prescription={prescription}
          parcel={phase.parcel}
          now={now}
          overdue={pastExpected}
          busy={props.fulfilmentBusy}
          nameFor={nameFor}
          onAccept={() => props.onAcceptDelivery(phase.parcel.shipmentId)}
          onReportProblem={reportProblem(phase.parcel.shipmentId)}
        />
      );
      break;
    case 'ready': {
      icon = PackageCheck;
      const { total, onShelf, collected, withCuraleaf } = phase.packs;
      const partial = prescriptionSupplyIncomplete(prescription);
      const lines = (prescription.fulfilmentLines ?? []).length
        ? prescription.items.map(item => {
          const line = prescription.fulfilmentLines?.find(candidate => candidate.productId === item.productId);
          return { key: item.productId, name: nameFor(item.productId), packs: Math.max(0, (line?.received ?? 0) - (line?.collected ?? 0)) };
        }).filter(line => line.packs > 0)
        : prescription.items.map(item => ({ key: item.productId, name: nameFor(item.productId), packs: item.qty }));
      const checkedInAt = prescription.goodsInAt ? new Date(prescription.goodsInAt) : null;
      const notice = checkedInAt ? collectionEmailNotice(checkedInAt) : null;
      const emailAt = notice ? (notice.immediate ? checkedInAt! : notice.sendAt) : null;
      const emailed = emailAt ? ` The patient ${emailAt <= now ? 'was' : 'is'} emailed ${formatDate(emailAt, true)}.` : '';
      const parcel = phase.parcel;
      happening = partial
        ? [
          `${onShelf} of ${packLabel(total)} ${isAre(onShelf)} ready.`,
          parcel ? `${packLabel(parcel.arrivingPacks)} ${isAre(parcel.arrivingPacks)} with the courier.` : null,
          withCuraleaf > 0 ? `${packLabel(withCuraleaf)} ${isAre(withCuraleaf)} still with Curaleaf.` : null,
        ].filter(Boolean).join(' ') + emailed
        : `${collected > 0 ? `${collected} of ${packLabel(total)} collected. ` : ''}${packLabel(onShelf)} ${isAre(onShelf)} on the shelf.${emailed}`;
      const shipmentIds = prescription.shipmentIds?.length ? prescription.shipmentIds : prescription.shipmentId ? [prescription.shipmentId] : [];
      const readyShipmentId = shipmentIds.find(id => prescription.shipmentStates?.[id] === 'ready_for_collection')
        ?? shipmentIds.find(id => prescription.shipmentStates?.[id] !== 'collected');
      task = (
        <>
          <PhaseTask
            id={`handover-${prescription.id}`}
            title={partial ? `Hand over ${packLabel(onShelf)} now` : 'Hand over to the patient'}
            detail={partial
              ? 'The patient can take these now. The rest follows when it arrives.'
              : 'When the patient comes in, hand over everything on this list.'}
            actions={(
              <button type="button" className="btn btn-primary" disabled={props.handoutBusy} onClick={() => props.onHandOver(partial, partial ? readyShipmentId : undefined)}>
                <Check size={15} aria-hidden="true" /> {partial ? `Hand Over ${packLabel(onShelf)}` : 'Hand Over'}
              </button>
            )}
          >
            {lines.length ? (
              <div className="order-task__list">
                <PackList id={`shelf-${prescription.id}`} heading="On the Shelf" lines={lines} items={prescription.items} />
              </div>
            ) : null}
          </PhaseTask>
          {parcel ? (
            <ParcelTask
              prescription={prescription}
              parcel={parcel}
              now={now}
              overdue={false}
              busy={props.fulfilmentBusy}
              nameFor={nameFor}
              primary={false}
              onAccept={() => props.onAcceptDelivery(parcel.shipmentId)}
              onReportProblem={reportProblem(parcel.shipmentId)}
            />
          ) : null}
        </>
      );
      break;
    }
    case 'collected': {
      icon = CheckCircle2;
      const handedOver = (displayOrder as PatientOrder & { handoutAt?: Date | string | null }).handoutAt;
      happening = `Collected by the patient${handedOver ? ` on ${formatDate(handedOver)}` : ''}.`;
      task = <PhaseIdle>This order is complete.</PhaseIdle>;
      break;
    }
    case 'cancel-pending':
      happening = 'You asked to cancel this order, but Curaleaf still has it. Nothing can be refunded or replaced until they confirm.';
      task = props.mayCallCuraleaf ? (
        <PhaseTask
          id={`cancel-call-${prescription.id}`}
          title="Call Curaleaf to cancel"
          detail="Ask them to cancel the purchase order. This order updates when Curaleaf confirms."
          actions={(
            <button type="button" className="btn btn-primary" onClick={props.onCallCuraleaf}>
              <PhoneCall size={14} aria-hidden="true" /> Call Curaleaf
            </button>
          )}
        />
      ) : <PhaseIdle>Waiting for Curaleaf to confirm the cancellation.</PhaseIdle>;
      break;
    case 'replace-or-refund': {
      icon = XCircle;
      const supplierCancelled = supplierCancelledAfterCall(displayOrder);
      // With two prescriptions, say which one ended: the other may still be on its way.
      // Its money is its own medicines, unless the refund has to be of the whole payment
      // (nothing else live and Curaleaf never cancelled it), when every line is in play.
      const ownLines = multi && (prescriptionRefundable || props.partialPrescription);
      const ownPaid = money(prescription.items.reduce((sum, item) => sum + item.retail * item.qty, 0));
      const reason = order.cancellation?.reason === 'patient_request'
        ? 'This order was cancelled at the patient’s request.'
        : displayOrder.prescriptions.some(candidate => candidate.status === 'cancelled' || candidate.purchaseOrderState === 'CANCELLED') && supplierCancelled
          ? `Curaleaf cancelled ${multi ? rxLabel : 'this order'}.`
          : order.unresolvedReason === 'rejected' || order.quoteReview?.status === 'recreate_required'
            ? 'Curaleaf rejected this prescription.'
            : order.isExpired || order.unresolvedReason === 'expired'
              ? 'This prescription passed its 28-day limit.'
              : multi ? `${rxLabel} was cancelled.` : 'This order was cancelled.';
      happening = ownLines
        ? `${reason} The patient paid ${ownPaid} for its medicines.`
        : `${reason} The patient paid ${paid}${multi ? ' for the whole order' : ''}.`;
      task = (
        <ReplaceOrRefundTask
          key={prescription.id}
          order={order}
          displayOrder={displayOrder}
          prescription={prescription}
          index={props.index}
          perPrescription={prescriptionRefundable}
          canReplace={props.canReplace}
          partialPrescription={props.partialPrescription}
          busy={props.refundBusy}
          onReplace={props.onReplace}
          onRequestRefund={props.onRequestRefund}
          breakdown={breakdown(
            ownLines ? `What the patient paid for ${rxLabel}` : multi ? 'What the patient paid, for the whole order' : 'What the patient paid for',
            { scoped: ownLines },
          )}
        />
      );
      break;
    }
    case 'refund-due': {
      icon = Banknote;
      const reference = refundPaymentReference(displayOrder);
      happening = `Refund ${money((displayOrder.refund?.amountPence ?? 0) / 100)} to the patient ${refundMethod(displayOrder)}${reference ? ` (payment ${reference})` : ''}.`;
      task = (
        <RefundDueTask
          order={displayOrder}
          busy={props.refundBusy}
          refundReferenceFor={props.refundReferenceFor}
          onRefundReferenceChange={props.onRefundReferenceChange}
          onConfirmRefund={props.onConfirmRefund}
          breakdown={breakdown('What you are refunding', { refund: true })}
        />
      );
      break;
    }
    case 'refund-checking':
      icon = RefreshCw;
      happening = `Refund reference ${displayOrder.refund?.externalReference ? `${displayOrder.refund.externalReference} ` : ''}recorded. Waiting for Worldpay to confirm it matches the payment.`;
      task = <PhaseIdle>{displayOrder.refund?.verificationMessage ?? 'Worldpay confirms it automatically.'}</PhaseIdle>;
      afterTask = breakdown('What is being refunded', { refund: true, card: true });
      break;
    case 'refund-reconcile':
      icon = AlertTriangle;
      alert = true;
      happening = 'The refund could not be matched to the original payment.';
      task = (
        <PhaseTask
          id={`reconcile-${prescription.id}`}
          title="Finance needs to check this refund"
          detail={displayOrder.refund?.verificationMessage ?? 'The refund reference or amount did not match the original payment.'}
          note="Do not archive this order yet."
        >
          {breakdown('What is being refunded', { refund: true })}
        </PhaseTask>
      );
      break;
    case 'closed': {
      icon = CheckCircle2;
      const refundedAt = displayOrder.refund?.confirmedAt ?? order.resolution?.resolvedAt ?? null;
      happening = phase.how === 'refunded'
        ? `Closed. ${money((displayOrder.refund?.amountPence ?? Math.round(order.payment.amount * 100)) / 100)} refunded${refundedAt ? ` on ${formatDate(refundedAt)}` : ''}.`
        : phase.how === 'replaced'
          ? 'Closed. The patient’s payment moved to a replacement order.'
          : phase.how === 'split'
            ? 'Closed. The packs supplied and the cancelled remainder are all accounted for.'
            : phase.how === 'cancelled'
              ? order.payment.paidAt ? 'Cancelled.' : 'Cancelled before the patient paid.'
              : 'Closed. The cancellation is resolved.';
      task = <PhaseIdle>This order is kept for the audit trail.</PhaseIdle>;
      if (phase.how === 'refunded') afterTask = breakdown(displayOrder.refund ? 'What was refunded' : 'What the patient paid for', { refund: Boolean(displayOrder.refund), card: true });
      break;
    }
    case 'rejected':
      icon = ShieldAlert;
      alert = true;
      happening = 'Curaleaf rejected this prescription.';
      task = (
        <PhaseTask
          id={`rejected-${prescription.id}`}
          title="Start again with a valid prescription"
          detail="Check why Curaleaf rejected it, then create a new order with a valid prescription."
        />
      );
      break;
    case 'archived':
      icon = Archive;
      happening = 'This prescription passed its 28-day limit and was archived.';
      task = <PhaseIdle>It is kept for the audit trail.</PhaseIdle>;
      break;
  }

  return (
    <section className="order-phase" aria-label={props.label}>
      <PhaseNow icon={icon} alert={alert}>{happening}</PhaseNow>
      <ExpiryCountdown order={order} now={now} />
      {TRACKED_PHASES.includes(phase.kind) ? (
        <PhaseTracker order={order} prescription={prescription} preOrder={PRE_ORDER_STEP[phase.kind] ?? 'Waiting for Curaleaf'} />
      ) : null}
      {props.cancelPanel ?? <>{task}{afterTask}</>}
      {confirmStep.dialog}
    </section>
  );
}

function LedgerCopyButton({ detailKey, copyKey, value, label, copiedDetailKey, onCopy }: {
  detailKey: string;
  copyKey: string;
  value: string;
  label: string;
  copiedDetailKey: string | null;
  onCopy: (key: string, text: string) => void;
}) {
  return (
    <button
      type="button"
      className="order-ledger__copy-btn"
      onClick={() => onCopy(copyKey, value)}
      title={`Copy ${label}`}
      aria-label={`Copy ${label}`}
    >
      {copiedDetailKey === detailKey ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
    </button>
  );
}

function LedgerValue({ children, mono = false, muted = false, title }: {
  children: React.ReactNode;
  mono?: boolean;
  muted?: boolean;
  title?: string;
}) {
  return (
    <span
      className={`order-ledger__value ${mono ? 'order-ledger__value--mono' : ''} ${muted ? 'order-ledger__value--muted' : ''}`}
      title={title}
    >
      {children}
    </span>
  );
}

function OrderDetailsDrawer({ order, selectedPrescription, selectedPrescriptionIndex, pharmacyName, showOrderDetails, onToggle, copiedDetailKey, onCopy, resolveProductName }: {
  order: PatientOrder;
  selectedPrescription: Prescription | null;
  selectedPrescriptionIndex: number;
  pharmacyName: string | null;
  showOrderDetails: boolean;
  onToggle: () => void;
  copiedDetailKey: string | null;
  onCopy: (key: string, text: string) => void;
  resolveProductName: (item: { name?: string; productId: string; formulaId?: string }) => string;
}) {
  const detailOrder = selectedPrescription ? { ...order, prescriptions: [selectedPrescription] } : order;
  const consignments = collectOrderConsignments(detailOrder);
  const courierLabel = orderCourierLabel(detailOrder);
  const deliveryDestination = orderDeliveryDestination(detailOrder, pharmacyName);
  const paymentReference = order.payment.manualReference ?? order.payment.ref ?? null;
  const prescriptionTotal = order.prescriptions.reduce((sum, rx) => sum + rxRevenue(rx), 0);
  const discount = discountPence(Math.round(prescriptionTotal * 100), order.discount) / 100;
  const registration = selectedPrescription?.prescriberGmcNumber
    ? `GMC ${selectedPrescription.prescriberGmcNumber}`
    : selectedPrescription?.prescriberGphcNumber
      ? `GPhC ${selectedPrescription.prescriberGphcNumber}`
      : null;

  return (
    <div className="order-details-drawer">
      <button
        type="button"
        className="order-details-drawer__toggle-btn"
        onClick={onToggle}
        aria-expanded={showOrderDetails}
        aria-controls="order-details-drawer-content"
      >
        <strong>{showOrderDetails ? 'Hide Details' : 'Order Details'}</strong>
        {showOrderDetails ? <ChevronUp size={18} aria-hidden="true" /> : <ChevronDown size={18} aria-hidden="true" />}
      </button>

      {showOrderDetails ? (
        <div id="order-details-drawer-content" className="order-details-drawer__content">
          {selectedPrescription ? <section className="order-details-block order-details-block--prescriptions">
            <h3>{`Prescription ${selectedPrescriptionIndex + 1} details`}</h3>
            <div className="order-details-prescription-grid">
                  <article className="order-details-prescription-card" key={selectedPrescription.id}>
                    <h4>{prescriptionStatusLabel(selectedPrescription)}</h4>
                    <dl className="order-details-kv">
                      <div>
                        <dt>Curaleaf PO</dt>
                        <dd className="order-details-value">
                          <LedgerValue mono>{selectedPrescription.purchaseOrderId ?? 'No Curaleaf PO created yet'}</LedgerValue>
                          {selectedPrescription.purchaseOrderId ? <LedgerCopyButton detailKey={`po_${selectedPrescription.id}`} copyKey={`po_${selectedPrescription.id}`} value={selectedPrescription.purchaseOrderId} label="PO reference" copiedDetailKey={copiedDetailKey} onCopy={onCopy} /> : null}
                        </dd>
                      </div>
                      {selectedPrescription.serialNumber ? (
                        <div>
                          <dt>Prescription serial</dt>
                          <dd className="order-details-value">
                            <LedgerValue mono>{selectedPrescription.serialNumber}</LedgerValue>
                            <LedgerCopyButton detailKey={`serial_${selectedPrescription.id}`} copyKey={`serial_${selectedPrescription.id}`} value={selectedPrescription.serialNumber} label="serial number" copiedDetailKey={copiedDetailKey} onCopy={onCopy} />
                          </dd>
                        </div>
                      ) : null}
                      {selectedPrescription.curaleafPrescriptionId ? (
                        <div>
                          <dt>Curaleaf prescription</dt>
                          <dd className="order-details-value">
                            <LedgerValue mono>{selectedPrescription.curaleafPrescriptionId}</LedgerValue>
                            <LedgerCopyButton detailKey={`rx_${selectedPrescription.id}`} copyKey={`rx_${selectedPrescription.id}`} value={selectedPrescription.curaleafPrescriptionId} label={`Prescription ${selectedPrescriptionIndex + 1} Rx ID`} copiedDetailKey={copiedDetailKey} onCopy={onCopy} />
                          </dd>
                        </div>
                      ) : null}
                      {selectedPrescription.prescriber || registration ? (
                        <div>
                          <dt>Prescriber</dt>
                          <dd><LedgerValue>{[selectedPrescription.prescriber, registration].filter(Boolean).join(' · ')}</LedgerValue></dd>
                        </div>
                      ) : null}
                      {selectedPrescription.issueDate ? <div><dt>Issued</dt><dd><LedgerValue>{formatDate(selectedPrescription.issueDate)}</LedgerValue></dd></div> : null}
                      {selectedPrescription.expiryDate ? <div><dt>Expires</dt><dd><LedgerValue>{formatDate(selectedPrescription.expiryDate)}</LedgerValue></dd></div> : null}
                    </dl>
                  </article>
            </div>
            <dl className="order-details-kv order-details-kv--products">
              {selectedPrescription.items.map((item, itemIdx) => (
                <div key={`${selectedPrescription.id}-${item.productId}-${itemIdx}`}>
                  <dt className="order-details-product">
                    <span className="order-details-product-name" title={resolveProductName(item)}>{resolveProductName(item)}</span>
                    <span className="order-details-qty">{item.qty} × {money(item.retail)}</span>
                  </dt>
                  <dd><LedgerValue>{money(item.retail * item.qty)}</LedgerValue></dd>
                </div>
              ))}
              <div className="order-details-total"><dt>Prescription subtotal</dt><dd><LedgerValue>{money(rxRevenue(selectedPrescription))}</LedgerValue></dd></div>
            </dl>
          </section> : null}

          {consignments.length ? (
            <section className="order-details-block">
              <h3>Dispatch</h3>
              <p className="order-details-summary">
                {[courierLabel, deliveryDestination].filter(Boolean).join(' · ') || 'Curaleaf courier'}
              </p>
              <ul className="order-details-consignments">
                {consignments.map((consignment, index) => (
                  <li key={consignment.id}>
                    <span>
                      <strong>{consignments.length > 1 ? `Consignment ${index + 1}` : 'Consignment'}</strong>
                      {' · '}
                      {consignment.statusLabel}
                      {consignment.packCount ? ` · ${consignment.packCount} pack${consignment.packCount === 1 ? '' : 's'}` : ''}
                    </span>
                    <span className="order-details-value">
                      <LedgerValue mono>{shortConsignmentId(consignment.id)}</LedgerValue>
                      <LedgerCopyButton detailKey={`shp_${consignment.id}`} copyKey={`shp_${consignment.id}`} value={consignment.id} label="consignment ID" copiedDetailKey={copiedDetailKey} onCopy={onCopy} />
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className="order-details-block">
            <h3>{order.payment.status === 'paid' ? 'Order Payment' : 'Order Amount Due'}</h3>
            <dl className="order-details-kv">
              <div><dt>Prescription total</dt><dd><LedgerValue>{money(prescriptionTotal)}</LedgerValue></dd></div>
              {/* The lines carry their full price, so the discount is shown to make them add up to the total. */}
              {discount > 0 ? (
                <div>
                  <dt>Discount</dt>
                  <dd><LedgerValue>−{money(discount)}</LedgerValue></dd>
                </div>
              ) : null}
              {order.dispensingFee ? (
                <div>
                  <dt>Dispensing fee</dt>
                  <dd><LedgerValue>{money(order.dispensingFee)}</LedgerValue></dd>
                </div>
              ) : null}
              {order.pharmacyDelivery ? (
                <div>
                  <dt>Pharmacy Delivery</dt>
                  <dd><LedgerValue>{money(order.pharmacyDelivery)}</LedgerValue></dd>
                </div>
              ) : null}
              <div className="order-details-total">
                <dt>Total</dt>
                <dd><LedgerValue>{money(order.payment.amount)}</LedgerValue></dd>
              </div>
            </dl>
            <p className="order-details-summary">
              {[
                order.payment.route === 'worldpay' ? 'Worldpay' : 'Pharmacy managed',
                order.payment.paidAt ? `Paid ${formatDate(order.payment.paidAt, true)}` : order.payment.sentAt ? `Requested ${formatDate(order.payment.sentAt, true)}` : null,
                paymentReference && !order.prescriptions.some(rx => rx.purchaseOrderId === paymentReference) ? `Ref ${paymentReference}` : null,
              ].filter(Boolean).join(' · ')}
            </p>
          </section>

          <section className="order-details-block order-details-block--timeline">
            <details className="order-activity-log">
              <summary>
                <ChevronDown size={14} aria-hidden="true" />
                Activity Log
              </summary>
              <p className="order-activity-log__help">Sources show whether a step was recorded by pharmacy staff or completed automatically. Times are exact audit timestamps.</p>
              <OrderTimeline order={order} />
            </details>
          </section>
        </div>
      ) : null}
    </div>
  );
}

function OrderTimeline({ order }: { order: PatientOrder & { handoutAt?: Date | string | null; handoutRecipient?: string | null } }) {
  const events = buildOrderTimelineEvents(order);
  if (!events.length) {
    return <p className="order-ledger__empty">No activity recorded yet.</p>;
  }
  return (
    <ol className="order-details-timeline">
      {events.map((event, index) => (
        <li key={`${event.label}-${index}`}>
          <span className={`order-details-timeline__marker order-details-timeline__marker--${event.source.toLowerCase().replaceAll(' ', '-')}`} aria-hidden="true" />
          <div className="order-details-timeline__event">
            <span className="order-details-timeline__heading">
              <strong>{event.label}</strong>
              <small className="order-details-timeline__source">{event.source}</small>
            </span>
            {event.detail && !event.detail.startsWith('PO ') ? <small>{event.detail}</small> : null}
          </div>
          <div className="order-details-timeline__meta">
            {event.date ? <time dateTime={new Date(event.date).toISOString()}>{formatTimelineDate(event.date)}</time> : null}
            {event.detail?.startsWith('PO ') ? <small>{event.detail}</small> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
