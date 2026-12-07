import { formatUkDate, formatUkDateTime } from '../utils/ukDates';
import { useEffect, useMemo, useRef, useState } from 'react';
import { SlidersHorizontal, AlertTriangle, ArrowDownWideNarrow, ArrowUpNarrowWide, CheckCircle, History, Stethoscope, UserRound, ChevronDown, ChevronRight, Clock3, Inbox, Lock, Mail, MapPin, Package, Pencil, Phone, Plus, RefreshCw, Search, Users, X, XCircle, type LucideIcon } from 'lucide-react';
import { PATIENT_PRICE_LABEL, WHOLESALE_LABEL, formatMargin, getUnresolvedReason, marginPercent, marginToneClass, orderReference, useApp, money, orderRevenue, RX_STATUS_LABELS } from '../context/AppContext';
import type { CRMPatient, EligibilitySubmission, PatientOrder, PendingEnquiry } from '../context/AppContext';
import { onboardingStatusLabel, onboardingStatusPillClass } from '../utils/onboardingStatus';
import { compactPatientName } from '../utils/patientName';
import { formatPatientDob } from '../utils/patientDob';
import { conditionLabel } from '@hhh/domain';
import RecordDialog, { allocateRecordLayer, RecordDialogClose } from '../components/RecordDialog';
import ConditionList from '../components/ConditionList';
import ConditionEditor from '../components/ConditionEditor';
import { markEnquiryOpened, updatePatientConditions } from '../shared/api';
import MedicineLabel from '../components/MedicineLabel';
import { CopyFact, Fact, RecordCard } from '../components/admin/RecordParts';
import { canCreateOrderForPatient } from '../utils/patientOrderEligibility';
import { isLocalPortalPreview } from '../dev/localPortalPreview';
import { isOpenPharmacyWorkspace, isTrainingSandboxPatient } from '../training/workspace';
import { isNegativeEligibilityStatus, pharmacyDecisionReason } from '../utils/eligibilityPresentation';
import {
  derivePatientJourneyStage,
  PATIENT_JOURNEY_STEPS,
  patientClinicalProfile,
  patientJourneyStepIndex,
  portalSourceLabel,
  type PatientJourneyStage,
} from '../utils/pharmacyPatientDirectory';
import { orderAwaitingCuraleafCancel, orderCancellationResolution, orderRequiresCuraleafCancel } from '../utils/orderStage';
import {
  directoryContextFromHistory,
  patientCrmUrl,
  selectedCrmKeyFromSearch,
  type PatientDirectoryFilter,
} from '../utils/patientDirectoryNavigation';
import {
  comparePatientSortValues,
  directoryStatusMatchesChip,
  enquiryDirectoryStatus,
  PATIENT_SORT_DEFAULT_DIRECTION,
  patientSortDirectionLabel,
  type PatientSortDirection,
  type PatientSortKey,
  isOpenEnquiryStatus,
  PATIENT_DIRECTORY_CHIPS,
  patientCrmGroup,
  patientCrmRecordKey,
  patientCrmStatusMeta,
  type PatientCrmIcon,
  type PatientDirectoryChip,
  type PatientDirectoryStatus,
  type PatientEnquiryDirectoryStatus,
} from '../utils/patientCrm';

/** Placeholders keep every row present so a gap reads as "we do not hold this". */
const NOT_RECORDED = 'Not recorded';
const EMPTY_FIELD = '—';
/** A blank form answer: shown, because a missing detail is itself information, but muted. */
const notAnswered = <span className="pharmacy-details__empty">Not answered</span>;
const notRecorded = <span className="pharmacy-details__empty">{NOT_RECORDED}</span>;

/**
 * Older eligibility records often stored the postcode as the whole address, which
 * then rendered twice in the contact card. Collapse that case to a single line.
 */
function patientAddressLines(address: string | undefined, postcode: string | undefined) {
  const line = (address ?? '').trim();
  const code = (postcode ?? '').trim();
  const comparable = (value: string) => value.replace(/\s+/g, '').toLowerCase();
  if (!code) return { line, postcode: '', postcodeIsSeparate: false };
  if (!line) return { line: code, postcode: code, postcodeIsSeparate: false };
  return {
    line,
    postcode: code,
    postcodeIsSeparate: comparable(line) !== comparable(code),
  };
}

interface UnifiedPatient {
  id: string;
  name: string;
  email: string;
  mobile: string;
  dob: string;
  crmPatient: CRMPatient | null;
  submission: EligibilitySubmission | null;
  orders: PatientOrder[];
}

interface CrmRecord {
  key: string;
  kind: 'enquiry' | 'patient';
  id: string;
  name: string;
  email: string;
  mobile: string;
  dob: string;
  primaryCondition: string;
  sourceLabel: string | null;
  /** Street address is patient-record only; the enquiry contract exposes a postcode. */
  address: string;
  postcode: string;
  caseReference: string;
  enquiry: PendingEnquiry | null;
  patient: UnifiedPatient | null;
  status: ReturnType<typeof deriveStatus>;
  journey: PatientJourneyStage;
  hasCrmRecord: boolean;
  hasOpenOrder: boolean;
  needsAction: boolean;
  readyForCollection: boolean;
  overdueCollection: boolean;
}

const CRM_ICONS: Record<PatientCrmIcon, LucideIcon> = {
  inbox: Inbox,
  alert: AlertTriangle,
  package: Package,
  check: CheckCircle,
  users: Users,
  clock: Clock3,
  lock: Lock,
};

function supplierOrderCancelled(order: PatientOrder) {
  return order.prescriptions.some(prescription => prescription.purchaseOrderState === 'CANCELLED' || prescription.status === 'cancelled')
    || order.curaleafCancellation?.status === 'confirmed'
    || order.cancellation?.status === 'refund_required'
    || order.unresolvedReason === 'cancelled';
}

function orderExceptionReason(order: PatientOrder): 'rejected' | 'expired' | 'cancelled' | null {
  if (order.prescriptions.length > 0 && order.prescriptions.every(prescription => prescription.status === 'collected')) return null;
  if (order.unresolvedReason === 'rejected' || order.quoteReview?.status === 'recreate_required') return 'rejected';
  if (supplierOrderCancelled(order)) return 'cancelled';
  if (order.unresolvedReason === 'expired' || order.lifecycleStatus === 'archived' || order.isExpired) return 'expired';
  const unresolved = getUnresolvedReason(order);
  if (unresolved === 'cancelled' || unresolved === 'rejected' || unresolved === 'expired') return unresolved;
  return null;
}

function operationalOrder(order: PatientOrder) {
  return order.lifecycleStatus !== 'cancelled' && !orderExceptionReason(order);
}

function orderNeedsResolution(order: PatientOrder) {
  if (order.redoneByOrderId) return false;
  if (orderAwaitingCuraleafCancel(order)) return true;
  return Boolean(orderExceptionReason(order)) && order.refund?.status !== 'completed';
}

