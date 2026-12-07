import type { PatientOrder } from '../context/AppContext';
import {
  orderCancellationResolution,
  orderHasInTransitPacks,
  orderHasPartialCollection,
  orderHasPartialCuraleafDispense,
  orderHasPartialPharmacyReceipt,
  orderHasUncollectedReceivedPacks,
  orderIsSplitFulfilment,
  orderSplitPackSnapshot,
  orderWaitingToShip,
  type OrderStage,
} from './orderStage.ts';

/** The board only ever needs the order and the stage already resolved for it. */
export interface OrderLaneInput {
  order: PatientOrder;
  stage: OrderStage;
}

export function quoteReviewIsOpen(order: PatientOrder) {
  return ['required', 'awaiting_top_up', 'awaiting_refund'].includes(order.quoteReview?.status ?? '')
    || ['CHANGED', 'OUT_OF_STOCK', 'RECONCILIATION_REQUIRED'].includes(order.activeQuoteCheck?.status ?? '');
}

/**
 * Exceptions only. Awaiting payment is routine chasing, not an exception, so it
 * gets its own lane instead of being buried in "needs action" with rejections and
 * cancellations — that mix is what made the old board unreadable.
 */
export function recordActionException(record: OrderLaneInput) {
  return orderCancellationResolution(record.order) === 'needs-action'
    || quoteReviewIsOpen(record.order)
    || record.stage === 'rejected';
}

export function recordAwaitingPayment(record: OrderLaneInput) {
  return !recordActionException(record) && record.stage === 'awaiting-payment';
}

/** Anything a human has to pick up: an exception, or a payment still to land. */
export function recordNeedsAction(record: OrderLaneInput) {
  return recordActionException(record) || recordAwaitingPayment(record);
}

export function recordReadyToCollect(record: OrderLaneInput) {
  if (recordNeedsAction(record)) return false;
  if (orderHasPartialCollection(record.order) && !orderHasUncollectedReceivedPacks(record.order)) return false;
  return record.stage === 'ready' || record.stage === 'delivered';
}

export type OrderBoardLane =
  | 'needs-action'
  | 'awaiting-payment'
  | 'curaleaf'
  | 'delivery'
  | 'ready';

/**
 * Left-to-right reading order of the live board. Lanes with no records are not
 * rendered, so this is the maximum set rather than what is always on screen.
 */
export const ORDER_BOARD_LANES: Array<{
  key: OrderBoardLane;
  label: string;
  detail: string;
  /** Show the sub-headings even when only one has cards: in Delivery the heading is what
   *  says whether a parcel is still being packed or already with the courier. */
  alwaysShowSections?: boolean;
  /** A standing instruction for the whole lane, shown with its description on hover. */
  note?: string;
}> = [
  { key: 'needs-action', label: 'Needs Action', detail: 'Exceptions, quote reviews and cancellations' },
  { key: 'awaiting-payment', label: 'Awaiting Payment', detail: 'Waiting for the patient to pay, at the till or by Worldpay link' },
  { key: 'curaleaf', label: 'With Curaleaf', detail: 'Sending, prescription check and awaiting lab acceptance', note: 'To cancel after placement, please call Curaleaf.' },
  { key: 'delivery', label: 'Delivery', detail: 'Accepted by Curaleaf: being packed or with the courier', alwaysShowSections: true },
  { key: 'ready', label: 'Ready to Collect', detail: 'Verified and waiting for the patient' },
];

/**
 * Exactly one lane per live order — no record can fall between buckets and vanish.
 * Precedence, highest first:
 *
 *   1. needs-action   — an exception outranks wherever the packs happen to be.
 *   2. awaiting-payment — no money, no pipeline position worth showing.
 *   3. ready          — only while a pack can be handed over now. Once arrived
 *                       packs are collected, a supplier remainder follows rules 4 and 5.
 *                       The split fraction stays on the card.
 *   4. delivery       — Curaleaf has accepted it. Out for Delivery once a shipment exists
 *                       (packs with the courier); Waiting to be Shipped while accepted packs
 *                       are being packed. Curaleaf has no "packing" state: packs allocated
 *                       and not yet shipped are the signal. A split sits where its most
 *                       advanced packs are, and its tag says how many.
 *   5. curaleaf       — sending, prescription check and awaiting lab acceptance (purchase
 *                       order sent, nothing allocated yet) sit in one lane: from the
 *                       counter they are the same wait on Curaleaf.
 *
 * The default is `curaleaf`: a live order with no other signal is paid and sitting with
 * the supplier, which is exactly what that lane means.
 */
