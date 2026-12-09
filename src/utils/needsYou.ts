import { curaleafDeliveryGuidance } from '@hhh/domain/delivery';
import type { CRMPatient, PatientOrder } from '../context/AppContext';
import { orderBoardLane, quoteReviewIsOpen } from './orderBoardLanes.ts';
import { orderPhase, type OrderPhase } from './orderPhase.ts';
import { businessOrderReference, prescriptionReference } from './orderReference.ts';
import { orderCancellationResolution, orderStage, stageMatchesFilter } from './orderStage.ts';
import { buildPrescriptionWorkItems, prescriptionWorkItemIsLive, type PrescriptionWorkItem } from './prescriptionWorkItems.ts';

/**
 * The Overview's "Needs You" list: every order where the next move is the pharmacy's.
 * It is worked out from the same work items, lanes and order-dialog phases as the Orders
 * board, so every card in the board's Needs Action lane is here too, with the extra
 * jobs the board files elsewhere: an overdue parcel, a collection left on the shelf, an
 * unpaid order the patient needs chasing for, an order waiting to be sent by hand.
 */

const DAY = 86_400_000;
/** A collection is chased once it has sat on the shelf this long. */
export const COLLECTION_OVERDUE_DAYS = 10;
/** A payment is chased once it has been outstanding this long; newer ones stay on Orders. */
export const PAYMENT_OVERDUE_DAYS = 2;

/** Most urgent first: the groups show in this order. */
export const NEEDS_YOU_KINDS = [
  'cancel-pending',
  'refund-due',
  'replace-or-refund',
  'refund-reconcile',
  'quote-review',
  'rejected',
  'curaleaf-needs-copy',
  'placement-stuck',
  'place-manually',
  'check-overdue',
  'delivery-overdue',
  'collection-overdue',
  'payment-overdue',
  'refund-checking',
  'follow-up',
] as const;
export type NeedsYouKind = typeof NEEDS_YOU_KINDS[number];

/** Group headings, in the words the Orders board and the order dialog use. */
export const NEEDS_YOU_LABELS: Record<NeedsYouKind, string> = {
  'cancel-pending': 'Cancellation Pending',
  'refund-due': 'Refund Due',
  'replace-or-refund': 'Refund or Replace',
  'refund-reconcile': 'Refund Mismatch',
  'quote-review': 'Quote Review',
  rejected: 'Prescription Issue',
  'curaleaf-needs-copy': 'Prescription Copy Needed',
  'placement-stuck': 'Sending Paused',
  'place-manually': 'Send to Curaleaf',
  'check-overdue': 'Curaleaf Check Overdue',
  'delivery-overdue': 'Delivery Overdue',
  'collection-overdue': 'Collection Overdue',
  'payment-overdue': 'Payment Overdue',
  'refund-checking': 'Refund Being Checked',
  'follow-up': 'Needs Action',
};

export type NeedsYouItem = {
  id: string;
  kind: NeedsYouKind;
  /** "Hale, R", as the Overview names patients. */
  patientLabel: string;
  /** The reference the Orders board card shows. */
  reference: string;
  /** What to do, in one line. */
  summary: string;
  /** Opens the order on Orders. */
  orderKey: string;
  /** When the wait started, for oldest-first order within a group. */
  since: number;
};

export type NeedsYouGroup = { kind: NeedsYouKind; label: string; items: NeedsYouItem[] };

/** The calendar day in London, as YYYY-MM-DD, so "overdue" turns over at midnight there. */
export function londonDateKey(value: Date | string | number) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(value)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** When Curaleaf's parcel should reach the pharmacy: from the latest shipment, else from placement. */
export function deliveryGuidanceForOrder(order: PatientOrder) {
  const inTransitAt = order.prescriptions.map(prescription => prescription.latestShipmentAt).find(Boolean);
  const placedAt = order.prescriptions.map(prescription => prescription.placedAt).find(Boolean)
    || order.payment.paidAt
    || order.date
    || new Date();
  return curaleafDeliveryGuidance(inTransitAt || placedAt);
}