function deriveStatus(p: UnifiedPatient): { label: string; compactLabel: string; pill: string } {
  if (p.orders.length > 0) {
    const cancellationPending = p.orders.find(order => orderAwaitingCuraleafCancel(order) && !order.redoneByOrderId);
    if (cancellationPending) return { label: 'Supplier cancellation pending', compactLabel: 'Cancellation pending', pill: 'pill-red' };
    const cancellationAction = p.orders.find(order => orderCancellationResolution(order) === 'needs-action' && !order.redoneByOrderId);
    if (cancellationAction?.refund?.status === 'pending_confirmation' || cancellationAction?.cancellation?.status === 'refund_required') {
      return { label: 'Refund confirmation needed', compactLabel: 'Refund due', pill: 'pill-red' };
    }
    if (cancellationAction) return { label: 'Cancellation needs action', compactLabel: 'Action needed', pill: 'pill-red' };
    const unresolved = p.orders.find(order => orderExceptionReason(order) && !order.redoneByOrderId);
    if (unresolved?.refund?.status === 'pending_confirmation') return { label: 'Refund confirmation needed', compactLabel: 'Refund pending', pill: 'pill-amber' };
    if (unresolved && orderCancellationResolution(unresolved) === 'refunded') return { label: 'Refunded', compactLabel: 'Refunded', pill: 'pill-neutral' };
    if (unresolved?.refund?.status === 'completed' && !orderRequiresCuraleafCancel(unresolved)) return { label: 'Refunded', compactLabel: 'Refunded', pill: 'pill-neutral' };
    if (unresolved) {
      const replacementDraft = p.orders.some(order => order.payment.status === 'none' && order.redoContext?.originalOrderId === unresolved.id);
      return replacementDraft
        ? { label: 'Replacement in progress', compactLabel: 'Replacing', pill: 'pill-info' }
        : { label: 'Paid order needs resolution', compactLabel: 'Action needed', pill: 'pill-red' };
    }
    const operational = p.orders.filter(operationalOrder);
    if (operational.some(o => o.payment.status === 'paid' && o.prescriptions.some(rx => rx.status === 'ready')))
      return { label: 'Ready To Collect', compactLabel: 'Ready To Collect', pill: 'pill-green' };
    if (operational.some(o => o.payment.status === 'paid' && o.prescriptions.some(rx => rx.status !== 'ready' && rx.status !== 'collected')))
      return { label: 'In fulfilment', compactLabel: 'Fulfilment', pill: 'pill-info' };
    if (operational.some(o => o.payment.status === 'paid' && o.prescriptions.every(rx => rx.status === 'collected')))
      return { label: 'Collected', compactLabel: 'Collected', pill: 'pill-neutral' };
    if (operational.some(o => o.payment.status === 'sent'))
      return { label: 'Awaiting payment', compactLabel: 'Awaiting payment', pill: 'pill-amber' };
    if (operational.some(o => o.payment.status === 'none' && o.prescriptions.some(rx => rx.items.length > 0)))
      return { label: 'Order in progress', compactLabel: 'In progress', pill: 'pill-info' };
  }

  if (p.submission) {
    switch (p.submission.status) {
      case 'Under HHH review':
        return { label: onboardingStatusLabel(p.submission.status), compactLabel: 'Review', pill: onboardingStatusPillClass(p.submission.status) };
      case 'New':
        return { label: onboardingStatusLabel(p.submission.status), compactLabel: 'New', pill: onboardingStatusPillClass(p.submission.status) };
      case 'Approved':
        return { label: onboardingStatusLabel(p.submission.status), compactLabel: 'Onboarded', pill: onboardingStatusPillClass(p.submission.status) };
      case 'Declined':
        return { label: onboardingStatusLabel(p.submission.status), compactLabel: 'Declined', pill: onboardingStatusPillClass(p.submission.status) };
      case 'Rejected':
        return { label: onboardingStatusLabel(p.submission.status), compactLabel: 'Rejected', pill: onboardingStatusPillClass(p.submission.status) };
    }
  }

  if (p.crmPatient) {
    const label = onboardingStatusLabel(p.crmPatient.status);
    return { label, compactLabel: label, pill: onboardingStatusPillClass(p.crmPatient.status) };
  }

  return { label: '—', compactLabel: '—', pill: 'pill-neutral' };
}

function deriveJourneyStage(p: UnifiedPatient): PatientJourneyStage {
  return derivePatientJourneyStage({
    crmPatient: p.crmPatient,
    submission: p.submission,
    orderCount: p.orders.length,
    isNegativeEligibility: isNegativeEligibilityStatus,
  });
}

function journeyLabel(stage: PatientJourneyStage) {
  if (stage === 'declined') return 'Declined';
  if (stage === 'suspended') return 'Suspended';
  return PATIENT_JOURNEY_STEPS[patientJourneyStepIndex(stage)]?.label ?? 'Enquiry';
}

function hasOverdueCollection(orders: PatientOrder[]) {
  return orders.some(order => (
    order.payment.status === 'paid'
    && order.prescriptions.some(rx => {
      if (rx.status !== 'ready' || !rx.readyAt) return false;
      const diffDays = Math.floor((Date.now() - new Date(rx.readyAt).getTime()) / (1000 * 60 * 60 * 24));
      return diffDays >= 10;
    })
  ));
}

function latestOrder(orders: PatientOrder[]) {
  return orders.reduce<PatientOrder | null>((latest, order) => {
    if (!latest || order.date.getTime() > latest.date.getTime()) return order;
    return latest;
  }, null);
}

function latestPaidAt(orders: PatientOrder[]) {
  let latest: Date | null = null;
  for (const order of orders) {
    const paidAt = order.payment.paidAt;
    if (!paidAt) continue;
    if (!latest || paidAt.getTime() > latest.getTime()) latest = paidAt;
  }
  return latest;
}

function patientHasOpenOrder(patient: UnifiedPatient) {
  return patient.orders.some(order => orderExceptionReason(order) ? orderNeedsResolution(order) : order.payment.status === 'sent' || order.prescriptions.some(rx => rx.status !== 'collected'));
}

function patientNeedsAction(patient: UnifiedPatient) {
  const label = deriveStatus(patient).label.toLowerCase();
  return label.includes('needs') || label.includes('refund confirmation');
}

function enquiryDisplayName(enquiry: PendingEnquiry) {
  return `${enquiry.firstName} ${enquiry.surname}`.trim() || enquiry.caseReference;
}

const ENQUIRY_STATUS_PILL: Record<PatientEnquiryDirectoryStatus, string> = {
  'New enquiry': 'pill-info',
  'In progress': 'pill-amber',
  Declined: 'pill-red',
  Withdrawn: 'pill-neutral',
};

function enquiryStatus(enquiry: PendingEnquiry): ReturnType<typeof deriveStatus> {
  const status = enquiryDirectoryStatus(enquiry.displayStatus);
  return {
    label: status,
    compactLabel: status === 'New enquiry' ? 'New' : status,
    pill: ENQUIRY_STATUS_PILL[status],
  };
}

function isClosedEnquiry(enquiry: PendingEnquiry) {
  return !isOpenEnquiryStatus(enquiryDirectoryStatus(enquiry.displayStatus));
}

function newOrderGateMessage(workspaceLive: boolean, patient: UnifiedPatient, trainingDraft: boolean): string | null {
  if (!workspaceLive && !trainingDraft) return 'HHH must flip this workspace live before creating an order.';
  if (!canCreateOrderForPatient(patient.crmPatient)) {
    return 'Orders unlock once HHH marks the patient Referred or Active. Enquiry and review stages must complete first.';
  }
  if (!workspaceLive && trainingDraft) return 'Training draft only. Payment stays locked until Curaleaf is live.';
  if (patient.crmPatient?.status === 'Referred') return 'Create this approved referral’s first prescription order.';
  return 'Create a new prescription order.';
}

function fmtDate(d: Date | string) {
  return formatUkDate(d);
}

function recordMatchesQuery(record: CrmRecord, query: string) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [
    record.name,
    record.email,
    record.mobile,
    record.dob,
    formatPatientDob(record.dob),
    record.primaryCondition ? conditionLabel(record.primaryCondition) : '',
    record.enquiry?.caseReference ?? '',
    record.sourceLabel ?? '',
    record.status.label,
  ].some(value => value.toLowerCase().includes(q));
}

export function emptyCopy(filter: PatientDirectoryFilter, hasSearch: boolean) {
  if (hasSearch) return { title: 'No matching records', detail: 'Try a different name, contact detail, condition, or case reference.' };
  switch (filter) {
    case 'enquiries':
      return { title: 'No open enquiries', detail: 'New QR or website-chosen enquiries appear here until HHH refers them or moves them to another pharmacy.' };
    case 'active':
      return { title: 'No active patients yet', detail: 'Patients appear here once HHH completes referral and activates their pharmacy record.' };
    case 'on-order':
      return { title: 'No patients on order', detail: 'Patients with draft, awaiting payment, or in-fulfilment orders will show in this view.' };
    case 'needs-action':
      return { title: 'Nothing needs action', detail: 'Paid exceptions, cancellations and refund follow-up will appear here.' };
    case 'ready':
      return { title: 'No collections waiting', detail: 'Patients with medicine ready at the pharmacy will appear here.' };
    case 'declined':
      return { title: 'No closed records', detail: 'Declined, rejected or suspended records will appear here.' };
    default:
      return { title: 'Patient CRM is empty', detail: 'Enquiries and referred patients for this pharmacy will appear in one list.' };
  }
}