export function orderBoardLane(record: OrderLaneInput): OrderBoardLane {
  if (recordActionException(record)) return 'needs-action';
  if (record.stage === 'awaiting-payment') return 'awaiting-payment';
  const remainderAwaitingSupplier = orderHasPartialCollection(record.order)
    && !orderHasUncollectedReceivedPacks(record.order);
  if (!remainderAwaitingSupplier && (record.stage === 'ready' || record.stage === 'delivered')) {
    return 'ready';
  }
  // On the road. A split with any pack in transit counts, even after part of it was
  // collected: the next thing to happen is a parcel arriving.
  if (record.stage === 'dispatched' || orderHasInTransitPacks(record.order)) return 'delivery';
  // Accepted by the lab and being packed: waiting for the courier.
  if (record.stage === 'curaleaf-approved' && orderWaitingToShip(record.order)) return 'delivery';
  return 'curaleaf';
}

/**
 * Sub-sections inside a lane. A lane answers "how urgent is this?"; a section answers
 * "what exactly is it?" — "Needs action" is really five different jobs, "With Curaleaf"
 * is three different waits and "Delivery" is packing or on the road. Without sections a busy lane is an undifferentiated
 * pile that a card tag has to re-explain on every single row.
 *
 * Total function: every record in a lane lands in exactly one section, so sectioning
 * can never drop a card the lane partition already placed.
 */
export interface OrderBoardSection {
  key: string;
  label: string;
  /** Display order within the lane. Actionable sections come first. */
  rank: number;
}

/*
 * Section keys are the slug of the card tag under them, so the board can hide a tag that
 * only repeats its heading ("Packing" under Waiting to be Shipped).
 */
const WAITING_TO_SHIP_SECTION: OrderBoardSection = { key: 'packing', label: 'Waiting to be Shipped', rank: 0 };
const OUT_FOR_DELIVERY_SECTION: OrderBoardSection = { key: 'shipped', label: 'Out for Delivery', rank: 1 };

const CURALEAF_SECTIONS: Partial<Record<OrderStage, OrderBoardSection>> = {
  paid: { key: 'processing', label: 'Processing', rank: 0 },
  'curaleaf-pending': { key: 'rx-check', label: 'Prescription Check', rank: 1 },
  'curaleaf-approved': { key: 'awaiting-lab', label: 'Awaiting Lab Acceptance', rank: 2 },
};

/**
 * `actionLabel` is the card's own resolved status (Refund due, Cancellation pending, Quote
 * review …). It is the natural section for the exceptions lane, where the kind of
 * follow-up is the only thing that distinguishes one card from the next.
 */
export function orderBoardSection(record: OrderLaneInput, lane: OrderBoardLane, actionLabel: string): OrderBoardSection {
  if (lane === 'needs-action') {
    // The lane is already sorted by `orderRecordPriority`, so first-seen is most urgent.
    return { key: orderBoardSlug(actionLabel), label: actionLabel, rank: 0 };
  }
  if (lane === 'curaleaf') {
    return CURALEAF_SECTIONS[record.stage] ?? { key: 'with-supplier', label: 'With Curaleaf', rank: 3 };
  }
  if (lane === 'delivery') {
    return record.stage === 'dispatched' || orderHasInTransitPacks(record.order) ? OUT_FOR_DELIVERY_SECTION : WAITING_TO_SHIP_SECTION;
  }
  const meta = ORDER_BOARD_LANES.find(entry => entry.key === lane);
  return { key: lane, label: meta?.label ?? lane, rank: 0 };
}

/** Reading order inside a lane: earliest pipeline position first. */
const LANE_STAGE_ORDER: OrderStage[] = ['awaiting-payment', 'paid', 'curaleaf-pending', 'curaleaf-approved', 'dispatched', 'delivered', 'ready'];

export function orderLaneRank(record: OrderLaneInput) {
  const rank = LANE_STAGE_ORDER.indexOf(record.stage);
  return rank === -1 ? LANE_STAGE_ORDER.length : rank;
}

/**
 * Card-facing stage copy. Lane headers may name the supplier; cards use the same
 * fulfilment language as the order record (Stock Ordered → Ready to Collect).
 */
const CARD_STAGE_LABELS: Partial<Record<OrderStage, string>> = {
  'awaiting-payment': 'Awaiting Payment',
  paid: 'Ready to Send',
  'curaleaf-pending': 'Prescription Check',
  'curaleaf-approved': 'Curaleaf Lab Acceptance',
  dispatched: 'Out for Delivery',
  delivered: 'Stock Received',
  ready: 'Ready to Collect',
  collected: 'Collected',
  rejected: 'Prescription Issue',
  archived: 'Archived',
  cancelled: 'Cancelled',
};

export function orderCardStageLabel(stage: OrderStage, fallback: string) {
  return CARD_STAGE_LABELS[stage] ?? fallback;
}