function patientLabel(patient: CRMPatient | null | undefined) {
  const parts = patient?.name.trim().split(/\s+/).filter(Boolean) ?? [];
  if (parts.length === 0) return 'Patient record';
  if (parts.length === 1) return parts[0]!;
  return `${parts[parts.length - 1]}, ${parts[0]![0]!.toUpperCase()}`;
}

function pounds(pence: number) {
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(pence / 100);
}

function days(count: number) {
  return `${count} day${count === 1 ? '' : 's'}`;
}

function time(value: Date | string | number | null | undefined) {
  const parsed = value instanceof Date ? value.getTime() : value === null || value === undefined ? NaN : new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : NaN;
}

function wholeDays(from: number, now: number) {
  return Number.isFinite(from) ? Math.max(0, Math.floor((now - from) / DAY)) : 0;
}

function shortDate(dayKey: string) {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
    .format(new Date(`${dayKey}T12:00:00Z`));
}

function quoteReviewSummary(order: PatientOrder) {
  const review = order.quoteReview;
  const check = order.activeQuoteCheck;
  if (review?.type === 'out_of_stock' || check?.status === 'OUT_OF_STOCK') return 'Curaleaf reports a medicine out of stock. Recheck the quote.';
  const delta = review?.patientDeltaPence ?? check?.patientDeltaPence ?? 0;
  if (delta > 0) return `Curaleaf’s price went up ${pounds(delta)} after payment. Review the difference.`;
  if (delta < 0) return `Curaleaf’s price went down ${pounds(-delta)} after payment. Review the difference.`;
  return 'The quote could not be compared after payment. Refresh it to carry on.';
}

/** The item a work item gives, if its next move is the pharmacy's. */
function itemFor(work: PrescriptionWorkItem, now: number): Omit<NeedsYouItem, 'id' | 'patientLabel' | 'reference' | 'orderKey'> | null {
  const order = work.record.order;
  const source = work.sourceOrder;
  const stage = work.record.stage;
  const ordered = time(source.date);

  // An unpaid order has no prescription of its own on the board: payment is one gate.
  if (!work.prescription) {
    if (stage !== 'awaiting-payment' || quoteReviewIsOpen(order)) return null;
    const requested = time(source.payment.sentAt ?? source.date);
    const waited = wholeDays(requested, now);
    if (waited < PAYMENT_OVERDUE_DAYS) return null;
    return {
      kind: 'payment-overdue',
      since: requested,
      summary: source.payment.route === 'worldpay'
        ? `Payment link sent ${days(waited)} ago. Chase the patient.`
        : `Waiting ${days(waited)} to pay at the till. Chase the patient.`,
    };
  }

  const phase: OrderPhase = orderPhase({ order: source, displayOrder: order, prescription: work.prescription, stage });
  switch (phase.kind) {
    case 'cancel-pending':
      return { kind: 'cancel-pending', since: ordered, summary: 'Call Curaleaf to cancel. Nothing can be refunded until they confirm.' };
    case 'refund-due':
      return { kind: 'refund-due', since: ordered, summary: `Refund ${pounds(order.refund?.amountPence ?? 0)} to the patient.` };
    case 'replace-or-refund':
      // On a multi-prescription order only this prescription failed, so the whole
      // payment is not what is owed.
      return {
        kind: 'replace-or-refund',
        since: ordered,
        summary: source.prescriptions.length > 1
          ? 'Curaleaf cancelled this prescription. Refund it or replace it.'
          : `${pounds(Math.round(source.payment.amount * 100))} is held. Refund the patient or replace the order.`,
      };
    case 'refund-reconcile':
      return { kind: 'refund-reconcile', since: ordered, summary: 'The refund could not be matched to the payment. Open the order to sort it out.' };
    case 'refund-checking':
      return { kind: 'refund-checking', since: ordered, summary: 'Waiting for Worldpay to confirm the refund matches the payment.' };
    case 'quote-review':
      return { kind: 'quote-review', since: ordered, summary: quoteReviewSummary(order) };
    case 'rejected':
      return { kind: 'rejected', since: ordered, summary: 'Curaleaf rejected the prescription. Open the order to see why.' };
    case 'curaleaf-needs-copy':
      return { kind: 'curaleaf-needs-copy', since: ordered, summary: 'Curaleaf asked for a clearer copy of the prescription. Upload one.' };
    case 'placement-stuck':
      return {
        kind: 'placement-stuck',
        since: ordered,
        summary: phase.terminal ? 'Curaleaf cannot accept this order as it is. Open it to see what to change.' : 'Sending is paused until some details are corrected.',
      };
    case 'place-manually':
      return { kind: 'place-manually', since: time(source.payment.paidAt ?? source.date), summary: 'Paid and waiting for you to send it to Curaleaf.' };
    case 'curaleaf-check':
      return phase.followUpOverdue
        ? { kind: 'check-overdue', since: time(phase.followUpAt ?? source.date), summary: 'Curaleaf has not finished checking the prescription in time. Call them.' }
        : null;
    case 'lab':
    case 'shipped': {
      const guidance = deliveryGuidanceForOrder({ ...order, prescriptions: [work.prescription] });
      if (!guidance || londonDateKey(now) <= guidance.windowEnd) return null;
      const expected = shortDate(guidance.windowEnd);
      return {
        kind: 'delivery-overdue',
        since: time(`${guidance.windowEnd}T23:59:59Z`),
        summary: phase.kind === 'shipped'
          ? `Expected by ${expected}. Check whether it has arrived, or chase Curaleaf.`
          : `Expected by ${expected}, but Curaleaf has not shipped it. Chase Curaleaf.`,
      };
    }
    case 'ready': {
      const readyAt = time(work.prescription.readyAt ?? work.prescription.goodsInAt ?? source.date);
      const waited = wholeDays(readyAt, now);
      if (waited < COLLECTION_OVERDUE_DAYS) return null;
      return { kind: 'collection-overdue', since: readyAt, summary: `Ready for ${days(waited)}. Remind the patient to collect.` };
    }
    default:
      return null;
  }
}