export default function Patients() {
  const { state, dispatch } = useApp();
  // Demo mode and local preview both run on the demo data set, so neither writes to the server.
  const sandboxPortal = isLocalPortalPreview || state.demoMode;
  const [search, setSearch] = useState('');
  const [, setActiveFilter] = useState<PatientDirectoryFilter>('all');
  const [openPatients, setOpenPatients] = useState<Array<{ key: string; layer: number }>>(() => {
    const initial = selectedCrmKeyFromSearch(window.location.search);
    return initial ? [{ key: initial, layer: allocateRecordLayer() }] : [];
  });
  const [statusChip, setStatusChip] = useState<PatientDirectoryChip>('all');
  const [sortBy, setSortBy] = useState<PatientSortKey>('name');
  const [sortDirection, setSortDirection] = useState<PatientSortDirection>(PATIENT_SORT_DEFAULT_DIRECTION.name);
  const changeSort = (key: PatientSortKey) => {
    setSortBy(key);
    setSortDirection(PATIENT_SORT_DEFAULT_DIRECTION[key]);
  };

  const patients = useMemo(() => {
    const map = new Map<string, UnifiedPatient>();
    for (const crm of state.crm.filter(patient => patient.organisationId === state.currentOrganisationId)) {
      map.set(crm.email.toLowerCase(), {
        id: crm.id,
        name: crm.name,
        email: crm.email,
        mobile: crm.mobile,
        dob: crm.dob ?? '',
        crmPatient: crm,
        submission: null,
        orders: state.orders.filter(o => o.patientId === crm.id),
      });
    }
    return Array.from(map.values());
  }, [state.crm, state.orders, state.currentOrganisationId]);

  const enquiries = useMemo(() => (
    state.enquiries.filter(enquiry => enquiry.organisationId === state.currentOrganisationId)
  ), [state.enquiries, state.currentOrganisationId]);

  const records = useMemo<CrmRecord[]>(() => {
    const patientEmails = new Set(patients.map(patient => patient.email.toLowerCase()));
    const patientRecords: CrmRecord[] = patients.map(patient => {
      const status = deriveStatus(patient);
      return {
        key: patientCrmRecordKey('patient', patient.id),
        kind: 'patient',
        id: patient.id,
        name: patient.name,
        email: patient.email,
        mobile: patient.mobile,
        dob: patient.dob,
        primaryCondition: patient.submission?.primaryCondition ?? patient.crmPatient?.primaryCondition ?? patient.submission?.conditions?.[0] ?? patient.crmPatient?.conditions?.[0] ?? '',
        sourceLabel: portalSourceLabel(patient.crmPatient?.referralSource ?? patient.submission?.source ?? null),
        address: patient.crmPatient?.address ?? '',
        postcode: patient.crmPatient?.postcode ?? '',
        caseReference: '',
        enquiry: null,
        patient,
        status,
        journey: deriveJourneyStage(patient),
        hasCrmRecord: Boolean(patient.crmPatient),
        hasOpenOrder: patientHasOpenOrder(patient),
        needsAction: patientNeedsAction(patient),
        readyForCollection: status.label === 'Ready for collection',
        overdueCollection: hasOverdueCollection(patient.orders),
      };
    });
    // An open enquiry always shows, even from someone already on file: it is a new
    // request HHH has not decided. A closed one gives way to the patient record.
    const enquiryRecords: CrmRecord[] = enquiries
      .filter(enquiry => !isClosedEnquiry(enquiry) || !patientEmails.has(enquiry.email.toLowerCase()))
      .map(enquiry => ({
        key: patientCrmRecordKey('enquiry', enquiry.id),
        kind: 'enquiry' as const,
        id: enquiry.id,
        name: enquiryDisplayName(enquiry),
        email: enquiry.email,
        mobile: enquiry.mobile,
        dob: enquiry.dob,
        primaryCondition: enquiry.primaryCondition ?? enquiry.conditions[0] ?? '',
        sourceLabel: portalSourceLabel(enquiry.sourceType),
        // The enquiry contract carries a postcode and no street address, so the list
        // shows exactly that rather than inventing a fuller address for a record the
        // pharmacy has not been given.
        address: '',
        postcode: enquiry.postcode ?? '',
        caseReference: enquiry.caseReference,
        enquiry,
        patient: null,
        status: enquiryStatus(enquiry),
        journey: isClosedEnquiry(enquiry) ? 'declined' as const : 'enquiry' as const,
        hasCrmRecord: false,
        hasOpenOrder: false,
        needsAction: false,
        readyForCollection: false,
        overdueCollection: false,
      }));
    const groupOrder = ['needs-action', 'enquiries', 'ready', 'on-order', 'care', 'declined'] as const;
    return [...patientRecords, ...enquiryRecords].sort((left, right) => {
      const groupDiff = groupOrder.indexOf(patientCrmGroup(left)) - groupOrder.indexOf(patientCrmGroup(right));
      return groupDiff || left.name.localeCompare(right.name, 'en', { sensitivity: 'base' });
    });
  }, [enquiries, patients]);

  const { rows: filtered, chipCounts } = useMemo(() => {
    const statusOf = (record: CrmRecord): PatientDirectoryStatus | null => {
      if (record.kind === 'enquiry') return record.enquiry ? enquiryDirectoryStatus(record.enquiry.displayStatus) : null;
      if (record.patient?.crmPatient?.commercialStatus) return record.patient.crmPatient.commercialStatus;
      if (record.journey === 'declined' || record.journey === 'suspended') return 'Declined';
      if (record.journey === 'referred') return 'Referred';
      if (record.journey === 'active') return 'Active';
      return null;
    };
    const searched = records
      .map(record => ({ record, status: statusOf(record) }))
      .filter(item => item.status && recordMatchesQuery(item.record, search));
    // Each tab's count honours the search.
    const counts = Object.fromEntries(PATIENT_DIRECTORY_CHIPS.map(chip => [chip, searched.filter(item =>
      directoryStatusMatchesChip(item.status!, chip)).length])) as Record<PatientDirectoryChip, number>;
    const rows = searched
      .filter(item => directoryStatusMatchesChip(item.status!, statusChip))
      .sort((left, right) => {
        const sortValue = (record: CrmRecord) => {
          if (sortBy === 'referral') return String(record.patient?.crmPatient?.referredAt || '');
          if (sortBy === 'payment') return latestPaidAt(record.patient?.orders ?? [])?.toISOString() ?? '';
          return record.name;
        };
        return comparePatientSortValues(sortValue(left.record), sortValue(right.record), sortDirection)
          || left.record.name.localeCompare(right.record.name, 'en', { sensitivity: 'base' });
      });
    return { rows, chipCounts: counts };
  }, [records, search, sortBy, sortDirection, statusChip]);
  const freshEnquiryCount = records.filter(record => record.enquiry?.opened === false && !record.enquiry.closedAt).length;
  const [hubFiltersOpen, setHubFiltersOpen] = useState(false);

  // Nothing is auto-selected any more: the list is the view, the dialog is opt-in.
  const topOpenPatient = openPatients.reduce<(typeof openPatients)[number] | null>((top, entry) => !top || entry.layer > top.layer ? entry : top, null);
  const selectedKey = topOpenPatient?.key ?? null;
  const selected = records.find(record => record.key === selectedKey) ?? null;

  // Opening a new enquiry clears its "new" dot for the whole pharmacy team.
  const markedOpenedRef = useRef(new Set<string>());
  useEffect(() => {
    for (const entry of openPatients) {
      const enquiry = records.find(record => record.key === entry.key)?.enquiry;
      if (!enquiry || enquiry.opened !== false || markedOpenedRef.current.has(enquiry.id)) continue;
      markedOpenedRef.current.add(enquiry.id);
      dispatch({ type: 'MARK_ENQUIRY_OPENED', enquiryId: enquiry.id });
      if (!sandboxPortal && !isTrainingSandboxEnquiryId(enquiry.id)) {
        // Best effort: if it fails, the dot comes back on the next refresh and the next open retries.
        void markEnquiryOpened(enquiry.id).catch(() => markedOpenedRef.current.delete(enquiry.id));
      }
    }
  }, [dispatch, openPatients, records, sandboxPortal]);

  const openPatientFromBoard = (key: string) => {
    setOpenPatients([{ key, layer: allocateRecordLayer() }]);
  };

  const closePatientRecord = (key: string) => {
    setOpenPatients(current => current.filter(entry => entry.key !== key));
  };

  useEffect(() => {
    if (!records.length) return;
    setOpenPatients(current => current.filter(entry => records.some(record => record.key === entry.key)));
  }, [records]);

  useEffect(() => {
    const selection = selected ? { kind: selected.kind, id: selected.id } : null;
    const next = patientCrmUrl(window.location.href, selection);
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (next !== current) window.history.replaceState(window.history.state, '', next);
  }, [selected]);

  useEffect(() => {
    const onPopState = (event: PopStateEvent) => {
      const context = directoryContextFromHistory(event.state);
      if (context) {
        setSearch(context.search);
        setActiveFilter(context.filter);
      }
      setOpenPatients(() => {
        const key = selectedCrmKeyFromSearch(window.location.search);
        return key ? [{ key, layer: allocateRecordLayer() }] : [];
      });
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const target = state.navigationTarget;
    if (target?.kind === 'patient-lane') {
      setStatusChip('Enquiries');
      setSearch('');
      setOpenPatients([]);
      dispatch({ type: 'CLEAR_NAVIGATION_TARGET' });
      return;
    }
    if (target?.kind === 'patient-list') {
      setStatusChip(target.status === 'referred' ? 'Referred' : target.status === 'active' ? 'Active' : target.status === 'inactive' ? 'Inactive' : 'Declined');
      setSearch('');
      dispatch({ type: 'CLEAR_NAVIGATION_TARGET' });
      return;
    }
    if (target?.kind !== 'patient') return;
    const record = records.find(item => item.kind === 'patient' && item.id === target.id);
    if (record) {
      setActiveFilter('all');
      setSearch('');
      setOpenPatients(current => {
        const layer = allocateRecordLayer();
        const existing = current.find(entry => entry.key === record.key);
        if (existing) return current.map(entry => entry.key === record.key ? { ...entry, layer } : entry);
        return [...current, { key: record.key, layer }];
      });
    }
    dispatch({ type: 'CLEAR_NAVIGATION_TARGET' });
  }, [dispatch, records, state.navigationTarget]);

  const closeRecord = (key?: string) => {
    if (key) {
      closePatientRecord(key);
      return;
    }
    setOpenPatients([]);
  };

  const handleCreateOrder = (patient: UnifiedPatient) => {
    const crmPatient = patient.crmPatient;
    const trainingDraft = Boolean(crmPatient && isTrainingSandboxPatient(crmPatient));
    if (!sandboxPortal && !isOpenPharmacyWorkspace(state.workspaceMode) && !trainingDraft) {
      dispatch({ type: 'ADD_TOAST', message: 'Orders unlock after HHH opens this pharmacy as Test or Live.', toastType: 'warning' });
      return;
    }
    if (!canCreateOrderForPatient(crmPatient)) {
      dispatch({ type: 'ADD_TOAST', message: 'Orders stay locked until HHH completes referral.', toastType: 'warning' });
      return;
    }
    dispatch({ type: 'NEW_ORDER', patientId: crmPatient.id });
    dispatch({ type: 'ADD_TOAST', message: 'Created a new order draft.', toastType: 'success' });
    dispatch({ type: 'SET_SCREEN', screen: 'create' });
  };

  const filtersSet = statusChip !== 'all' || search.trim() !== '';
  const clearFilters = () => {
    setStatusChip('all');
    setSearch('');
  };
  const refreshing = state.patientDirectoryRefreshing;
  const SortIcon = sortDirection === 'asc' ? ArrowUpNarrowWide : ArrowDownWideNarrow;
  const sortDirectionText = patientSortDirectionLabel(sortBy, sortDirection);
  // What sits behind "Sort & filter" and differs from the default: the count on its button.
  const hubFilterCount = sortBy !== 'name' || sortDirection !== 'asc' ? 1 : 0;

  return (
    <div className="page-body order-crm patient-crm pharmacy-patients">
      <section className="order-crm-controls admin-filter-bar patient-hub-bar">
        <div className="admin-filter-bar__top">
          <div className="order-crm-search">
            <Search size={15} />
            <input
              type="search"
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="Search name, condition, DOB, email, mobile or case reference"
              aria-label="Search patients"
            />
          </div>
          <button
            type="button"
            className={`btn btn-sm admin-filter-bar__filters${hubFilterCount ? ' is-on' : ''}`}
            aria-expanded={hubFiltersOpen}
            aria-controls="patient-hub-more-filters"
            onClick={() => setHubFiltersOpen(open => !open)}
          >
            <SlidersHorizontal size={14} aria-hidden="true" /> Sort & filter{hubFilterCount ? <b>{hubFilterCount}</b> : null}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => dispatch({ type: 'REQUEST_PATIENT_DIRECTORY_REFRESH' })}
            disabled={refreshing}
            aria-label="Refresh patient list"
          >
            <RefreshCw size={14} aria-hidden="true" className={refreshing ? 'is-spinning' : undefined} /> {refreshing ? 'Refreshing' : 'Refresh'}
          </button>
        </div>
        <div className="order-crm-filters" role="group" aria-label="Patient status">
          {PATIENT_DIRECTORY_CHIPS.map(chip => (
            <button
              key={chip}
              type="button"
              aria-pressed={statusChip === chip}
              className={statusChip === chip ? 'active' : ''}
              onClick={() => setStatusChip(chip)}
            >
              {chip === 'Enquiries' && freshEnquiryCount ? <i className="nav-fresh-dot" aria-hidden="true" /> : null}
              <span>{chip === 'all' ? 'All' : chip}{chip === 'Enquiries' && freshEnquiryCount ? <span className="sr-only">, {freshEnquiryCount} new</span> : null}</span><strong>{chipCounts[chip]}</strong>
            </button>
          ))}
        </div>
        {hubFiltersOpen ? (
          <div id="patient-hub-more-filters" className="admin-filter-bar__more patient-hub-bar__more" role="group" aria-label="Sort and filter">
            <div className="patient-hub-sort">
              <HubSelect
                label="Sort"
                value={sortBy}
                options={[
                  { value: 'name', label: 'Name' },
                  { value: 'referral', label: 'Referral date' },
                  { value: 'payment', label: 'Last payment date' },
                ]}
                onChange={changeSort}
              />
              <button
                type="button"
                className="patient-hub-sort__direction"
                onClick={() => setSortDirection(current => current === 'asc' ? 'desc' : 'asc')}
                aria-label={`Sort order: ${sortDirectionText}. Switch to ${patientSortDirectionLabel(sortBy, sortDirection === 'asc' ? 'desc' : 'asc')}`}
                title={sortDirectionText}
              >
                <SortIcon size={15} aria-hidden="true" />
                <span>{sortDirectionText}</span>
              </button>
            </div>
            {filtersSet ? (
              <button type="button" className="btn btn-sm admin-filter-bar__clear" onClick={clearFilters}>
                <X size={14} aria-hidden="true" /> Clear all
              </button>
            ) : null}
          </div>
        ) : null}
      </section>

      {filtered.length ? (
        <div className="patient-hub-rows">
          {filtered.map(({ record, status }) => status ? (
            <PatientDirectoryCard key={record.key} record={record} status={status} onSelect={() => openPatientFromBoard(record.key)} />
          ) : null)}
        </div>
      ) : (
        <div className="order-crm-empty">
          <Users size={26} />
          <strong>No patients match these filters.</strong>
          <button type="button" onClick={clearFilters}>Clear filters</button>
        </div>
      )}

      {openPatients.map(entry => {
        const record = records.find(item => item.key === entry.key);
        if (!record) return null;
        return (
          <RecordDialog key={entry.key} label={`${record.name} record`} layer={entry.layer} onClose={() => closePatientRecord(entry.key)}>
            {record.patient ? (
              <PatientCrmDetail
                record={record}
                workspaceLive={sandboxPortal || isOpenPharmacyWorkspace(state.workspaceMode)}
                trainingDraft={Boolean(record.patient.crmPatient && isTrainingSandboxPatient(record.patient.crmPatient))}
                onCreateOrder={() => handleCreateOrder(record.patient!)}
                onConditionsSaved={(patientId, conditions, primaryCondition) => {
                  dispatch({ type: 'SET_PATIENT_CONDITIONS', patientId, conditions, primaryCondition });
                  dispatch({ type: 'ADD_TOAST', message: 'Patient conditions updated.', toastType: 'success', dedupeKey: 'patient-conditions' });
                }}
                onOpenOrder={order => {
                  if (order.payment.status === 'none') {
                    closeRecord(entry.key);
                    dispatch({ type: 'SET_ACTIVE_ORDER', orderId: order.id });
                    dispatch({ type: 'SET_SCREEN', screen: 'create' });
                    return;
                  }
                  // Stay on Patients: Orders is keep-alive mounted and opens a portaled dialog.
                  dispatch({
                    type: 'SET_NAVIGATION_TARGET',
                    target: { kind: 'order', key: String(order.id) },
                  });
                }}
              />
            ) : (
              <EnquiryCrmDetail record={record} />
            )}
          </RecordDialog>
        );
      })}
    </div>
  );
}