/**
 * The board's status for an order at Curaleaf's lab or on the road, in the lane's own
 * words: the card tag, and the chip on the order dialog. Null for every other stage.
 */
export function orderBoardStatusLabel(record: OrderLaneInput): string | null {
  if (record.stage === 'dispatched') return 'Out for Delivery';
  if (record.stage === 'curaleaf-approved') return orderWaitingToShip(record.order) ? 'Waiting to be Shipped' : 'Awaiting Lab Acceptance';
  return null;
}

/**
 * Card-only shortenings, applied last. A lane card gives a tag roughly 100px, and the
 * board reads as a mess when half the tags wrap to two lines. Every board label is in
 * Title Case, like the timeline steps, so the casing never switches mid-column. The
 * record dialog keeps the long form, so nothing here loses meaning.
 */
const CARD_TAG_SHORTENINGS: Record<string, string> = {
  'Prescription Check': 'Rx Check',
  'Prescription Issue': 'Rx Issue',
  'Ready to Send': 'Processing',
  'Curaleaf Lab Acceptance': 'Lab Accept',
  'Awaiting Lab Acceptance': 'Awaiting Lab',
  'Waiting to be Shipped': 'Packing',
  'Out for Delivery': 'Shipped',
  'Part Stock Received': 'Part Received',
  'Stock Received': 'Received',
  'Stock Shipped': 'Shipped',
  'Part Stock Shipped': 'Part Shipped',
  'Ready to Collect': 'Ready',
  'Reconciliation': 'Reconcile',
  'Cancelled Purchase Order': 'PO Cancelled',
};

/** Shared slug so a section key and a card tag can be compared without string luck. */
export function orderBoardSlug(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function orderCardTagLabel(label: string) {
  return CARD_TAG_SHORTENINGS[label] ?? label;
}

/**
 * One string that answers "where is this order?" for a split fulfilment, replacing the
 * old "Split 2/10" badge plus a stage-blind "Split Dispensed" pill. Counts are packs.
 */
/** "1 of 2 packs": a bare 1/2 does not say what is being counted. */
const ofPacks = (count: number, total: number) => `${count} of ${total} pack${total === 1 ? '' : 's'}`;

export function orderSplitCardLabel(record: OrderLaneInput): string | null {
  const { order, stage } = record;
  if (!orderIsSplitFulfilment(order)) return null;
  const split = orderSplitPackSnapshot(order);
  const total = split.total;

  // One idiom: "N of M packs" plus the stage those packs reached, so the count always
  // says what it counts. The transit-versus-awaiting-dispatch breakdown lives in the
  // tooltip and the record dialog.
  if (stage === 'ready' && split.atPharmacy > 0) return `${ofPacks(split.atPharmacy, total)} ready`;
  if (split.atPharmacy > 0) return `${ofPacks(split.atPharmacy, total)} received`;
  if (split.collected > 0 && split.collected < total) return `${ofPacks(split.collected, total)} collected`;
  if (split.inTransit > 0) return `${ofPacks(split.inTransit, total)} shipped`;
  if (split.dispensedAtCuraleaf > 0 && split.awaitingDispense > 0) return `${ofPacks(split.dispensedAtCuraleaf, total)} accepted`;
  return 'Split Delivery';
}

/** Long form for the card tooltip and the accessible name; the pill stays short. */
export function orderSplitCardDescription(order: PatientOrder): string | null {
  if (!orderIsSplitFulfilment(order)) return null;
  const split = orderSplitPackSnapshot(order);
  if (orderHasUncollectedReceivedPacks(order)) {
    return `${split.atPharmacy} pack(s) arrived at pharmacy · ${split.withCuraleaf + split.inTransit} still in transit or awaiting dispatch`;
  }
  if (orderHasPartialCollection(order) && !orderHasInTransitPacks(order)) {
    return 'Arrived packs collected; remainder awaiting dispatch';
  }
  if (orderHasPartialPharmacyReceipt(order) && !orderHasInTransitPacks(order)) {
    return 'First consignment checked in; remainder awaiting dispatch';
  }
  if (orderHasInTransitPacks(order)) {
    return split.withCuraleaf > 0
      ? `${split.inTransit} of ${split.total} packs in transit · ${split.withCuraleaf} awaiting dispatch`
      : `${split.inTransit} of ${split.total} packs with courier`;
  }
  if (orderHasPartialCuraleafDispense(order)) {
    return `${split.dispensedAtCuraleaf} of ${split.total} packs dispensed by Clinic · ${split.awaitingDispense} awaiting dispense`;
  }
  if (split.withCuraleaf > 0) return `${split.withCuraleaf} pack(s) awaiting dispatch after the first consignment`;
  return null;
}
