import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, ShieldAlert, Building2, Pencil, CheckCircle2, ClipboardList, Copy, Globe, Inbox, LoaderCircle, QrCode, RefreshCw, Search, Send, Stethoscope, User, UserX, type LucideIcon } from 'lucide-react';
import { DECLINE_REASONS, decideV2ProgrammeOnboarding, getAdminGeneralIntake, markAdminIntakeOpened, updateAdminIntakeConditions, updateAdminIntakeDetails, getAdminIntakeDetail, getAdminPharmacyReferralIntake, getAssignmentCandidates, reassignIntake, updateIntakeFollowUp, withdrawV2Intake, type DeclineReason, type PatientAgreementChannel } from '../shared/api';
import { HOLISTIC_HEALTH_HUB_ALLOCATION_LABEL, workspaceClassificationLabel, type DuplicateRecordMatch, type ScreeningRule, type V2EligibilityQueueItem } from '../shared/contracts';
import { isLocalPortalPreview } from '../dev/localPortalPreview';
import { useApp } from '../context/AppContext';
import { conditionLabel } from '@hhh/domain';
import { CopyButton, CopyFact, Fact, RecordCard, RecordSectionNav, useRecordSections } from './admin/RecordParts';
import { PatientDetailsForm } from '../pages/admin/PatientDetailsForm';
import { ContactFields, IntakeContactLog, REVIEW_STATUSES_NEEDING_CONTACT, contactDraftInput, emptyContactDraft, type ContactDraft } from './admin/IntakeContactLog';
import ConditionEditor from './ConditionEditor';
import ConfirmDialog from './ConfirmDialog';
import { onboardingStatusLabel, onboardingStatusPillClass } from '../utils/onboardingStatus';
import { compactPatientName } from '../utils/patientName';
import { formatPatientDob } from '../utils/patientDob';
import { formatUkDate, formatUkDateTime } from '../utils/ukDates';

type Detail = Record<string, unknown>;
type ReviewStatus = 'not_started' | 'due' | 'attempted' | 'in_progress' | 'completed' | 'unable_to_contact';
type QueueFilter = 'all' | 'website' | 'qr';
type IntakeSection = 'patient' | 'eligibility' | 'pharmacy' | 'review' | 'referral';
type ReferralOutcome = 'complete' | 'declined' | 'rejected';

/** The open enquiry is one page; these are its sections, in order. */
const INTAKE_SECTIONS: { id: IntakeSection; label: string }[] = [
  { id: 'patient', label: 'Patient' },
  { id: 'eligibility', label: 'Eligibility' },
  { id: 'pharmacy', label: 'Pharmacy' },
  { id: 'review', label: 'Review' },
  { id: 'referral', label: 'Referral' },
];
const assignmentReasons = ['patient_preference', 'capacity', 'delivery_or_collection', 'geographic_coverage', 'service_compatibility', 'administrative_correction'] as const;
const words = (value: unknown) => String(value ?? '').replaceAll('_', ' ');
const dateTime = (value: unknown) => formatUkDateTime(value == null ? null : String(value), 'Not recorded');
const shortDate = (value: unknown) => formatUkDate(value == null ? null : String(value));
const sameId = (left: string, right: string) => left.replaceAll('-', '').toLowerCase() === right.replaceAll('-', '').toLowerCase();
const isWebsite = (record: V2EligibilityQueueItem) => record.sourceType === 'general_hhh_website';

const REVIEW_META: Record<string, { label: string; tone: string }> = {
  not_started: { label: 'Not Started', tone: 'neutral' },
  due: { label: 'Follow-Up Due', tone: 'warning' },
  attempted: { label: 'Contact Attempted', tone: 'warning' },
  in_progress: { label: 'In Progress', tone: 'curaleaf-review' },
  completed: { label: 'Review Complete', tone: 'paid' },
  unable_to_contact: { label: 'Unable to Contact', tone: 'danger' },
};

const previewGeneral: V2EligibilityQueueItem = {
  id: 'preview-general', caseReference: 'HHH-PREVIEW-001', patientDisplayName: 'Avery Morgan',
  submittedAt: '2026-08-16T08:40:00.000Z', displayStatus: 'Awaiting HHH referral', hhhOpened: false,
  assignmentStatus: 'awaiting_hhh_allocation', pharmacyReviewStatus: 'not_opened', outcomeStatus: 'open',
  version: 2, legacy: false, sourceType: 'general_hhh_website', assignedOrganisationId: null,
  postcode: 'SW1A 1AA', followUpStatus: 'in_progress', nextFollowUpAt: null, destinationLocked: false,
  duplicateOf: [
    { kind: 'patient', id: 'preview-patient', organisationId: 'preview-pharmacy', organisationName: 'Primary Branch', stage: 'HHH approved', name: 'Avery Morgan', email: 'preview.patient@example.test', date: '2026-08-10T09:00:00.000Z', matchedOn: 'email' },
    { kind: 'application', id: 'preview-withdrawn', organisationId: 'preview-pharmacy', organisationName: 'Primary Branch', stage: 'Withdrawn', name: 'Avery Morgan', email: 'preview.patient@example.test', date: '2026-08-12T09:00:00.000Z', matchedOn: 'email' },
  ],
};
const previewDedicated: V2EligibilityQueueItem = {
  id: 'preview-dedicated', caseReference: 'HHH-PREVIEW-002', patientDisplayName: 'Jordan Taylor',
  submittedAt: '2026-08-16T09:15:00.000Z', displayStatus: 'Awaiting HHH referral',
  assignmentStatus: 'provisional', pharmacyReviewStatus: 'not_opened', outcomeStatus: 'open',
  version: 3, legacy: false, sourceType: 'future_pharmacy_qr', sourceOrganisationId: 'preview-pharmacy',
  assignedOrganisationId: 'preview-pharmacy', postcode: 'NG16 3AA', followUpStatus: 'in_progress',
  nextFollowUpAt: null, destinationLocked: false,
  screeningFlag: 'TREATMENTS_NOT_TRIED', screeningFlags: ['TREATMENTS_NOT_TRIED', 'PSYCHOSIS_HISTORY'],
};
const previewCandidates: Detail[] = [
  { id: 'preview-pharmacy', name: 'Primary Branch', gphcNumber: 'TRAINING-PRIMARY', address: '12 Park Row, Leeds', postcode: 'LS1 5HD', phone: '0113 000 0000', email: 'primary@example.test' },
  { id: 'preview-pharmacy-2', name: 'Alternate Pharmacy', gphcNumber: 'TRAINING-ALTERNATE', address: '4 King Street, Manchester', postcode: 'M2 4LQ', phone: '0161 000 0000', email: 'alternate@example.test' },
];

function previewDetail(record: V2EligibilityQueueItem): Detail {
  const dedicated = record.sourceType !== 'general_hhh_website';
  return {
    ...record,
    assignmentVersion: record.version,
    pharmacyAccessStatus: 'withheld',
    destinationLocked: false,
    sourceOrganisationName: dedicated ? 'Primary Branch' : null,
    assignedOrganisationName: dedicated ? 'Primary Branch' : null,
    effectiveAssignedOrganisationId: record.assignedOrganisationId,
    dob: '1991-04-12', email: 'preview.patient@example.test', mobile: '07000 000 000',
    conditions: ['chronic-pain', 'insomnia'], primaryCondition: 'chronic-pain',
    // The QR demo enquiry fails both checks, so the screening card has something to show.
    triedTwoTreatments: !dedicated, psychosisExclusion: dedicated,
    referralConsent: true, dataSharingConsent: true,
  };
}

