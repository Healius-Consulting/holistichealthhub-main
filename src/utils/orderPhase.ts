import type { PatientOrder, Prescription } from '../context/AppContext';
import { quoteReviewIsOpen } from './orderBoardLanes';
import {
  orderCancellationResolution,
  orderRequiresCuraleafCancel,
  prescriptionIsCancelled,
  type OrderStage,
} from './orderStage';
import { expectedPacks, stockShippedPhase, type StockShippedPhase } from './stockShippedPhase';

/** Curaleaf cancelled the prescription or purchase order, or confirmed a cancellation the pharmacy asked for. */
export function supplierCancelledAfterCall(order: PatientOrder) {
  return order.prescriptions.some(prescription => prescription.purchaseOrderState === 'CANCELLED' || prescription.status === 'cancelled')
    || order.curaleafCancellation?.status === 'confirmed'
    || order.unresolvedReason === 'cancelled';
}

/** Where one prescription's packs are now. Every count is in packs. */
export type PhasePacks = {
  total: number;
  accepted: number;
  shipped: number;
  received: number;
  collected: number;
  /** Checked in and not handed over yet. */
  onShelf: number;
  /** Not shipped by Curaleaf yet. */
  withCuraleaf: number;
};

export type ClosedHow = 'refunded' | 'replaced' | 'split' | 'resolved' | 'cancelled';

/**
 * The phase the order dialog shows for one prescription. Each phase has one sentence
 * saying what is happening and either one task for the pharmacy or nothing to do.
 */
export type OrderPhase =
  | { kind: 'take-payment' }
  | { kind: 'payment-link' }
  | { kind: 'draft' }
  | { kind: 'place-manually' }
  | { kind: 'sending' }
  | { kind: 'curaleaf-check'; waitingOn: 'prescriber' | 'prescription'; followUpAt?: string | null; followUpOverdue?: boolean; nextCheckAt?: string | null }
  | { kind: 'curaleaf-needs-copy'; followUpAt?: string | null; followUpOverdue?: boolean }
  | { kind: 'placement-stuck'; terminal: boolean }
  | { kind: 'quote-review' }
  | { kind: 'lab'; packs: PhasePacks }
  | { kind: 'shipped'; packs: PhasePacks; parcel: StockShippedPhase }
  | { kind: 'ready'; packs: PhasePacks; parcel: StockShippedPhase | null }
  | { kind: 'collected'; packs: PhasePacks }
  | { kind: 'cancel-pending' }
  | { kind: 'replace-or-refund' }
  | { kind: 'refund-due' }
  | { kind: 'refund-checking' }
  | { kind: 'refund-reconcile' }
  | { kind: 'closed'; how: ClosedHow }
  | { kind: 'rejected' }
  | { kind: 'archived' };

export type OrderPhaseKind = OrderPhase['kind'];

export function prescriptionPhasePacks(prescription: Prescription): PhasePacks {
  const lines = prescription.fulfilmentLines ?? [];
  const total = prescription.items.reduce((sum, item) => sum + expectedPacks(prescription, item.productId, item.qty), 0);
  if (!lines.length) {
    // Older records without pack lines: the prescription status says where the whole order is.
    const at = (statuses: Prescription['status'][]) => (statuses.includes(prescription.status) ? total : 0);
    const collected = at(['collected']);
    const received = at(['received', 'partially-received', 'ready', 'collected']);
    const shipped = at(['dispatched', 'received', 'partially-received', 'ready', 'collected']);
    return {
      total,
      accepted: at(['processing', 'approved', 'dispatched', 'received', 'partially-received', 'ready', 'collected']),
      shipped,
      received,
      collected,
      onShelf: Math.max(0, received - collected),
      withCuraleaf: Math.max(0, total - shipped),
    };
  }
  const sum = (field: 'allocated' | 'shipped' | 'received' | 'collected') => lines.reduce((acc, line) => acc + (line[field] ?? 0), 0);
  const shipped = sum('shipped');
  const received = sum('received');
  const collected = sum('collected');
  return {
    total,
    accepted: Math.min(total, sum('allocated')),
    shipped,
    received,
    collected,
    onShelf: Math.max(0, received - collected),
    withCuraleaf: Math.max(0, total - shipped),
  };
}

