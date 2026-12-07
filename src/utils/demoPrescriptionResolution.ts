import type { PatientOrder, Prescription } from '../context/AppContext';
import type {
  OrderRefundState,
  PrescriptionRefundBreakdown,
  PrescriptionRefundPreview,
  PrescriptionRefundRequest,
  PrescriptionReplacementCharge,
  PrescriptionReplacementPreview,
} from '../shared/contracts';
import { prescriptionIsCancelled } from './orderStage.ts';
import { prescriptionReference } from './orderReference.ts';

/*
 * Demo mode never reaches the server, but the per-prescription refund and replace screens ask
 * the server for their numbers. These stand-ins work the same numbers out from the demo order,
 * by the server's rules, so the demo shows what a live pharmacy sees. Nothing here moves money.
 */

const pence = (pounds: number | null | undefined) => Math.round((pounds ?? 0) * 100);
const settled = (refund: Pick<OrderRefundState, 'status'>) => refund.status === 'completed';
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

function prescriptionKey(prescription: Prescription) {
  return prescription.backendId ?? String(prescription.id);
}

function paymentRefunds(order: PatientOrder) {
  return order.prescriptionRefunds ?? [];
}

type FulfilmentLine = NonNullable<Prescription['fulfilmentLines']>[number];
const shippedOn = (line: FulfilmentLine) => Math.max(line.shipped ?? 0, line.received ?? 0, line.collected ?? 0);

export function demoPrescriptionRefundPreview(order: PatientOrder, prescription: Prescription): PrescriptionRefundPreview {
  const prescriptionId = prescriptionKey(prescription);
  const refunds = paymentRefunds(order);
  const refundedLines = refunds.flatMap(refund => refund.breakdown?.medicines ?? []);
  const shared = (pick: (breakdown: PrescriptionRefundBreakdown) => number) => sum(refunds.map(refund => (refund.breakdown ? pick(refund.breakdown) : 0)));

  // Only packs Curaleaf never shipped can come back to the patient.
  const medicines = prescription.items.map(item => {
    const orderLineId = `${prescriptionId}:${item.productId}`;
    const shipped = prescription.fulfilmentLines?.find(line => line.productId === item.productId)?.shipped ?? 0;
    const alreadyRefunded = sum(refundedLines.filter(line => line.orderLineId === orderLineId).map(line => line.quantity));
    return {
      orderLineId,
      label: item.name,
      quantity: Math.max(0, item.qty - shipped - alreadyRefunded),
      unitPricePence: pence(item.retail),
    };
  });

  const dispensingPence = pence(order.dispensingFee);
  const deliveryPence = pence(order.pharmacyDelivery);
  const completedPence = sum(refunds.filter(settled).map(refund => refund.amountPence));
  const reservedPence = sum(refunds.filter(refund => !settled(refund)).map(refund => refund.amountPence));
  // A replacement already took its share of the payment with it.
  const carriedOutPence = sum((order.prescriptionReplacements ?? []).map(row => row.amountPence));

  return {
    prescriptionId,
    paymentId: order.payment.ref ?? `demo-payment-${order.id}`,
    previewVersion: `demo-${refunds.length}`,
    medicines,
    dispensing: { originalPence: dispensingPence, remainingPence: Math.max(0, dispensingPence - shared(breakdown => breakdown.dispensingFeePence)) },
    delivery: { originalPence: deliveryPence, remainingPence: Math.max(0, deliveryPence - shared(breakdown => breakdown.deliveryFeePence)) },
    availablePence: Math.max(0, pence(order.payment.amount) - completedPence - reservedPence - carriedOutPence),
    reservedPence,
    completedPence,
    pendingRefundId: refunds.find(refund => !settled(refund))?.id ?? null,
    history: refunds.map(refund => ({
      id: refund.id,
      prescriptionId: refund.prescriptionId,
      status: refund.status,
      amountPence: refund.amountPence,
      breakdown: refund.breakdown ?? { version: 1, prescriptionId: refund.prescriptionId ?? '', medicines: [], dispensingFeePence: 0, deliveryFeePence: 0, requestHash: '' },
      externalReference: refund.externalReference ?? null,
    })),
  };
}

/** The refund the server would reserve for this request, awaiting the till reference. */
export function demoPrescriptionRefund(
  order: PatientOrder,
  prescription: Prescription,
  preview: PrescriptionRefundPreview,
  input: PrescriptionRefundRequest,
  now = new Date(),
): OrderRefundState {
  const prescriptionId = prescriptionKey(prescription);
  const medicines = input.medicines.flatMap(request => {
    const line = preview.medicines.find(candidate => candidate.orderLineId === request.orderLineId);
    if (!line) return [];
    const quantity = Math.min(request.quantity, line.quantity);
    return [{ orderLineId: line.orderLineId, quantity, unitPricePence: line.unitPricePence, amountPence: quantity * line.unitPricePence, label: line.label }];
  });
  const dispensingFeePence = Math.round((preview.dispensing.originalPence * input.dispensingPercent) / 100);
  const deliveryFeePence = Math.round((preview.delivery.originalPence * input.deliveryPercent) / 100);
  return {
    id: `demo-refund-${order.id}-${input.requestId}`,
    prescriptionId,
    status: 'pending_confirmation',
    amountPence: sum(medicines.map(line => line.amountPence)) + dispensingFeePence + deliveryFeePence,
    scope: 'partial',
    method: order.payment.route === 'worldpay' ? 'worldpay_api' : 'pharmacy_manual',
    paymentReference: order.payment.ref ?? '',
    reason: 'patient_cancelled',
    resolution: 'cancel',
    requestedAt: now.toISOString(),
    breakdown: { version: 1, prescriptionId, medicines, dispensingFeePence, deliveryFeePence, requestHash: input.requestId },
  };
}