const REVIEW_OPTIONS: Array<{ id: ReviewStatus; hint: string }> = [
  { id: 'not_started', hint: 'Nobody has contacted them yet.' },
  { id: 'due', hint: 'A call or email is due.' },
  { id: 'attempted', hint: 'Tried to reach them, no reply yet.' },
  { id: 'in_progress', hint: 'Talking to them now.' },
  { id: 'completed', hint: 'Checks done. Unlocks Referral.' },
  { id: 'unable_to_contact', hint: 'Tried and could not reach them.' },
];

function postcodeArea(value: unknown) {
  const match = /^\s*([a-z]{1,2})\d/i.exec(String(value ?? ''));
  return match ? match[1]!.toUpperCase() : null;
}

/**
 * The two screening checks from the eligibility form. A failed check is a flag for
 * HHH, not a decision: each says what to confirm with the patient, and which decline
 * reason fits if the answer stands.
 */
const SCREENING_CHECKS: Array<{
  rule: ScreeningRule;
  question: string;
  short: string;
  answer: (detail: Detail) => { text: string; flagged: boolean };
  guidance: string;
  declineReason: DeclineReason;
}> = [
  {
    rule: 'TREATMENTS_NOT_TRIED',
    question: 'Tried two licensed treatments',
    short: 'Treatments',
    answer: detail => (detail.triedTwoTreatments ? { text: 'Yes', flagged: false } : { text: 'No', flagged: true }),
    guidance: 'Curaleaf needs two licensed treatments tried first. Check with the patient: they may have tried some they did not count. If they have not, decline as Eligibility not met.',
    declineReason: 'ELIGIBILITY_NOT_MET',
  },
  {
    rule: 'PSYCHOSIS_HISTORY',
    question: 'Psychosis or schizophrenia, self or immediate family',
    short: 'Psychosis history',
    answer: detail => (detail.psychosisExclusion ? { text: 'Reported', flagged: true } : { text: 'Not reported', flagged: false }),
    guidance: 'A personal or immediate-family history usually rules treatment out. Confirm who it applies to before deciding. If it stands, decline as Psychosis or schizophrenia exclusion.',
    declineReason: 'PSYCHIATRIC_EXCLUSION',
  },
];

/** Every failed check, falling back to the single recorded flag from an older API. */
function screeningFlagsOf(record: { screeningFlags?: ScreeningRule[] | null; screeningFlag?: ScreeningRule | string | null } | null | undefined): ScreeningRule[] {
  if (!record) return [];
  if (Array.isArray(record.screeningFlags)) return record.screeningFlags;
  return record.screeningFlag ? [record.screeningFlag as ScreeningRule] : [];
}

const isOpenStage = (stage: string) => stage === 'New' || stage === 'Under HHH review';

function duplicateMatches(value: unknown): DuplicateRecordMatch[] {
  return Array.isArray(value) ? value as DuplicateRecordMatch[] : [];
}

function reviewMeta(status: unknown) {
  const key = String(status || 'not_started').toLowerCase();
  return REVIEW_META[key] ?? { label: words(key), tone: 'neutral' };
}

interface AdminIntakeV2Props {
  /** Opens a record that lives outside the intake queue — a patient row or a closed application — in the register. */
  onOpenRecord?: (match: DuplicateRecordMatch) => void;
  /** Where the page header shows this page's headline figures. */
  summarySlot?: HTMLElement | null;
  /** How many enquiries no HHH admin has opened yet, for the nav dot. */
  onFreshChange?: (count: number) => void;
}