export function orderPhase({ order, displayOrder = order, prescription, stage }: {
  /** The whole order (one payment). */
  order: PatientOrder;
  /** The selected prescription's view of the order; the whole order when it has one prescription. */
  displayOrder?: PatientOrder;
  prescription: Prescription;
  /** The selected prescription's board stage. */
  stage: OrderStage;
}): OrderPhase {
  const resolution = orderCancellationResolution(order);
  const typedResolution = order.resolution?.status ?? '';
  const affected = prescriptionIsCancelled(prescription)
    || ['cancelled', 'rejected', 'archived'].includes(stage)
    || Boolean(displayOrder.cancellation)
    || order.lifecycleStatus === 'cancelled';

  if (affected && (['REPLACED', 'REFUNDED', 'SPLIT_RESOLVED'].includes(typedResolution) || resolution === 'resolved' || resolution === 'refunded')) {
    const how: ClosedHow = typedResolution === 'REFUNDED' || resolution === 'refunded' ? 'refunded'
      : typedResolution === 'REPLACED' ? 'replaced'
        : typedResolution === 'SPLIT_RESOLVED' ? 'split'
          : order.payment.status === 'paid' || order.payment.paidAt ? 'resolved' : 'cancelled';
    return { kind: 'closed', how };
  }

  if (quoteReviewIsOpen(displayOrder) && !supplierCancelledAfterCall(displayOrder)) return { kind: 'quote-review' };

  const paidException = (order.payment.status === 'paid' || Boolean(displayOrder.refund))
    && (['rejected', 'archived', 'cancelled'].includes(stage)
      || Boolean(displayOrder.cancellation)
      || displayOrder.prescriptions.some(candidate => candidate.purchaseOrderState === 'CANCELLED' || candidate.status === 'cancelled'));
  if (paidException) {
    if (orderRequiresCuraleafCancel(displayOrder)) return { kind: 'cancel-pending' };
    const refund = displayOrder.refund;
    if (refund?.status === 'pending_confirmation') return { kind: 'refund-due' };
    if (refund?.status === 'verifying') return { kind: 'refund-checking' };
    if (refund?.status === 'reconciliation_required') return { kind: 'refund-reconcile' };
    if (refund?.status === 'completed') return { kind: 'closed', how: 'refunded' };
    return { kind: 'replace-or-refund' };
  }

  if (stage === 'rejected') return { kind: 'rejected' };
  if (stage === 'archived') return { kind: 'archived' };
  if (stage === 'cancelled' || prescriptionIsCancelled(prescription)) return { kind: 'closed', how: 'cancelled' };
  if (stage === 'awaiting-payment') return { kind: order.payment.route === 'worldpay' ? 'payment-link' : 'take-payment' };
  if (order.payment.status === 'none') return { kind: 'draft' };

  if (!prescription.purchaseOrderId) {
    if (prescription.manualPlaceRequired) return { kind: 'place-manually' };
    const placement = order.curaleafPlacement;
    if (placement && placement.stage !== 'PLACED') {
      const followUp = { followUpAt: placement.slaDueAt ?? null, followUpOverdue: Boolean(placement.slaAlert) };
      if (placement.attentionReason === 'image_reupload' || placement.stage === 'UPLOAD_CORRECTION_REQUIRED') return { kind: 'curaleaf-needs-copy', ...followUp };
      if (placement.stage === 'CORRECTION_REQUIRED' || placement.stage === 'TERMINAL') return { kind: 'placement-stuck', terminal: placement.stage === 'TERMINAL' };
      if (placement.stage === 'AWAITING_PRESCRIBER_VERIFICATION' || placement.stage === 'AWAITING_PRESCRIPTION_ACTIVATION') {
        return {
          kind: 'curaleaf-check',
          waitingOn: placement.stage === 'AWAITING_PRESCRIBER_VERIFICATION' ? 'prescriber' : 'prescription',
          ...followUp,
          nextCheckAt: placement.nextCheckAt ?? null,
        };
      }
    }
    if (prescription.placed || prescription.status === 'awaiting-approval' || prescription.curaleafPrescriptionState === 'PENDING') {
      return { kind: 'curaleaf-check', waitingOn: 'prescription' };
    }
    return { kind: 'sending' };
  }

  const packs = prescriptionPhasePacks(prescription);
  const parcel = stockShippedPhase(prescription);
  if (packs.onShelf > 0) return { kind: 'ready', packs, parcel };
  if (parcel) return { kind: 'shipped', packs, parcel };
  if (packs.total > 0 && packs.collected >= packs.total) return { kind: 'collected', packs };
  if (prescription.status === 'collected' && packs.withCuraleaf === 0) return { kind: 'collected', packs };
  return { kind: 'lab', packs };
}