type SiblingState = PrescriptionReplacementPreview['siblings'][number]['state'];

function siblingState(order: PatientOrder, prescription: Prescription): SiblingState {
  const key = prescriptionKey(prescription);
  if (prescription.replacedByOrderId || (order.prescriptionReplacements ?? []).some(row => row.prescriptionId === key)) return 'replaced';
  if (!prescriptionIsCancelled(prescription)) return 'live';
  if (paymentRefunds(order).some(refund => refund.prescriptionId === key && settled(refund))) return 'refunded';
  return 'cancelled_open';
}

/**
 * What one cancelled prescription carries into its replacement, by the server's rule
 * (`resolvePrescriptionReplacement` in services/api-sql):
 * - only its own cancelled, unshipped medicines move, at the price the patient paid;
 * - dispensing and delivery were paid once for the order, so they stay while any other
 *   prescription is still live, and the last prescription to leave carries what is left;
 * - once anything on the order has shipped, those charges were earned and never move.
 */
export function demoPrescriptionReplacementPreview(order: PatientOrder, prescription: Prescription): PrescriptionReplacementPreview {
  const prescriptionId = prescriptionKey(prescription);
  const index = Math.max(0, order.prescriptions.findIndex(candidate => candidate.id === prescription.id));
  const refunds = paymentRefunds(order);
  const refundedLines = refunds.filter(refund => refund.prescriptionId === prescriptionId).flatMap(refund => refund.breakdown?.medicines ?? []);

  const medicines = prescription.items.flatMap(item => {
    const orderLineId = `${prescriptionId}:${item.productId}`;
    const line = prescription.fulfilmentLines?.find(candidate => candidate.productId === item.productId);
    const refunded = sum(refundedLines.filter(row => row.orderLineId === orderLineId).map(row => row.quantity));
    const quantity = Math.max(0, item.qty - (line ? shippedOn(line) : 0) - refunded);
    if (quantity === 0) return [];
    const unitPricePence = pence(item.retail);
    return [{ orderLineId, packId: item.productId, label: item.name, quantity, unitPricePence, amountPence: quantity * unitPricePence }];
  });
  const medicinePence = sum(medicines.map(line => line.amountPence));

  const siblings = order.prescriptions.flatMap((other, otherIndex) => other.id === prescription.id ? [] : [{
    prescriptionId: prescriptionKey(other),
    index: otherIndex,
    customerReference: prescriptionReference(order, otherIndex),
    state: siblingState(order, other),
  }]);
  const othersGone = siblings.every(sibling => sibling.state === 'replaced' || sibling.state === 'refunded');
  const shippedAnywhere = order.prescriptions.some(rx => (rx.fulfilmentLines ?? []).some(line => shippedOn(line) > 0));
  // Charges move once, with whichever replacement empties the order.
  const alreadyCarried = (order.prescriptionReplacements ?? []).some(row => (row.carriedChargesPence ?? 0) > 0);
  const refundedFee = (pick: (breakdown: PrescriptionRefundBreakdown) => number) => sum(refunds.map(refund => (refund.breakdown ? pick(refund.breakdown) : 0)));
  const charge = (originalPence: number, refundedPence: number): PrescriptionReplacementCharge => ({
    originalPence,
    refundedPence,
    remainingPence: alreadyCarried ? 0 : Math.max(0, originalPence - refundedPence),
    carriedPence: 0,
  });
  const charges = {
    dispensing: charge(pence(order.dispensingFee), refundedFee(breakdown => breakdown.dispensingFeePence)),
    delivery: charge(pence(order.pharmacyDelivery), refundedFee(breakdown => breakdown.deliveryFeePence)),
    supplierDelivery: charge(0, 0),
    tax: charge(0, 0),
  };
  const remainingChargesPence = sum(Object.values(charges).map(row => row.remainingPence));
  const carriesCharges = remainingChargesPence > 0 && !shippedAnywhere && othersGone;
  if (carriesCharges) for (const row of Object.values(charges)) row.carriedPence = row.remainingPence;
  const carriedChargesPence = carriesCharges ? remainingChargesPence : 0;
  const completedPence = sum(paymentRefunds(order).filter(settled).map(refund => refund.amountPence));
  const carriedOutPence = sum((order.prescriptionReplacements ?? []).map(row => row.amountPence));

  return {
    prescriptionId,
    prescriptionIndex: index,
    customerReference: prescriptionReference(order, index),
    purchaseOrderId: prescription.purchaseOrderId ?? null,
    previewVersion: `demo-${(order.prescriptionReplacements ?? []).length}-${paymentRefunds(order).length}`,
    medicines,
    medicinePence,
    charges,
    carried: { dispensingPence: charges.dispensing.carriedPence, deliveryPence: charges.delivery.carriedPence },
    carriesCharges,
    carriedChargesPence,
    transferPence: medicinePence + carriedChargesPence,
    activeAllocationPence: Math.max(0, pence(order.payment.amount) - completedPence - carriedOutPence),
    siblings,
    sourceResolvedAfter: othersGone,
  };
}