/**
 * Every live order of this pharmacy whose next move is the pharmacy's, grouped by what
 * the move is, most urgent group first and oldest first within a group. A prescription
 * the board puts in Needs Action always shows: if its phase names no task here, it is
 * listed under Needs Action itself.
 */
export function needsYouGroups(input: {
  orders: readonly PatientOrder[];
  patients: readonly CRMPatient[];
  organisationId: string | null | undefined;
  now?: Date | number;
}): NeedsYouGroup[] {
  const now = time(input.now ?? Date.now());
  const items: NeedsYouItem[] = [];
  const seen = new Set<string>();
  for (const order of input.orders) {
    if (order.organisationId !== input.organisationId || order.payment.status === 'none') continue;
    const { stage } = orderStage(order);
    // The board's live set: a cancellation shows only while it still needs action.
    const resolution = orderCancellationResolution(order);
    if (resolution !== 'none' ? resolution !== 'needs-action' : !stageMatchesFilter(stage, 'current')) continue;
    const patient = order.patientId
      ? input.patients.find(candidate => candidate.organisationId === input.organisationId && candidate.id === order.patientId) ?? null
      : null;
    for (const work of buildPrescriptionWorkItems({ order, patient })) {
      if (!prescriptionWorkItemIsLive(work)) continue;
      let found = itemFor(work, now);
      if (!found && orderBoardLane(work.record) === 'needs-action') {
        found = { kind: 'follow-up', since: time(order.date), summary: 'Open the order to see what is outstanding.' };
      }
      if (!found) continue;
      // Refunds and payment are one per order, however many prescriptions it has.
      const key = `${order.id}:${found.kind}`;
      if (seen.has(key) && work.prescription && ['refund-due', 'replace-or-refund', 'refund-reconcile', 'refund-checking', 'cancel-pending'].includes(found.kind)) continue;
      seen.add(key);
      items.push({
        ...found,
        id: `${work.key}:${found.kind}`,
        patientLabel: patientLabel(patient),
        reference: work.prescription && work.prescriptionIndex !== null
          ? prescriptionReference(order, work.prescriptionIndex)
          : businessOrderReference(order),
        orderKey: order.backendId ?? String(order.id),
      });
    }
  }
  return NEEDS_YOU_KINDS
    .map(kind => ({
      kind,
      label: NEEDS_YOU_LABELS[kind],
      items: items.filter(item => item.kind === kind).sort((left, right) => (left.since || 0) - (right.since || 0)),
    }))
    .filter(group => group.items.length > 0);
}