const DIRECTORY_STATUS_CLASS: Record<PatientDirectoryStatus, string> = {
  Referred: ' is-referred',
  Active: ' is-active',
  Inactive: ' is-inactive',
  Declined: ' is-declined',
  Withdrawn: ' is-withdrawn',
  'New enquiry': ' is-new',
  'In progress': ' is-progress',
};

function HubSelect<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: Array<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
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
  const current = options.find(option => option.value === value)?.label ?? value;
  return (
    <div className={`order-filter-menu patient-hub-select${open ? ' is-open' : ''}`} ref={rootRef}>
      <button type="button" className="order-filter-trigger" aria-haspopup="listbox" aria-expanded={open} aria-label={label} onClick={() => setOpen(next => !next)}>
        <span>{label}</span>
        <strong>{current}</strong>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open ? (
        <div className="patient-hub-select__menu" role="listbox" aria-label={label}>
          {options.map(option => (
            <button type="button" role="option" key={option.value} aria-selected={option.value === value} className={option.value === value ? 'active' : ''} onClick={() => { onChange(option.value); setOpen(false); }}>
              {option.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Demo enquiries in the training workspace live only in the browser; there is nothing to tell the server. */
function isTrainingSandboxEnquiryId(id: string) {
  return id.startsWith('training-');
}

function PatientDirectoryCard({ record, status, onSelect }: {
  record: CrmRecord;
  status: PatientDirectoryStatus;
  onSelect: () => void;
}) {
  const orders = record.patient?.orders ?? [];
  const lastOrder = latestOrder(orders);
  const lastPayment = latestPaidAt(orders);
  const referredAt = record.patient?.crmPatient?.referredAt;
  const collectionOverdue = record.overdueCollection;
  const reorderOverdue = status === 'Inactive';
  const unseen = Boolean(record.enquiry && record.enquiry.opened === false && !record.enquiry.closedAt);

  return (
    <button type="button" className={`patient-hub-row${unseen ? ' is-new' : ''}`} onClick={onSelect} aria-label={unseen ? `${record.name}, new enquiry, not yet opened` : undefined}>
      <strong className={unseen ? 'has-fresh-dot' : undefined}>{unseen ? <><i className="nav-fresh-dot row-fresh-dot" aria-hidden="true" /><span>{record.name}</span></> : record.name}</strong>
      <span><em>Date of birth</em>{formatPatientDob(record.dob)}</span>
      {record.enquiry?.closedAt ? (
        <span><em>{status}</em>{formatUkDate(record.enquiry.closedAt, 'Not recorded')}</span>
      ) : record.enquiry ? (
        <span><em>Received</em>{formatUkDate(record.enquiry.submittedAt, 'Not recorded')}</span>
      ) : (
        <span><em>Referred</em>{referredAt ? formatUkDate(referredAt, 'Not recorded') : 'Not recorded'}</span>
      )}
      <span><em>Last order</em>{lastOrder ? formatUkDate(lastOrder.date) : 'No orders yet'}</span>
      <span className={`order-stage-pill${DIRECTORY_STATUS_CLASS[status]}`}>{status}</span>
      {collectionOverdue || reorderOverdue ? (
        <span className="patient-hub-row__alerts">
          {collectionOverdue ? (
            <span className="patient-directory-card__alert">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>
                <strong>Collection follow-up overdue</strong>
                <small>A prescription has remained uncollected for at least 10 days.</small>
              </span>
            </span>
          ) : null}
          {reorderOverdue ? (
            <span className="patient-directory-card__alert">
              <AlertTriangle size={14} aria-hidden="true" />
              <span>
                <strong>Reorder overdue</strong>
                <small>{lastPayment ? `Last payment ${formatUkDate(lastPayment)}` : 'Last payment not recorded'}</small>
              </span>
            </span>
          ) : null}
        </span>
      ) : null}
    </button>
  );
}

function crmMeta(record: CrmRecord) {
  return patientCrmStatusMeta({
    kind: record.kind,
    journey: record.journey,
    hasCrmRecord: record.hasCrmRecord,
    hasOpenOrder: record.hasOpenOrder,
    needsAction: record.needsAction,
    readyForCollection: record.readyForCollection,
    statusLabel: record.status.label,
  });
}

function crmTourTarget(record: { kind: string; id: string }): string | undefined {
  if (record.kind === 'enquiry') return 'patients-enquiry-record';
  if (record.id.endsWith('-casey')) return 'patients-referred-record';
  if (record.id.endsWith('-morgan')) return 'patients-active-record';
  return undefined;
}

export function CrmListRow({ record, selected, onSelect }: { record: CrmRecord; selected: boolean; onSelect: () => void }) {
  const meta = crmMeta(record);
  const Icon = CRM_ICONS[meta.icon];
  const stamp = record.kind === 'enquiry' && record.enquiry ? fmtDate(record.enquiry.submittedAt) : formatPatientDob(record.dob);
  const tourTarget = crmTourTarget(record);
  return (
    <button
      type="button"
      className={`order-crm-row order-crm-row--${meta.tone}${selected ? ' selected' : ''}`}
      aria-pressed={selected}
      aria-label={`${compactPatientName(record.name)}, ${meta.label}`}
      title={meta.description}
      data-tour={tourTarget}
      onClick={onSelect}
    >
      <span className={`order-crm-row__stage order-tone--${meta.tone}`}><Icon size={15} aria-hidden="true" /></span>
      <span className="order-crm-row__identity">
        <strong title={record.name}>{compactPatientName(record.name)}</strong>
        <span className={`order-stage-pill order-tone--${meta.tone}`}>{meta.label}</span>
      </span>
      <span className="order-crm-row__position"><strong>{stamp}</strong><small>{record.kind === 'enquiry' ? 'Received' : 'Date of birth'}</small></span>
    </button>
  );
}

/**
 * List-view row. Same record, same click target and same dialog as the board card —
 * the difference is that the full width has room for the contact fields the operator
 * would otherwise have to open the record to read.
 */
export function PatientDirectoryRow({ record, onSelect }: { record: CrmRecord; onSelect: () => void }) {
  const meta = crmMeta(record);
  const Icon = CRM_ICONS[meta.icon];
  const address = patientAddressLines(record.address, record.postcode);
  // Enquiries only ever carry a postcode, so that is all the row claims to know.
  const addressText = record.kind === 'enquiry'
    ? (record.postcode || EMPTY_FIELD)
    : [address.line, address.postcodeIsSeparate ? address.postcode : ''].filter(Boolean).join(', ') || EMPTY_FIELD;
  const addressLabel = record.kind === 'enquiry' ? 'Postcode' : 'Address';
  const reference = record.kind === 'enquiry' && record.enquiry
    ? `Case ${record.caseReference} · received ${fmtDate(record.enquiry.submittedAt)}`
    : `DOB ${formatPatientDob(record.dob)}`;

  return (
    <button
      type="button"
      className={`patient-directory-row patient-directory-row--${meta.tone}`}
      aria-label={`${record.name}, ${meta.label}`}
      title={meta.description}
      onClick={onSelect}
    >
      <span className={`patient-directory-row__stage order-tone--${meta.tone}`}><Icon size={16} aria-hidden="true" /></span>
      <span className="patient-directory-row__identity">
        <strong title={record.name}>{record.name}</strong>
        <small>{reference}</small>
      </span>
      <span className="patient-directory-row__contact">
        <span title={`${addressLabel}: ${addressText}`}>
          <MapPin size={12} aria-hidden="true" />
          <em>{addressLabel}</em>
          {addressText}
        </span>
      </span>
      <span className="patient-directory-row__contact">
        <span title={record.mobile || NOT_RECORDED}>
          <Phone size={12} aria-hidden="true" />
          <em>Phone</em>
          {record.mobile || EMPTY_FIELD}
        </span>
        <span title={record.email || NOT_RECORDED}>
          <Mail size={12} aria-hidden="true" />
          <em>Email</em>
          {record.email || EMPTY_FIELD}
        </span>
      </span>
      <span className={`order-stage-pill order-tone--${meta.tone}`}>{meta.label}</span>
    </button>
  );
}

/**
 * The intake rail, shown only while intake is still in progress.
 *
 * Once a patient is in active care the rail is three ticks that never change
 * again — it takes the top of the record to restate history that the status pill
 * already gives in one word, and pushes the orders and clinical detail staff
 * actually opened the record for below the fold. Declined and suspended
 * patients are off the journey entirely, so they never showed it either.
 */
function PatientJourneyRail({ stage }: { stage: PatientJourneyStage }) {
  if (stage === 'active' || stage === 'declined' || stage === 'suspended') return null;
  const current = patientJourneyStepIndex(stage);
  return (
    <ol className="order-journey-rail order-journey-rail--premium" aria-label="Patient journey">
      {PATIENT_JOURNEY_STEPS.map((step, index) => {
        const stateClass = index < current ? 'is-complete' : index === current ? 'is-active' : 'is-upcoming';
        return (
          <li key={step.key} className={stateClass}>
            <span className="order-journey-rail__marker">{index < current ? <CheckCircle size={14} aria-hidden="true" /> : index + 1}</span>
            <span className="order-journey-rail__copy"><strong>{step.label}</strong><small>{index < current ? 'Complete' : index === current ? 'Current' : 'Next'}</small></span>
          </li>
        );
      })}
    </ol>
  );
}

function PatientCrmDetail({ record, workspaceLive, trainingDraft = false, onCreateOrder, onOpenOrder, onConditionsSaved }: {
  record: CrmRecord;
  workspaceLive: boolean;
  trainingDraft?: boolean;
  onCreateOrder: () => void;
  onOpenOrder: (order: PatientOrder) => void;
  onConditionsSaved: (patientId: string, conditions: string[], primaryCondition: string) => void;
}) {
  const patient = record.patient!;
  const meta = crmMeta(record);
  const Icon = CRM_ICONS[meta.icon];
  const clinical = patientClinicalProfile({ crmPatient: patient.crmPatient, submission: patient.submission });
  const conditions = clinical.conditions;
  const primaryCondition = clinical.primaryCondition;
  const referredOnly = patient.crmPatient?.commercialStatus === 'Referred' || record.journey === 'referred';
  const canOrder = !referredOnly && (workspaceLive || trainingDraft) && canCreateOrderForPatient(patient.crmPatient);
  const orderGate = newOrderGateMessage(workspaceLive, patient, trainingDraft);
  const foundService = clinical.heardAbout || portalSourceLabel(clinical.referralSource) || null;
  const treatmentCheck = clinical.triedTwoTreatments === true ? 'Yes' : clinical.triedTwoTreatments === false ? 'No' : null;
  const psychosisCheck = clinical.psychiatricExclusion === true ? 'Excluded' : clinical.psychiatricExclusion === false ? 'Passed' : null;
  const marketing = clinical.marketingConsent === null ? null : clinical.marketingConsent ? 'Consent given' : 'No consent';
  const eligibilityLabel = patient.submission ? onboardingStatusLabel(patient.submission.status) : null;
  const address = patientAddressLines(patient.crmPatient?.address, patient.crmPatient?.postcode);
  const orderDates = patient.orders.map(order => new Date(order.date).getTime()).filter(Number.isFinite);
  const lastOrderAt = orderDates.length ? new Date(Math.max(...orderDates)) : null;
  const paidOrders = patient.orders.filter(order => order.payment.status === 'paid' && order.refund?.status !== 'completed');
  const paidCount = paidOrders.length;
  const paidTotal = paidOrders.reduce((sum, order) => sum + (order.payment.amount || orderRevenue(order)), 0);
  // In progress means still to finish: a collected order is done.
  const openOrders = patient.orders.filter(order => operationalOrder(order)
    && !(order.prescriptions.length > 0 && order.prescriptions.every(prescription => prescription.status === 'collected'))).length;
  const referredAt = patient.crmPatient?.referredAt ?? patient.submission?.reviewedAt ?? null;
  const [expandedOrderId, setExpandedOrderId] = useState<number | null>(null);
  const [editingConditions, setEditingConditions] = useState(false);
  const [savingConditions, setSavingConditions] = useState(false);
  const [conditionError, setConditionError] = useState<string | null>(null);
  // Only a patient with a server record can have their conditions rewritten;
  // a training-sandbox row has no submission to rewrite.
  const canEditConditions = !referredOnly && Boolean(patient.crmPatient?.id) && workspaceLive;

  const saveConditions = async (conditionCodes: string[], primaryConditionCode: string) => {
    const patientId = patient.crmPatient?.id;
    if (!patientId) return;
    if (trainingDraft) {
      // A demo patient: the change stays in the demo data and is never sent.
      onConditionsSaved(patientId, conditionCodes, primaryConditionCode);
      setEditingConditions(false);
      return;
    }
    setSavingConditions(true);
    setConditionError(null);
    try {
      const result = await updatePatientConditions(patientId, { conditionCodes, primaryConditionCode });
      onConditionsSaved(patientId, result.conditions.map(item => item.conditionCode), result.primaryConditionCode);
      setEditingConditions(false);
    } catch (error) {
      setConditionError(error instanceof Error ? error.message : 'The conditions could not be saved.');
    } finally {
      setSavingConditions(false);
    }
  };

  return (
    <article className="order-crm-record">
      <div className="order-crm-record__hero">
        <div className="order-crm-record__identity">
          <span className={`order-crm-record__stage order-tone--${meta.tone}`} aria-hidden="true"><Icon size={20} /></span>
          <div className="order-crm-record__titles">
            <strong>{patient.name}</strong>
            <span className="order-crm-record__ref">DOB {formatPatientDob(patient.dob)}</span>
          </div>
        </div>
        <div className="order-crm-record__hero-end">
          <span className={`order-stage-pill order-tone--${meta.tone}`}>{meta.label}</span>
          <RecordDialogClose />
        </div>
      </div>
      {/* The figures strip below carries the order count, so the header keeps only the
          action. A referred-only patient has no action, so no header under the title bar. */}
      {referredOnly ? null : (
        <header className="order-crm-record__header">
          <div className="order-crm-record__toolbar patient-record__toolbar">
            <div className="order-crm-record__actions" role="group" aria-label="Patient actions">
              <button
                className="btn btn-primary btn-sm"
                type="button"
                disabled={!canOrder}
                aria-describedby={!canOrder ? 'patient-order-gate-tip' : undefined}
                onClick={onCreateOrder}
              >
                {!canOrder ? <Lock size={14} aria-hidden="true" /> : <Plus size={14} aria-hidden="true" />}
                New order
              </button>
            </div>
          </div>
          {!canOrder && orderGate ? <span id="patient-order-gate-tip" className="patient-crm-gate">{orderGate}</span> : null}
        </header>
      )}

      <PatientJourneyRail stage={record.journey} />

      <div className="patient-crm-detail__body pharmacy-dashboard patient-record">
        <div className="pharmacy-summary__metrics patient-record__glance">
          <div className="pharmacy-summary__metric">
            <small>Orders</small>
            <strong>{patient.orders.length}</strong>
            <span>{openOrders ? `${openOrders} in progress` : patient.orders.length ? 'None in progress' : 'None yet'}</span>
          </div>
          <div className="pharmacy-summary__metric">
            <small>Last order</small>
            <strong>{lastOrderAt ? fmtDate(lastOrderAt) : 'None'}</strong>
            <span>{lastOrderAt ? 'Most recent order' : 'No orders placed'}</span>
          </div>
          <div className="pharmacy-summary__metric">
            <small>Paid</small>
            <strong>{money(paidTotal)}</strong>
            <span>{paidCount} paid order{paidCount === 1 ? '' : 's'}</span>
          </div>
          <div className="pharmacy-summary__metric">
            <small>Referred</small>
            <strong>{referredAt ? fmtDate(referredAt) : 'Not yet'}</strong>
            <span>{journeyLabel(record.journey)}</span>
          </div>
        </div>

        {record.overdueCollection ? (
          <div className="patient-record-alert" role="alert">
            <AlertTriangle size={18} aria-hidden="true" />
            <span><strong>Collection follow-up overdue</strong><small>A prescription has remained uncollected for at least 10 days. Contact the patient.</small></span>
          </div>
        ) : null}

        {eligibilityLabel && eligibilityLabel !== record.status.label ? (
          <p className="patient-crm-eligibility"><span className={`pill ${onboardingStatusPillClass(patient.submission?.status ?? '')}`}>{eligibilityLabel}</span></p>
        ) : null}

        <div className="pharmacy-details">
          <RecordCard icon={UserRound} title="Contact">
            {/* Everything in one card, so staff can copy a patient's details from one place. */}
            <dl className="pharmacy-details__list">
              <CopyFact label="Name" value={patient.name} />
              <CopyFact label="Date of birth" value={patient.dob ? formatPatientDob(patient.dob) : null} />
              <CopyFact label="Email" value={patient.email} />
              <CopyFact label="Phone" value={patient.mobile} />
              <CopyFact label="Address" value={address.line} />
              {address.postcodeIsSeparate ? <CopyFact label="Postcode" value={address.postcode} /> : null}
            </dl>
          </RecordCard>

          {/* Every answer renders even when blank: a missing detail is itself information. */}
          <RecordCard
            icon={Stethoscope}
            title="Eligibility answers"
            subtitle={eligibilityLabel ? `Form ${eligibilityLabel.toLowerCase()}` : 'From the patient’s form'}
            tag={canEditConditions && !editingConditions ? (
              // The intake form is a snapshot of what the patient could answer on
              // their own. Staff hold the clinic letter, so they can correct it.
              <button type="button" className="btn btn-sm" onClick={() => { setConditionError(null); setEditingConditions(true); }}>
                <Pencil size={13} aria-hidden="true" /> Edit
              </button>
            ) : undefined}
          >
            {patient.submission && isNegativeEligibilityStatus(patient.submission.status) ? (
              <div className="patient-eligibility-reason"><span>Reason</span><strong>{pharmacyDecisionReason(patient.submission)}</strong></div>
            ) : null}
            {editingConditions ? (
              <ConditionEditor
                conditions={conditions}
                primaryCondition={primaryCondition || conditions[0] || ''}
                saving={savingConditions}
                error={conditionError}
                onCancel={() => { setEditingConditions(false); setConditionError(null); }}
                onSave={(conditionCodes, primaryConditionCode) => void saveConditions(conditionCodes, primaryConditionCode)}
              />
            ) : conditions.length > 0 ? (
              <ConditionList conditions={conditions} primaryCondition={primaryCondition || conditions[0]} />
            ) : null}
            <dl className="pharmacy-details__list">
              {conditions.length === 0 && !editingConditions ? <Fact label="Conditions">{notAnswered}</Fact> : null}
              <Fact label="Tried two or more treatments">{treatmentCheck ?? notAnswered}</Fact>
              <Fact label="Psychosis check">{psychosisCheck ?? notAnswered}</Fact>
              <Fact label="How they found the service">{foundService ?? notAnswered}</Fact>
              <Fact label="Marketing contact">{marketing ?? notAnswered}</Fact>
              <Fact label="Reviewed by">{patient.submission?.reviewerDisplay ?? notRecorded}</Fact>
              <Fact label="Decision recorded">{patient.submission?.reviewedAt ? fmtDate(patient.submission.reviewedAt) : notRecorded}</Fact>
            </dl>
            {patient.submission && patient.submission.calls.length > 0 ? (
              <p className="admin-intake-note">{patient.submission.calls.length} patient call{patient.submission.calls.length === 1 ? '' : 's'} logged</p>
            ) : null}
          </RecordCard>
        </div>

        {patient.crmPatient?.interactions && patient.crmPatient.interactions.length > 0 ? (
          <RecordCard icon={History} title="Activity" tag={<span className="order-stage-pill order-tone--neutral">{patient.crmPatient.interactions.length}</span>}>
            <div className="patient-audit-list">
              {patient.crmPatient.interactions.map((log, idx) => (
                <div className="patient-audit-item" key={idx}>
                  <i aria-hidden="true" />
                  <div>
                    <strong>{log.type}</strong>
                    <time dateTime={new Date(log.ts).toISOString()}>
                      {formatUkDateTime(log.ts).replace(', ', ' · ')}
                    </time>
                    <p>{log.detail}</p>
                  </div>
                </div>
              ))}
            </div>
          </RecordCard>
        ) : null}

        <section className="patient-chart-orders" aria-labelledby="patient-orders-title">
          <header className="patient-chart-orders__header">
            <h3 id="patient-orders-title" className="pharmacy-dashboard__heading">Orders</h3>
            <span className="order-stage-pill order-tone--neutral">{patient.orders.length}</span>
          </header>
          {patient.orders.length === 0 ? (
            <div className="patient-record-empty patient-order-empty">
              <Package size={22} aria-hidden="true" />
              <strong>No orders yet</strong>
              <span>{canCreateOrderForPatient(patient.crmPatient) ? 'Create the first prescription order when the patient is ready.' : 'Orders unlock after HHH marks the patient Referred or Active.'}</span>
            </div>
          ) : (
            [...patient.orders]
              .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
              .map(order => {
                const exceptionReason = orderExceptionReason(order);
                const curaleafLock = orderAwaitingCuraleafCancel(order);
                const refunded = !curaleafLock && order.refund?.status === 'completed';
                const refundPending = !curaleafLock && order.refund?.status === 'pending_confirmation';
                const paymentLabel = curaleafLock
                  ? 'Cancellation pending'
                  : refunded
                  ? 'Refunded'
                  : refundPending
                    ? 'Refund pending'
                    : exceptionReason === 'cancelled' && order.payment.status === 'paid' && !order.redoneByOrderId
                      ? 'Needs refund'
                      : exceptionReason === 'cancelled'
                        ? 'Cancelled'
                        : exceptionReason && order.payment.status === 'paid'
                          ? 'Needs action'
                          : order.payment.status === 'paid'
                            ? 'Paid'
                            : order.payment.status === 'sent'
                              ? 'Awaiting payment'
                              : 'Draft';
                const cardTone = curaleafLock
                  ? 'cancelled'
                  : refunded
                  ? 'resolved'
                  : exceptionReason === 'cancelled'
                    ? 'cancelled'
                    : exceptionReason === 'rejected'
                      ? 'rejected'
                      : exceptionReason === 'expired'
                        ? 'expired'
                        : order.payment.status === 'paid'
                          ? 'paid'
                          : order.payment.status === 'sent'
                            ? 'awaiting'
                            : 'draft';
                const paymentPill = curaleafLock
                  ? 'order-tone--danger'
                  : refunded
                  ? 'order-tone--resolved'
                  : refundPending || order.payment.status === 'sent'
                    ? 'order-tone--warning'
                    : exceptionReason === 'cancelled' || exceptionReason === 'rejected'
                      ? 'order-tone--danger'
                      : exceptionReason === 'expired'
                        ? 'order-tone--warning'
                        : order.payment.status === 'paid'
                          ? 'order-tone--paid'
                          : 'order-tone--neutral';
                const productNames = order.prescriptions.flatMap(rx => rx.items.map(item => item.name)).filter(Boolean);
                const fulfilmentLabel = curaleafLock
                  ? 'Purchase order still live'
                  : exceptionReason === 'cancelled'
                  ? (order.prescriptions.some(rx => rx.purchaseOrderState === 'CANCELLED')
                    ? 'Purchase order cancelled'
                    : order.prescriptions.some(rx => rx.status === 'cancelled')
                      ? 'Prescription cancelled'
                      : 'Cancelled by Curaleaf')
                  : exceptionReason === 'rejected'
                    ? 'Curaleaf rejected'
                    : exceptionReason === 'expired'
                      ? 'Prescription expired'
                      : order.prescriptions.some(rx => rx.placed)
                        ? (RX_STATUS_LABELS[order.prescriptions[0].status as keyof typeof RX_STATUS_LABELS] ?? order.prescriptions[0].status)
                        : 'Not submitted';
                const alertTitle = curaleafLock
                  ? 'Waiting for Curaleaf cancellation'
                  : refunded
                  ? 'Patient refund recorded'
                  : order.redoneByOrderId
                    ? 'Replacement order created'
                    : exceptionReason === 'cancelled'
                      ? (order.prescriptions.some(rx => rx.purchaseOrderState === 'CANCELLED')
                        ? 'Curaleaf cancelled this purchase order'
                        : order.prescriptions.some(rx => rx.status === 'cancelled')
                          ? 'Curaleaf cancelled this prescription'
                          : 'Curaleaf cancelled this order')
                      : exceptionReason === 'rejected'
                        ? 'Paid Curaleaf rejection'
                        : 'Paid prescription expired';
                const alertDetail = curaleafLock
                  ? 'Refund and replacement stay locked until the platform observes Curaleaf’s cancelled prescription or purchase order.'
                  : order.refund
                  ? `${order.refund.method === 'worldpay_portal' ? 'Worldpay' : 'Pharmacy'} · ${money(order.refund.amountPence / 100)}`
                  : order.redoneByOrderId
                    ? `Continued as replacement order ${order.redoneByOrderId}.`
                    : exceptionReason === 'cancelled'
                      ? 'Payment stays paid until you refund or replace this order.'
                      : 'Choose replacement or refund in Orders.';
                const AlertIcon = curaleafLock || exceptionReason === 'cancelled' ? XCircle : refunded ? CheckCircle : AlertTriangle;
                const orderTitle = `${order.redoContext ? 'Replacement' : 'Order'} ${orderReference(order)}`;
                const lines = order.prescriptions.flatMap(prescription => prescription.items);
                const expanded = expandedOrderId === order.id;
                const panelId = `patient-order-lines-${order.id}`;
                return (
                  <div className={`patient-chart-order patient-chart-order--${cardTone}`} key={order.id}>
                    {/* Collapsed the row is a glance: reference, money, state, date. The
                        line items and their margins live behind the disclosure so the
                        list stays scannable when a patient has a dozen orders. */}
                    <button
                      type="button"
                      className="patient-chart-order__summary"
                      aria-expanded={expanded}
                      aria-controls={panelId}
                      onClick={() => setExpandedOrderId(expanded ? null : order.id)}
                    >
                      <span className="patient-chart-order__head">
                        <strong>{orderTitle}</strong>
                        <span className="patient-chart-order__amount">{money(order.payment.amount || orderRevenue(order))}</span>
                        <span className={`order-stage-pill ${paymentPill}`}>{paymentLabel}</span>
                        <ChevronDown className={`patient-chart-order__chevron${expanded ? ' is-open' : ''}`} size={15} aria-hidden="true" />
                      </span>
                      <span className="patient-chart-order__meta">
                        {fmtDate(order.date)} · {fulfilmentLabel}
                        {productNames.length ? ` · ${productNames.length} item${productNames.length === 1 ? '' : 's'}` : ''}
                      </span>
                    </button>

                    {exceptionReason || curaleafLock ? (
                      <span className={`patient-order-resolution${refunded ? ' is-complete' : exceptionReason === 'cancelled' ? ' is-cancelled' : ''}`}>
                        <AlertIcon size={16} aria-hidden="true" />
                        <span><strong>{alertTitle}</strong><small>{alertDetail}</small></span>
                      </span>
                    ) : null}

                    <div className="patient-chart-order__panel" id={panelId} hidden={!expanded}>
                      {lines.length ? (
                        <table className="patient-order-lines">
                          <thead>
                            <tr>
                              <th scope="col">Item</th>
                              <th scope="col">Qty</th>
                              <th scope="col">{PATIENT_PRICE_LABEL}</th>
                              <th scope="col">{WHOLESALE_LABEL}</th>
                              <th scope="col">Margin</th>
                            </tr>
                          </thead>
                          <tbody>
                            {lines.map((item, index) => {
                              const quantity = item.qty || 1;
                              const patientTotal = item.retail * quantity;
                              // Wholesale is quote-derived; when it is missing the margin is
                              // unknown, and an unknown margin is shown as unknown.
                              const costKnown = typeof item.cost === 'number' && item.cost > 0;
                              return (
                                <tr key={`${item.productId}-${index}`}>
                                  <th scope="row"><MedicineLabel name={item.name} static /></th>
                                  <td>{quantity}</td>
                                  <td>{money(patientTotal)}</td>
                                  <td>{costKnown ? money(item.cost! * quantity) : EMPTY_FIELD}</td>
                                  <td className={`patient-order-lines__margin ${costKnown ? marginToneClass(marginPercent(patientTotal - item.cost! * quantity, patientTotal)) : ''}`.trimEnd()}>
                                    {costKnown
                                      ? formatMargin(patientTotal - item.cost! * quantity, patientTotal)
                                      : <span className="patient-order-lines__unknown">Awaiting quote</span>}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      ) : (
                        <p className="patient-chart-order__no-lines">No prescription items recorded on this order.</p>
                      )}
                      <div className="patient-chart-order__panel-actions">
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => onOpenOrder(order)}>
                          {order.payment.status === 'none' ? 'Open Draft' : 'Open order'} <ChevronRight size={14} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
          )}
        </section>
      </div>
    </article>
  );
}

function EnquiryCrmDetail({ record }: { record: CrmRecord }) {
  const enquiry = record.enquiry!;
  const meta = crmMeta(record);
  const Icon = CRM_ICONS[meta.icon];
  const conditions = enquiry.conditions;
  const primaryCondition = enquiry.primaryCondition ?? conditions[0] ?? '';
  const treatmentCheck = enquiry.triedTwoTreatments === true ? 'Yes' : enquiry.triedTwoTreatments === false ? 'No' : null;
  const psychosisCheck = enquiry.psychiatricExclusion === true ? 'Excluded' : enquiry.psychiatricExclusion === false ? 'Passed' : null;
  const heardAbout = enquiry.heardAbout?.trim() || null;
  const closed = isClosedEnquiry(enquiry);
  return (
    <article className="order-crm-record">
      <div className="order-crm-record__hero">
        <div className="order-crm-record__identity">
          <span className={`order-crm-record__stage order-tone--${meta.tone}`} aria-hidden="true"><Icon size={20} /></span>
          <div className="order-crm-record__titles">
            <strong>{record.name}</strong>
            <span className="order-crm-record__ref">DOB {formatPatientDob(enquiry.dob)} · {enquiry.caseReference}{record.sourceLabel ? ` · ${record.sourceLabel}` : ''}</span>
          </div>
        </div>
        <div className="order-crm-record__hero-end">
          <span className={`order-stage-pill order-tone--${meta.tone}`}>{meta.label}</span>
          <RecordDialogClose />
        </div>
      </div>
      <header className="order-crm-record__header">
        <div className="order-crm-record__toolbar">
          <div className="order-crm-record__value">
            <small>{closed ? meta.label : 'Received'}</small>
            <strong>{fmtDate(closed && enquiry.closedAt ? enquiry.closedAt : enquiry.submittedAt)}</strong>
          </div>
          <div className="order-crm-record__actions" role="group" aria-label="Enquiry actions">
            <button className="btn btn-primary btn-sm" type="button" disabled>
              <Lock size={14} aria-hidden="true" /> Orders locked
            </button>
          </div>
        </div>
        <span className="patient-crm-gate">
          {closed
            ? `${meta.description} Received ${fmtDate(enquiry.submittedAt)}.`
            : 'HHH may still move this enquiry. Referral marks them referred; orders stay locked until the workspace is live.'}
        </span>
      </header>
      {closed ? null : <PatientJourneyRail stage="enquiry" />}
      <div className="patient-crm-detail__body pharmacy-dashboard patient-record">
        <div className="pharmacy-details">
          <RecordCard icon={UserRound} title="Contact">
            {/* Everything in one card, so staff can copy a patient's details from one place. */}
            <dl className="pharmacy-details__list">
              <CopyFact label="Name" value={record.name} />
              <CopyFact label="Date of birth" value={enquiry.dob ? formatPatientDob(enquiry.dob) : null} />
              <CopyFact label="Email" value={enquiry.email} />
              <CopyFact label="Phone" value={enquiry.mobile} />
              <CopyFact label="Postcode" value={enquiry.postcode} />
              <CopyFact label="Case reference" value={enquiry.caseReference} />
            </dl>
          </RecordCard>
          {closed ? null : (
            <RecordCard icon={Stethoscope} title="Eligibility answers" subtitle="From the patient’s form">
              {conditions.length > 0 ? <ConditionList conditions={conditions} primaryCondition={primaryCondition || conditions[0]} /> : null}
              <dl className="pharmacy-details__list">
                {conditions.length === 0 ? <Fact label="Conditions">{notAnswered}</Fact> : null}
                <Fact label="Tried two treatments">{treatmentCheck ?? notAnswered}</Fact>
                <Fact label="Psychosis exclusion">{psychosisCheck ?? notAnswered}</Fact>
                <Fact label="Heard about">{heardAbout ?? notAnswered}</Fact>
                <Fact label="Referral source">{record.sourceLabel ?? notAnswered}</Fact>
              </dl>
            </RecordCard>
          )}
        </div>
      </div>
    </article>
  );
}