export default function AdminIntakeV2({ onOpenRecord, summarySlot = null, onFreshChange }: AdminIntakeV2Props = {}) {
  const { state: appState } = useApp();
  const [general, setGeneral] = useState<V2EligibilityQueueItem[]>([]);
  const [referrals, setReferrals] = useState<V2EligibilityQueueItem[]>([]);
  const [selected, setSelected] = useState<V2EligibilityQueueItem | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [candidates, setCandidates] = useState<Detail[]>([]);
  const [candidateQuery, setCandidateQuery] = useState('');
  const [destination, setDestination] = useState('');
  const [reason, setReason] = useState<(typeof assignmentReasons)[number]>('patient_preference');
  const [allocationNote, setAllocationNote] = useState('');
  // Moving an enquiry away from the pharmacy it is already with needs the patient's
  // agreement on record (Terms 5.2); the server refuses the move without it.
  const [agreementChannel, setAgreementChannel] = useState<PatientAgreementChannel | ''>('');
  const [onboardingNote, setOnboardingNote] = useState('');
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [editingDetails, setEditingDetails] = useState(false);
  const [editingConditions, setEditingConditions] = useState(false);
  const [conditionSaving, setConditionSaving] = useState(false);
  const [conditionError, setConditionError] = useState<string | null>(null);
  const [withdrawNote, setWithdrawNote] = useState('');
  const [declineReason, setDeclineReason] = useState<DeclineReason | ''>('');
  const [existingClinicAccount, setExistingClinicAccount] = useState(false);
  const [referralOutcome, setReferralOutcome] = useState<ReferralOutcome>('complete');
  // Refer and Decline/Reject ask "Are you sure?" first; Continue runs decideOnboarding unchanged.
  const [confirmingDecision, setConfirmingDecision] = useState<'approved' | 'declined' | null>(null);
  const [reviewStatus, setReviewStatus] = useState<ReviewStatus>('not_started');
  // Brief v5 / Terms 5.3: Contact attempted and Unable to contact are saved with the call or email behind them.
  const [reviewContact, setReviewContact] = useState<ContactDraft>(emptyContactDraft);
  const [reviewContactError, setReviewContactError] = useState<string | null>(null);
  const [contactLogVersion, setContactLogVersion] = useState(0);
  const [queueQuery, setQueueQuery] = useState('');
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const listRowsRef = useRef<HTMLDivElement>(null);
  const [listOverflow, setListOverflow] = useState({ top: false, bottom: false });

  const recordReady = Boolean(selected && detail && !detailLoading);
  const { activeSection, goToSection, reset: resetSections } = useRecordSections(INTAKE_SECTIONS, {
    prefix: 'intake-section',
    navSelector: '.admin-intake-nav',
    enabled: recordReady,
    resetKey: selected?.id,
  });

  const load = useCallback(async () => {
    setLoading(true);
    if (isLocalPortalPreview) {
      setGeneral([previewGeneral]);
      setReferrals([previewDedicated]);
      setLoading(false);
      return;
    }
    try {
      const [generalResult, referralResult] = await Promise.all([getAdminGeneralIntake(), getAdminPharmacyReferralIntake()]);
      setGeneral(generalResult.records);
      setReferrals(referralResult.records);
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : 'The HHH intake queue could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const applyDetail = (next: Detail) => {
    const currentReason = String(next.assignmentReason ?? 'patient_preference');
    setDetail(next);
    setDestination(String(next.effectiveAssignedOrganisationId ?? ''));
    setReason(assignmentReasons.includes(currentReason as (typeof assignmentReasons)[number])
      ? currentReason as (typeof assignmentReasons)[number]
      : 'patient_preference');
    setReviewStatus(String(next.followUpStatus ?? 'not_started').toLowerCase() as ReviewStatus);
    setReviewContact(emptyContactDraft());
    setReviewContactError(null);
    setDeclineReason('');
    setReferralOutcome('complete');
  };

  const open = async (record: V2EligibilityQueueItem) => {
    if (record.hhhOpened === false) {
      // Opening it clears the "new" dot for every admin; best effort, the next load retries.
      const seen = (item: V2EligibilityQueueItem) => (item.id === record.id ? { ...item, hhhOpened: true } : item);
      setGeneral(current => current.map(seen));
      setReferrals(current => current.map(seen));
      record = { ...record, hhhOpened: true };
      if (!isLocalPortalPreview) void markAdminIntakeOpened(record.id).catch(() => undefined);
    }
    setSelected(record);
    setDetail(null);
    setDetailLoading(true);
    setCandidateQuery('');
    setAllocationNote('');
    setOnboardingNote('');
    setWithdrawOpen(false);
    setWithdrawNote('');
    setEditingDetails(false);
    setEditingConditions(false);
    setConditionError(null);
    setExistingClinicAccount(false);
    setReferralOutcome('complete');
    setConfirmingDecision(null);
    resetSections();
    setMessage('');
    try {
      if (isLocalPortalPreview) {
        applyDetail(previewDetail(record));
        setCandidates(previewCandidates);
      } else {
        const [next, candidateResult] = await Promise.all([
          getAdminIntakeDetail(record.id),
          getAssignmentCandidates(record.id),
        ]);
        applyDetail(next);
        setCandidates(candidateResult.records);
      }
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : 'The protected intake record could not be loaded.');
    } finally {
      setDetailLoading(false);
    }
  };

  // A duplicate still in the queue is opened in place; anything else lives in the register.
  const openDuplicate = (match: DuplicateRecordMatch) => {
    if (match.kind === 'application' && isOpenStage(match.stage)) {
      const record = [...general, ...referrals].find(item => sameId(item.id, match.id));
      if (record) { void open(record); return; }
      setMessage('That application is not in the loaded queue. Refresh the queue and try again.');
      return;
    }
    onOpenRecord?.(match);
  };

  const refreshDetail = async () => {
    if (!selected || isLocalPortalPreview) return detail;
    const next = await getAdminIntakeDetail(selected.id);
    applyDetail(next);
    return next;
  };

  const saveDestination = async () => {
    if (!selected || !detail || !destination) return;
    setBusy(true);
    setMessage('');
    try {
      if (!isLocalPortalPreview) {
        await reassignIntake(selected.id, {
          destinationOrganisationId: destination,
          reasonCode: reason,
          note: allocationNote.trim() || null,
          expectedVersion: Number(detail.assignmentVersion ?? selected.version),
          patientAgreementChannel: agreementChannel || null,
        });
        await Promise.all([refreshDetail(), load()]);
      } else {
        applyDetail({ ...detail, effectiveAssignedOrganisationId: destination, assignedOrganisationId: destination, assignedOrganisationName: candidates.find(candidate => candidate.id === destination)?.name, assignmentVersion: Number(detail.assignmentVersion ?? 0) + 1 });
      }
      setAllocationNote('');
      setAgreementChannel('');
      goToSection(reviewComplete ? 'referral' : 'review');
      setMessage('Pending destination updated. The previous pharmacy can no longer see this enquiry; it now appears for the new pharmacy.');
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : 'The pending destination could not be changed.');
    } finally {
      setBusy(false);
    }
  };

  const saveReview = async () => {
    if (!selected || !detail) return;
    const contactNeeded = REVIEW_STATUSES_NEEDING_CONTACT.has(reviewStatus);
    const contact = contactNeeded ? contactDraftInput(reviewContact) : null;
    if (typeof contact === 'string') { setReviewContactError(contact); return; }
    setReviewContactError(null);
    setBusy(true);
    setMessage('');
    try {
      if (!isLocalPortalPreview) {
        await updateIntakeFollowUp(selected.id, {
          expectedVersion: Number(detail.assignmentVersion ?? selected.version),
          followUpStatus: reviewStatus,
          ...(contact ? { contact } : {}),
        });
        await refreshDetail();
        if (contact) setContactLogVersion(version => version + 1);
      } else {
        applyDetail({ ...detail, followUpStatus: reviewStatus, assignmentVersion: Number(detail.assignmentVersion ?? 0) + 1 });
      }
      if (reviewStatus === 'completed') goToSection('referral');
      setMessage('HHH review status saved.');
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : 'The HHH review status could not be saved.');
    } finally {
      setBusy(false);
    }
  };

  const decideOnboarding = async (decision: 'approved' | 'declined') => {
    if (!selected || !detail) return;
    if (decision === 'declined' && !declineReason) {
      setMessage('Choose a reason before declining. It is never shown to the patient, but it decides which email they receive.');
      return;
    }
    setBusy(true);
    setMessage('');
    try {
      if (!isLocalPortalPreview) {
        await decideV2ProgrammeOnboarding(selected.id, {
          expectedVersion: Number(detail.assignmentVersion ?? selected.version),
          decision,
          notes: onboardingNote.trim() || null,
          ...(decision === 'declined' ? { reason: declineReason as DeclineReason } : {}),
          ...(decision === 'approved' && existingClinicAccount ? { existingClinicAccount: true } : {}),
        });
        setSelected(null);
        setDetail(null);
        await load();
      }
      setMessage(decision === 'approved'
        ? existingClinicAccount
          ? 'Referral completed for an existing Curaleaf Clinic account. The pharmacy still sees them as referred, and the existing-account email has been sent.'
          : 'Referral completed. The patient record is now visible only to the currently assigned pharmacy.'
        : 'Application declined and removed from the active intake queue. The patient has been emailed.');
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : 'The onboarding decision could not be recorded.');
    } finally {
      setBusy(false);
    }
  };

  const recordWithdrawal = async () => {
    if (!selected || !detail) return;
    setBusy(true);
    setMessage('');
    try {
      if (!isLocalPortalPreview) {
        await withdrawV2Intake(selected.id, {
          expectedVersion: Number(detail.assignmentVersion ?? selected.version),
          notes: withdrawNote.trim() || null,
        });
        setSelected(null);
        setDetail(null);
        await load();
      }
      setWithdrawOpen(false);
      setWithdrawNote('');
      setMessage('Withdrawal recorded and removed from the active intake queue. The patient has been emailed.');
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : 'The withdrawal could not be recorded.');
    } finally {
      setBusy(false);
    }
  };

  const allRecords = useMemo(() => [...general, ...referrals]
    .sort((left, right) => left.submittedAt.localeCompare(right.submittedAt)), [general, referrals]);
  const sourceRecords = useMemo(() => {
    if (queueFilter === 'website') return allRecords.filter(isWebsite);
    if (queueFilter === 'qr') return allRecords.filter(record => !isWebsite(record));
    return allRecords;
  }, [allRecords, queueFilter]);
  const filteredRecords = useMemo(() => {
    const query = queueQuery.trim().toLowerCase();
    return !query ? sourceRecords : sourceRecords.filter(record => `${record.patientDisplayName} ${record.caseReference} ${record.postcode ?? ''}`.toLowerCase().includes(query));
  }, [sourceRecords, queueQuery]);
  const websiteRows = filteredRecords.filter(isWebsite);
  const qrRows = filteredRecords.filter(record => !isWebsite(record));
  const inProgressCount = allRecords.filter(record => ['due', 'attempted', 'in_progress'].includes(String(record.followUpStatus || ''))).length;

  useEffect(() => {
    if (!loading) onFreshChange?.([...general, ...referrals].filter(record => record.hhhOpened === false).length);
  }, [general, referrals, loading, onFreshChange]);

  const syncListOverflow = useCallback(() => {
    const el = listRowsRef.current;
    if (!el) {
      setListOverflow({ top: false, bottom: false });
      return;
    }
    const top = el.scrollTop > 6;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 6;
    setListOverflow(current => current.top === top && current.bottom === bottom ? current : { top, bottom });
  }, []);

  useEffect(() => {
    const el = listRowsRef.current;
    syncListOverflow();
    if (!el) return;
    el.addEventListener('scroll', syncListOverflow, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(syncListOverflow);
    observer?.observe(el);
    return () => {
      el.removeEventListener('scroll', syncListOverflow);
      observer?.disconnect();
    };
  }, [syncListOverflow, filteredRecords.length, queueFilter, loading]);

  const currentDestinationId = String(detail?.effectiveAssignedOrganisationId ?? '');
  const screeningFlags = screeningFlagsOf((detail ?? selected) as Parameters<typeof screeningFlagsOf>[0]);
  const flaggedChecks = SCREENING_CHECKS.filter(check => screeningFlags.includes(check.rule));
  const duplicates = duplicateMatches(detail?.duplicateOf ?? selected?.duplicateOf);
  // Mirrors the server's rule: agreement is needed only when a pharmacy already holds the enquiry.
  const movingFromPharmacy = Boolean(detail?.assignedOrganisationId);
  const destinationSaved = Boolean(currentDestinationId) && sameId(destination, currentDestinationId);
  const detailConditions = Array.isArray(detail?.conditions) ? (detail!.conditions as unknown[]).map(String) : [];
  const nameParts = (selected?.patientDisplayName ?? '').trim().split(/\s+/);
  const detailsDraft = {
    firstName: String(detail?.firstName ?? selected?.firstName ?? (nameParts.length > 1 ? nameParts.slice(0, -1).join(' ') : nameParts[0] ?? '')),
    surname: String(detail?.surname ?? selected?.surname ?? (nameParts.length > 1 ? nameParts.at(-1) : '')),
    dob: String(detail?.dob ?? ''),
    email: String(detail?.email ?? ''),
    mobile: String(detail?.mobile ?? ''),
    postcode: String(detail?.postcode ?? selected?.postcode ?? ''),
  };
  const saveConditions = async (conditionCodes: string[], primaryConditionCode: string) => {
    if (!selected) return;
    setConditionSaving(true);
    setConditionError(null);
    try {
      const saved = isLocalPortalPreview
        ? { conditionCodes, primaryConditionCode }
        : await updateAdminIntakeConditions(selected.id, { conditionCodes, primaryConditionCode });
      setDetail(current => (current ? { ...current, conditions: saved.conditionCodes, primaryCondition: saved.primaryConditionCode } : current));
      setEditingConditions(false);
      setMessage('Conditions updated.');
    } catch (cause) {
      setConditionError(cause instanceof Error ? cause.message : 'The conditions could not be saved.');
    } finally {
      setConditionSaving(false);
    }
  };

  // Whether the enquiry is already saved with a pharmacy, regardless of an unsaved pick.
  const hasDestination = Boolean(currentDestinationId);
  const reviewComplete = detail?.followUpStatus === 'completed';
  const sourceName = String(detail?.sourceOrganisationName ?? (detail?.sourceType === 'general_hhh_website' ? 'Main HHH website' : 'Original QR pharmacy'));
  const destinationName = String(detail?.assignedOrganisationName ?? candidates.find(candidate => candidate.id === currentDestinationId)?.name ?? 'Not assigned');
  const selectedReview = reviewMeta(selected?.followUpStatus);
  const destinationPharmacy = useMemo(() => {
    if (!currentDestinationId) return null;
    const organisation = appState.organisations.find(item => sameId(item.id, currentDestinationId));
    const candidate = candidates.find(item => sameId(String(item.id), currentDestinationId));
    const text = (...values: unknown[]) => values.map(value => (value == null ? '' : String(value).trim())).find(Boolean) || null;
    return {
      name: text(organisation?.name, candidate?.name, detail?.assignedOrganisationName) ?? 'Pharmacy',
      gphc: text(organisation?.gphcNumber, candidate?.gphcNumber),
      postcode: text(organisation?.postcode, candidate?.postcode),
      phone: text(organisation?.pharmacyPhone, organisation?.mainContactPhone, candidate?.phone),
      email: text(organisation?.pharmacyEmail, organisation?.mainContactEmail, candidate?.email),
    };
  }, [appState.organisations, candidates, currentDestinationId, detail?.assignedOrganisationName]);
  const pickedCandidate = candidates.find(candidate => sameId(String(candidate.id), destination));
  const pickedName = pickedCandidate ? String(pickedCandidate.name) : 'the chosen pharmacy';
  // Postcode area is the letters before the first digit (LS1 5HD → LS).
  const patientArea = postcodeArea(detail?.postcode ?? selected?.postcode);
  const candidateRows = useMemo(() => {
    const query = candidateQuery.trim().toLowerCase();
    const rows = candidates.map(candidate => {
      const id = String(candidate.id);
      const organisation = appState.organisations.find(item => sameId(item.id, id));
      const postcode = String(organisation?.postcode ?? candidate.postcode ?? '').trim() || null;
      const classification = String(candidate.workspaceClassification ?? '');
      return {
        id,
        name: String(candidate.name ?? organisation?.name ?? 'Pharmacy'),
        gphc: String(candidate.gphcNumber ?? organisation?.gphcNumber ?? '').trim() || null,
        postcode,
        address: String(candidate.address ?? organisation?.address ?? ''),
        current: Boolean(currentDestinationId) && sameId(id, currentDestinationId),
        sameArea: Boolean(patientArea) && postcodeArea(postcode) === patientArea,
        kind: classification === 'allocation_holding' || classification === 'training' ? workspaceClassificationLabel(classification) : null,
      };
    });
    return rows
      .filter(row => !query || `${row.name} ${row.gphc ?? ''} ${row.postcode ?? ''} ${row.address}`.toLowerCase().includes(query))
      .sort((left, right) => Number(right.current) - Number(left.current) || Number(right.sameArea) - Number(left.sameArea) || left.name.localeCompare(right.name));
  }, [appState.organisations, candidateQuery, candidates, currentDestinationId, patientArea]);
  const canRefer = reviewComplete && destinationSaved;
  const queueLabel = queueFilter === 'website' ? 'Website' : queueFilter === 'qr' ? 'QR Links' : 'Intake Queue';
  const chooseOutcome = (outcome: ReferralOutcome) => {
    setReferralOutcome(outcome);
    if (outcome === 'complete' || declineReason) return;
    // Offer the reason for the first failed check; the admin can change it.
    if (flaggedChecks[0]) setDeclineReason(flaggedChecks[0].declineReason);
  };
  const declineForCheck = (reasonCode: DeclineReason) => {
    setReferralOutcome('declined');
    setDeclineReason(reasonCode);
    goToSection('referral');
  };

  return (
    <div className="page-body order-crm patient-crm admin-intake-crm">
      {summarySlot ? createPortal(
      <section className="order-crm-summary" aria-label="HHH intake summary">
        <div className="order-crm-summary__tiles">
          <SummaryMetric label="Open" value={String(allRecords.length)} detail="Enquiries awaiting HHH referral" icon={Inbox} tone="primary" />
          <SummaryMetric label="Website" value={String(general.length)} detail="Main HHH site forms" icon={Globe} tone="primary" />
          <SummaryMetric label="QR Links" value={String(referrals.length)} detail="Pharmacy dedicated links" icon={QrCode} tone="primary" />
          <SummaryMetric label="In Review" value={String(inProgressCount)} detail="Follow-up due or in progress" icon={ClipboardList} tone="warning" />
        </div>
      </section>,
        summarySlot,
      ) : null}

      <section className="order-crm-controls admin-filter-bar">
        <div className="order-crm-search">
          <Search size={15} />
          <input
            type="search"
            value={queueQuery}
            onChange={event => setQueueQuery(event.target.value)}
            placeholder="Search name, case reference or postcode"
            aria-label="Search intake patients"
          />
        </div>
        <div className="order-crm-filters" role="group" aria-label="Filter intake by source">
          {([
            { key: 'all' as const, label: 'All', count: allRecords.length },
            { key: 'website' as const, label: 'Website', count: general.length },
            { key: 'qr' as const, label: 'QR Links', count: referrals.length },
          ]).map(filter => (
            <button
              type="button"
              key={filter.key}
              className={queueFilter === filter.key ? 'active' : ''}
              aria-pressed={queueFilter === filter.key}
              onClick={() => setQueueFilter(filter.key)}
            >
              <span>{filter.label}</span><strong>{filter.count}</strong>
            </button>
          ))}
        </div>
      </section>

      {message ? <div className="banner" role="status" aria-live="polite">{message}</div> : null}

      <div className="order-crm-workspace">
        <aside className={`order-crm-list${listOverflow.top ? ' is-overflow-top' : ''}${listOverflow.bottom ? ' is-overflow-bottom' : ''}`} aria-label="Patients awaiting HHH review">
          <header>
            <span><small>{queueLabel}</small><strong>{filteredRecords.length} result{filteredRecords.length === 1 ? '' : 's'}</strong></span>
            <button type="button" className="btn btn-sm" onClick={() => void load()} disabled={loading}>
              <RefreshCw size={14} className={loading ? 'spin' : ''} aria-hidden="true" />
              Refresh
            </button>
          </header>
          <div className="order-crm-list__scroller">
            <div className="order-crm-list__rows" ref={listRowsRef}>
              {loading ? (
                <div className="order-crm-empty"><LoaderCircle className="spin" size={26} /><strong>Loading protected queue</strong><span>HHH can see every open enquiry.</span></div>
              ) : filteredRecords.length === 0 ? (
                <div className="order-crm-empty"><CheckCircle2 size={26} /><strong>No patients waiting</strong><span>Try another filter or search term.</span></div>
              ) : queueFilter === 'all' ? (
                <>
                  <IntakeListGroup label="Main Website" detail="holistichealthhub.live forms" records={websiteRows} selectedId={selected?.id ?? null} onSelect={record => void open(record)} />
                  <IntakeListGroup label="QR Links" detail="Pharmacy dedicated links" records={qrRows} selectedId={selected?.id ?? null} onSelect={record => void open(record)} />
                </>
              ) : (
                filteredRecords.map(record => (
                  <IntakeListRow key={record.id} record={record} selected={selected?.id === record.id} onSelect={() => void open(record)} />
                ))
              )}
            </div>
          </div>
        </aside>

        <main className="order-crm-detail">
          {!selected ? (
            <div className="order-crm-empty order-crm-empty--detail">
              <ClipboardList size={38} />
              <strong>Select a patient</strong>
              <span>Form answers, pharmacy assignment and referral stay on this record. The current destination pharmacy can see this enquiry until you refer or move it.</span>
            </div>
          ) : detailLoading || !detail ? (
            <div className="order-crm-empty order-crm-empty--detail">
              <LoaderCircle className="spin" size={28} />
              <strong>Loading authorised form</strong>
              <span>Contact details open only after the record is selected.</span>
            </div>
          ) : (
            <article className={`order-crm-record order-crm-record--${selectedReview.tone}`}>
              <header className="order-crm-record__header">
                <div className="order-crm-record__hero">
                  <div className="order-crm-record__identity">
                    <span className={`order-crm-record__stage order-tone--${selectedReview.tone}`} aria-hidden="true">
                      {isWebsite(selected) ? <Globe size={20} /> : <QrCode size={20} />}
                    </span>
                    <div className="order-crm-record__titles">
                      <strong>{selected.patientDisplayName}</strong>
                      <span className="order-crm-record__ref">{selected.caseReference} · {String(detail.postcode ?? selected.postcode ?? 'No postcode')}</span>
                      <em>Submitted {dateTime(selected.submittedAt)}</em>
                    </div>
                  </div>
                  <span className={`order-stage-pill order-tone--${selectedReview.tone}`}>{selectedReview.label}</span>
                </div>
                <div className="order-crm-record__toolbar">
                  <div className="order-crm-record__value">
                    <small>Destination</small>
                    <strong>{hasDestination ? destinationName : 'Pending'}</strong>
                    {hasDestination && destinationPharmacy?.postcode ? (
                      <span className="admin-intake-copy admin-intake-header-postcode">
                        <span>{destinationPharmacy.postcode}</span>
                        <CopyButton text={destinationPharmacy.postcode} label="Pharmacy postcode" />
                      </span>
                    ) : null}
                    <span className="order-crm-record__opened">{reviewComplete ? 'Review Complete' : 'Review Still Open'}</span>
                  </div>
                  <div className="order-crm-record__actions" role="group" aria-label="Enquiry actions">
                    <button type="button" className="btn btn-sm admin-decline-button" aria-expanded={withdrawOpen} onClick={() => setWithdrawOpen(value => !value)}>
                      <UserX size={13} aria-hidden="true" /> Withdraw
                    </button>
                  </div>
                </div>
              </header>

              <RecordSectionNav sections={INTAKE_SECTIONS} active={activeSection} onSelect={goToSection} className="admin-intake-nav" label={`${selected.patientDisplayName} sections`} />

              <div className="patient-crm-detail__body pharmacy-dashboard admin-intake-record">
                {withdrawOpen ? (
                  <section className="admin-request-decline" aria-labelledby="intake-withdraw-title">
                    <h3 id="intake-withdraw-title">Record that {compactPatientName(selected.patientDisplayName)} withdrew</h3>
                    <p>Use this when they do not want to continue, including after the first conversation. They are emailed and the enquiry leaves the queue. This cannot be undone.</p>
                    <textarea className="input" rows={2} value={withdrawNote} onChange={event => setWithdrawNote(event.target.value)} aria-label="Note, kept with the record" placeholder="Note, kept with the record (optional)" />
                    <div className="admin-request-decline__actions">
                      <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setWithdrawOpen(false)}>Cancel</button>
                      <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void recordWithdrawal()}>{busy ? 'Recording…' : 'Record Withdrawal'}</button>
                    </div>
                  </section>
                ) : null}
                <section id="intake-section-patient" className="pharmacy-dashboard__section" aria-labelledby="intake-heading-patient">
                  <h3 id="intake-heading-patient" className="pharmacy-dashboard__heading">Patient</h3>
                  {duplicates.length ? (
                    <section className="admin-intake-duplicates" aria-label="Possible duplicate entry">
                      <p>
                        <Copy size={14} aria-hidden="true" />
                        <strong>Duplicate entry.</strong>{' '}
                        {duplicates.length === 1 ? 'One other record' : `${duplicates.length} other records`} look like the same person.
                      </p>
                      <ul>
                        {duplicates.map(match => (
                          <li key={`${match.kind}:${match.id}`}>
                            <span className={`pill ${onboardingStatusPillClass(match.stage)}`}>{onboardingStatusLabel(match.stage)}</span>
                            <span>
                              <strong>{match.kind === 'patient' ? 'Patient Record' : 'Application'}{match.organisationName ? ` · ${match.organisationName}` : ''}</strong>
                              <small>{match.name} · last updated {shortDate(match.date)} · matched on {match.matchedOn === 'email' ? 'email address' : 'name and date of birth'}</small>
                            </span>
                            {match.kind === 'patient' || !isOpenStage(match.stage) ? (onOpenRecord ? <button type="button" className="btn btn-sm" onClick={() => openDuplicate(match)}>View Record</button> : null)
                              : <button type="button" className="btn btn-sm" onClick={() => openDuplicate(match)}>Open in Queue</button>}
                          </li>
                        ))}
                      </ul>
                    </section>
                  ) : null}
                  <div className="pharmacy-details">
                    <RecordCard
                      icon={User}
                      title="Contact"
                      subtitle={editingDetails ? 'Editing what the patient typed' : undefined}
                      tag={editingDetails ? undefined : <button type="button" className="btn btn-sm" onClick={() => setEditingDetails(true)}><Pencil size={13} aria-hidden="true" /> Edit</button>}
                    >
                      {editingDetails ? (
                        <PatientDetailsForm
                          key={selected.id}
                          initial={detailsDraft}
                          note="Fixes what the patient typed on the form. The pharmacy sees the change straight away."
                          save={details => updateAdminIntakeDetails(selected.id, details)}
                          onCancel={() => setEditingDetails(false)}
                          onSaved={(saved, changed) => {
                            const name = `${saved.firstName} ${saved.surname}`.trim();
                            setDetail(current => (current ? { ...current, ...saved } : current));
                            const rename = (item: V2EligibilityQueueItem) => (item.id === selected.id ? { ...item, patientDisplayName: name, postcode: saved.postcode, firstName: saved.firstName, surname: saved.surname } : item);
                            setGeneral(current => current.map(rename));
                            setReferrals(current => current.map(rename));
                            setSelected(current => (current ? rename(current) : current));
                            setEditingDetails(false);
                            setMessage(changed.length ? `${name}’s details are updated.` : 'Nothing changed.');
                          }}
                        />
                      ) : (
                        <dl className="pharmacy-details__list">
                          <CopyFact label="Name" value={selected.patientDisplayName} />
                          <CopyFact label="Date of birth" value={detail.dob == null ? null : formatPatientDob(String(detail.dob))} />
                          <CopyFact label="Postcode" value={detail.postcode} />
                          <CopyFact label="Email" value={detail.email} />
                          <CopyFact label="Mobile" value={detail.mobile} />
                        </dl>
                      )}
                    </RecordCard>
                    <RecordCard icon={Inbox} title="Enquiry">
                      <dl className="pharmacy-details__list">
                        <Fact label="Case reference">{selected.caseReference}</Fact>
                        <Fact label="Came in through">{isWebsite(selected) ? 'Main HHH website' : <>QR link<small>{sourceName}</small></>}</Fact>
                        <Fact label="Submitted">{dateTime(selected.submittedAt)}</Fact>
                        <Fact label="Consent">{detail.referralConsent && detail.dataSharingConsent ? 'Referral and data sharing' : <mark>Not fully given</mark>}</Fact>
                      </dl>
                    </RecordCard>
                  </div>
                </section>

                <section id="intake-section-eligibility" className="pharmacy-dashboard__section" aria-labelledby="intake-heading-eligibility">
                  <h3 id="intake-heading-eligibility" className="pharmacy-dashboard__heading">Eligibility</h3>
                  <RecordCard
                    icon={ShieldAlert}
                    title="Screening Checks"
                    subtitle="A flag does not decide the application. You do."
                    tag={<span className={`order-stage-pill order-tone--${flaggedChecks.length ? 'warning' : 'paid'}`}>{flaggedChecks.length ? `${flaggedChecks.length} flag${flaggedChecks.length === 1 ? '' : 's'}` : 'All Clear'}</span>}
                  >
                    <ul className="screening-checks">
                      {SCREENING_CHECKS.map(check => {
                        const answer = check.answer(detail);
                        const flagged = screeningFlags.includes(check.rule) || answer.flagged;
                        return (
                          <li key={check.rule} className={flagged ? 'is-flagged' : 'is-clear'}>
                            <span className="screening-checks__icon" aria-hidden="true">{flagged ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />}</span>
                            <span className="screening-checks__body">
                              <strong>{check.question}</strong>
                              <small>Patient answered: <b>{answer.text}</b>{flagged ? ' · Flagged' : ' · Passes'}</small>
                              {flagged ? <p>{check.guidance}</p> : null}
                            </span>
                            {flagged ? (
                              <button type="button" className="btn btn-sm" onClick={() => declineForCheck(check.declineReason)}>Decline for This Reason</button>
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  </RecordCard>

                  <RecordCard
                    icon={Stethoscope}
                    title="Conditions"
                    subtitle={detailConditions.length ? `${detailConditions.length} from the patient’s form` : 'None given'}
                    tag={editingConditions ? undefined : <button type="button" className="btn btn-sm" onClick={() => { setConditionError(null); setEditingConditions(true); }}><Pencil size={13} aria-hidden="true" /> Edit Conditions</button>}
                  >
                    {editingConditions ? (
                      <ConditionEditor
                        conditions={detailConditions}
                        primaryCondition={String(detail.primaryCondition || detailConditions[0] || '')}
                        saving={conditionSaving}
                        error={conditionError}
                        onCancel={() => { setEditingConditions(false); setConditionError(null); }}
                        onSave={(conditionCodes, primaryConditionCode) => void saveConditions(conditionCodes, primaryConditionCode)}
                      />
                    ) : null}
                    <dl className="pharmacy-details__list">
                      {editingConditions ? null : <>
                        <CopyFact label="Primary condition" value={detail.primaryCondition ? conditionLabel(String(detail.primaryCondition)) : null} />
                        <CopyFact label="Conditions" value={detailConditions.length ? detailConditions.map(code => conditionLabel(code)).join(', ') : null} />
                      </>}
                    </dl>
                  </RecordCard>
                </section>

                <section id="intake-section-pharmacy" className="pharmacy-dashboard__section" aria-labelledby="intake-heading-pharmacy">
                  <h3 id="intake-heading-pharmacy" className="pharmacy-dashboard__heading">Pharmacy</h3>
                  <div className="pharmacy-details">
                    <RecordCard
                      icon={Building2}
                      title={destinationPharmacy?.name ?? 'No pharmacy yet'}
                      subtitle={destinationPharmacy ? [destinationPharmacy.gphc ? `GPhC ${destinationPharmacy.gphc}` : null, destinationPharmacy.postcode].filter(Boolean).join(' · ') || 'GPhC and postcode not recorded' : 'Choose one to send the enquiry to'}
                      tag={<span className={`order-stage-pill order-tone--${hasDestination ? 'paid' : 'warning'}`}>{hasDestination ? 'Saved' : 'Not Saved'}</span>}
                    >
                      <dl className="pharmacy-details__list">
                        {destinationPharmacy ? (
                          <>
                            <CopyFact label="GPhC" value={destinationPharmacy.gphc} />
                            <CopyFact label="Postcode" value={destinationPharmacy.postcode} />
                            <CopyFact label="Phone" value={destinationPharmacy.phone} />
                            <CopyFact label="Email" value={destinationPharmacy.email} />
                          </>
                        ) : null}
                        <Fact label="Came from">{sourceName}</Fact>
                      </dl>
                      <p className="admin-intake-note">The pharmacy it is with can see this enquiry until you refer it or move it. {HOLISTIC_HEALTH_HUB_ALLOCATION_LABEL} is always available as a holding place.</p>
                    </RecordCard>
                    <RecordCard icon={RefreshCw} title={hasDestination ? 'Move to Another Pharmacy' : 'Choose a Pharmacy'} subtitle={`${candidateRows.length} of ${candidates.length} eligible${patientArea ? ` · ${patientArea} area first` : ''}`}>
                      <div className="admin-intake-form">
                        <div className="search-box admin-intake-picker__search">
                          <Search size={15} aria-hidden="true" />
                          <input type="search" value={candidateQuery} onChange={event => setCandidateQuery(event.target.value)} placeholder="Name, GPhC or postcode" aria-label="Filter eligible pharmacies" />
                        </div>
                        <div className="admin-intake-picker" role="radiogroup" aria-label="Eligible pharmacies">
                          {candidateRows.length ? candidateRows.map(row => {
                            const picked = sameId(destination, row.id);
                            return (
                              <button
                                key={row.id}
                                type="button"
                                role="radio"
                                aria-checked={picked}
                                className={`admin-intake-picker__row${picked ? ' is-on' : ''}`}
                                onClick={() => setDestination(row.current ? currentDestinationId : row.id)}
                              >
                                <span className="admin-intake-picker__radio" aria-hidden="true" />
                                <span className="admin-intake-picker__name">
                                  <strong>{row.name}</strong>
                                  <small>{[row.gphc ? `GPhC ${row.gphc}` : null, row.postcode].filter(Boolean).join(' · ') || 'GPhC and postcode not recorded'}</small>
                                </span>
                                <span className="admin-intake-picker__tags">
                                  {row.current ? <span className="order-stage-pill order-tone--paid">Now With</span> : null}
                                  {row.sameArea && !row.current ? <span className="order-stage-pill order-tone--curaleaf-review">Same Area</span> : null}
                                  {row.kind ? <span className="order-stage-pill order-tone--neutral">{row.kind}</span> : null}
                                </span>
                              </button>
                            );
                          }) : <p className="admin-intake-picker__empty">{candidates.length ? 'No pharmacy matches that search.' : 'No eligible pharmacies were found.'}</p>}
                        </div>
                        {destination && !sameId(destination, currentDestinationId) ? (
                          <div className="admin-intake-picker__confirm">
                            <p><strong>{hasDestination ? 'Moving to' : 'Sending to'} {pickedName}</strong>{hasDestination ? <> from {destinationName}. {destinationName} will stop seeing the enquiry.</> : '.'}</p>
                            <label>Reason<select className="input" value={reason} onChange={event => setReason(event.target.value as typeof reason)}><option value="patient_preference">Patient Preference</option><option value="capacity">Capacity</option><option value="delivery_or_collection">Delivery or Collection Needs</option><option value="geographic_coverage">Geographic Coverage</option><option value="service_compatibility">Service Compatibility</option><option value="administrative_correction">Administrative Correction</option></select></label>
                            {movingFromPharmacy ? (
                              <label>How the patient agreed<select className="input" value={agreementChannel} onChange={event => setAgreementChannel(event.target.value as PatientAgreementChannel | '')} required>
                                <option value="">Choose how they agreed…</option>
                                <option value="phone">By Phone</option>
                                <option value="email">By Email</option>
                                <option value="sms">By Text Message</option>
                                <option value="in_person">In Person</option>
                                <option value="not_applicable">N/A</option>
                              </select><small>Needed because it is already with {destinationName}.</small></label>
                            ) : null}
                            <label>Private HHH note (optional)<textarea className="input" rows={2} value={allocationNote} onChange={event => setAllocationNote(event.target.value)} /></label>
                            <div className="admin-intake-actions">
                              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { setDestination(currentDestinationId); setAgreementChannel(''); setAllocationNote(''); }}>Cancel</button>
                              <button type="button" className="btn btn-primary btn-sm" disabled={busy || (movingFromPharmacy && !agreementChannel)} onClick={() => void saveDestination()}>{hasDestination ? 'Move Enquiry' : 'Save Pharmacy'}</button>
                            </div>
                          </div>
                        ) : null}
                      </div>
                    </RecordCard>
                  </div>
                </section>

                <section id="intake-section-review" className="pharmacy-dashboard__section" aria-labelledby="intake-heading-review">
                  <h3 id="intake-heading-review" className="pharmacy-dashboard__heading">Review</h3>
                  <RecordCard icon={ClipboardList} title="HHH Review" subtitle="Only HHH sees this. Pharmacies do not." tag={<span className={`order-stage-pill order-tone--${reviewMeta(detail.followUpStatus).tone}`}>{reviewMeta(detail.followUpStatus).label}</span>}>
                    <div className="admin-intake-review" role="radiogroup" aria-label="HHH review status">
                      {REVIEW_OPTIONS.map(option => {
                        const saved = option.id === String(detail.followUpStatus ?? 'not_started');
                        return (
                          <button
                            key={option.id}
                            type="button"
                            role="radio"
                            aria-checked={reviewStatus === option.id}
                            className={`admin-intake-review__option is-${reviewMeta(option.id).tone}${reviewStatus === option.id ? ' is-on' : ''}`}
                            onClick={() => setReviewStatus(option.id)}
                          >
                            <span className="admin-intake-review__dot" aria-hidden="true" />
                            <strong>{reviewMeta(option.id).label}{saved ? <em>Current</em> : null}</strong>
                            <small>{option.hint}</small>
                          </button>
                        );
                      })}
                    </div>
                    <div className="admin-intake-review__footer">
                      <p className="admin-intake-note">
                        {reviewStatus === detail.followUpStatus
                          ? reviewComplete ? 'Review is complete, so the patient can be referred.' : 'Mark it Review complete once the checks are done. That unlocks Referral.'
                          : `Changing to ${reviewMeta(reviewStatus).label}.`}
                      </p>
                      <div className="admin-intake-actions">
                        {reviewStatus !== detail.followUpStatus ? (
                          <>
                            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setReviewStatus(String(detail.followUpStatus ?? 'not_started') as ReviewStatus)}>Undo</button>
                            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void saveReview()}>Save Status</button>
                          </>
                        ) : reviewComplete ? (
                          <button type="button" className="btn btn-sm" onClick={() => goToSection('referral')}>Go to Referral</button>
                        ) : null}
                      </div>
                    </div>
                    {reviewStatus !== detail.followUpStatus && REVIEW_STATUSES_NEEDING_CONTACT.has(reviewStatus) ? (
                      <div className="admin-intake-review__contact">
                        <p>Log the call or email behind this status. It goes in the contact history below.</p>
                        <ContactFields draft={reviewContact} onChange={draft => { setReviewContact(draft); setReviewContactError(null); }} idPrefix="intake-review-contact" />
                        {reviewContactError ? <p className="admin-field-error" role="alert">{reviewContactError}</p> : null}
                      </div>
                    ) : null}
                  </RecordCard>
                  <IntakeContactLog
                    caseId={selected.id}
                    pharmacyName={hasDestination ? destinationName : null}
                    refreshKey={contactLogVersion}
                    onToast={setMessage}
                  />
                </section>

                <section id="intake-section-referral" className="pharmacy-dashboard__section" aria-labelledby="intake-heading-referral">
                  <h3 id="intake-heading-referral" className="pharmacy-dashboard__heading">Referral</h3>
                  <RecordCard icon={Send} title="Decision" tag={<span className={`order-stage-pill order-tone--${canRefer ? 'paid' : 'neutral'}`}>{canRefer ? 'Ready' : 'Waiting'}</span>}>
                    <div className="admin-intake-outcome" role="radiogroup" aria-label="Referral outcome">
                      <button type="button" role="radio" aria-checked={referralOutcome === 'complete'} className={referralOutcome === 'complete' ? 'is-on' : ''} onClick={() => chooseOutcome('complete')}>
                        <strong>Refer</strong>
                        <small>Mark them referred for the pharmacy.</small>
                      </button>
                      <button type="button" role="radio" aria-checked={referralOutcome === 'declined'} className={referralOutcome === 'declined' ? 'is-on' : ''} onClick={() => chooseOutcome('declined')}>
                        <strong>Decline</strong>
                        <small>Eligibility or clinical decision.</small>
                      </button>
                      <button type="button" role="radio" aria-checked={referralOutcome === 'rejected'} className={referralOutcome === 'rejected' ? 'is-on' : ''} onClick={() => chooseOutcome('rejected')}>
                        <strong>Reject</strong>
                        <small>Close the enquiry without a referral.</small>
                      </button>
                    </div>

                    {referralOutcome === 'complete' ? (
                      <div className="admin-intake-form">
                        {flaggedChecks.length ? (
                          <div className="screening-reminder" role="note">
                            <AlertTriangle size={15} aria-hidden="true" />
                            <span>
                              <strong>Referring with {flaggedChecks.length === 1 ? 'a screening flag' : `${flaggedChecks.length} screening flags`}</strong>
                              <small>{flaggedChecks.map(check => check.short).join(' and ')}. Make sure you have confirmed {flaggedChecks.length === 1 ? 'it' : 'them'} with the patient.</small>
                            </span>
                            <button type="button" className="btn btn-sm" onClick={() => goToSection('eligibility')}>Review Checks</button>
                          </div>
                        ) : null}
                        <div className="admin-intake-clinic-choice" role="radiogroup" aria-label="Curaleaf account">
                          <button type="button" role="radio" aria-checked={!existingClinicAccount} className={!existingClinicAccount ? 'is-on' : ''} onClick={() => setExistingClinicAccount(false)}>
                            <strong>New Curaleaf account</strong>
                            <small>They register with the clinic. Sends the standard referral email.</small>
                          </button>
                          <button type="button" role="radio" aria-checked={existingClinicAccount} className={existingClinicAccount ? 'is-on is-curaleaf' : ''} onClick={() => setExistingClinicAccount(true)}>
                            <strong>Already with Curaleaf</strong>
                            <small>They keep their clinic login. Sends the existing-account email. No £50 fee.</small>
                          </button>
                        </div>
                        {!canRefer ? (
                          <ul className="admin-intake-checklist" aria-label="Before referring">
                            <li className={destinationSaved ? 'is-done' : ''}>
                              <CheckCircle2 size={14} aria-hidden="true" />
                              <span>Pharmacy Saved</span>
                              {destinationSaved ? null : <button type="button" className="btn btn-sm" onClick={() => goToSection('pharmacy')}>Go to Pharmacy</button>}
                            </li>
                            <li className={reviewComplete ? 'is-done' : ''}>
                              <CheckCircle2 size={14} aria-hidden="true" />
                              <span>Review Completed</span>
                              {reviewComplete ? null : <button type="button" className="btn btn-sm" onClick={() => goToSection('review')}>Go to Review</button>}
                            </li>
                          </ul>
                        ) : null}
                        <label>Onboarding note<textarea className="input" rows={2} value={onboardingNote} onChange={event => setOnboardingNote(event.target.value)} /></label>
                        <div className="admin-intake-actions">
                          <button type="button" className="btn btn-primary btn-sm" disabled={busy || !canRefer} onClick={() => setConfirmingDecision('approved')}><Send size={14} /> {existingClinicAccount ? 'Refer Existing Curaleaf Patient' : 'Refer and Activate Patient'}</button>
                        </div>
                      </div>
                    ) : (
                      <div className="admin-intake-form">
                        <label>Reason for {referralOutcome === 'rejected' ? 'rejection' : 'decline'}<select className="input" value={declineReason} onChange={event => setDeclineReason(event.target.value as DeclineReason | '')}><option value="">Choose a reason…</option>{DECLINE_REASONS.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}</select><small>Never quoted to the patient. It only chooses which email they get.</small></label>
                        <label>Onboarding note<textarea className="input" rows={2} value={onboardingNote} onChange={event => setOnboardingNote(event.target.value)} /></label>
                        <div className="admin-intake-actions">
                          <button type="button" className="btn btn-sm admin-decline-button" disabled={busy || !declineReason} onClick={() => setConfirmingDecision('declined')}>{referralOutcome === 'rejected' ? 'Reject Application' : 'Decline Application'}</button>
                        </div>
                      </div>
                    )}
                    {confirmingDecision ? (
                      <ConfirmDialog
                        tone={confirmingDecision === 'declined' ? 'danger' : 'primary'}
                        body={confirmingDecision === 'approved'
                          ? `This will refer the patient to ${destinationName} and send them the ${existingClinicAccount ? 'existing-account' : 'standard referral'} email. ${destinationName} is emailed too and will see them in its patient list.`
                          : `This will ${referralOutcome === 'rejected' ? 'reject' : 'decline'} the application, remove it from the intake queue and email the patient${hasDestination ? `. ${destinationName} is emailed too` : ''}. It can't be undone.`}
                        busy={busy}
                        busyLabel={confirmingDecision === 'approved' ? 'Referring…' : referralOutcome === 'rejected' ? 'Rejecting…' : 'Declining…'}
                        onClose={() => setConfirmingDecision(null)}
                        onConfirm={() => {
                          void decideOnboarding(confirmingDecision).then(() => setConfirmingDecision(null));
                        }}
                      />
                    ) : null}
                  </RecordCard>
                </section>
              </div>
            </article>
          )}
        </main>
      </div>
    </div>
  );
}

function SummaryMetric({ label, value, detail, icon: Icon, tone }: { label: string; value: string; detail: string; icon: LucideIcon; tone: string }) {
  return (
    <article className={`order-crm-metric order-crm-metric--${tone}`}>
      <span className="order-crm-metric__icon"><Icon size={16} /></span>
      <span><small>{label}</small><strong>{value}</strong><em>{detail}</em></span>
    </article>
  );
}

function IntakeListGroup({ label, detail, records, selectedId, onSelect }: {
  label: string;
  detail: string;
  records: V2EligibilityQueueItem[];
  selectedId: string | null;
  onSelect: (record: V2EligibilityQueueItem) => void;
}) {
  if (!records.length) return null;
  return (
    <section className="order-crm-list-group" aria-label={label}>
      <header><span><strong>{label}</strong><small>{detail}</small></span><b>{records.length}</b></header>
      {records.map(record => (
        <IntakeListRow key={record.id} record={record} selected={selectedId === record.id} onSelect={() => onSelect(record)} />
      ))}
    </section>
  );
}

function IntakeListRow({ record, selected, onSelect }: { record: V2EligibilityQueueItem; selected: boolean; onSelect: () => void }) {
  const meta = reviewMeta(record.followUpStatus);
  const unseen = record.hhhOpened === false;
  const SourceIcon = isWebsite(record) ? Globe : QrCode;
  return (
    <button
      type="button"
      className={`order-crm-row order-crm-row--${meta.tone}${selected ? ' selected' : ''}`}
      aria-pressed={selected}
      aria-label={`${compactPatientName(record.patientDisplayName)}, ${unseen ? 'new, not yet opened, ' : ''}${meta.label}`}
      onClick={onSelect}
    >
      <span className={`order-crm-row__stage order-tone--${meta.tone}`}><SourceIcon size={15} aria-hidden="true" /></span>
      <span className="order-crm-row__identity">
        <strong title={record.patientDisplayName} className={unseen ? 'has-fresh-dot' : undefined}>{unseen ? <><i className="nav-fresh-dot row-fresh-dot" aria-hidden="true" /><span>{compactPatientName(record.patientDisplayName)}</span></> : compactPatientName(record.patientDisplayName)}</strong>
        <span className={`order-stage-pill order-tone--${meta.tone}`}>{meta.label}</span>
        {(() => {
          const flags = screeningFlagsOf(record);
          if (!flags.length) return null;
          const label = flags.length > 1 ? `${flags.length} flags` : SCREENING_CHECKS.find(check => check.rule === flags[0])?.short ?? 'Screening Flag';
          return <span className="order-stage-pill order-tone--warning" title={`Screening: ${flags.map(flag => SCREENING_CHECKS.find(check => check.rule === flag)?.short).join(', ')}`}>{label}</span>;
        })()}
        {record.duplicateOf?.length ? <span className="order-stage-pill order-tone--curaleaf-review" title="Another record looks like the same person">Duplicate · {onboardingStatusLabel(record.duplicateOf[0].stage)}</span> : null}
      </span>
      <span className="order-crm-row__position">
        <strong>{record.postcode || 'No postcode'}</strong>
        <small>{record.caseReference} · {shortDate(record.submittedAt)}</small>
      </span>
    </button>
  );
}
