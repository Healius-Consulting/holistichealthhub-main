import type { PatientOrder, Prescription } from '../context/AppContext';

export const refundIsSettled = (status: string) => status.toLowerCase() === 'completed';

/**
 * One prescription's share of the order's single payment: whether a refund on the payment
 * is still being confirmed, and the replacement this prescription funded, if any.
 */
export function prescriptionResolution(order: PatientOrder, prescription: Prescription) {
  const refunds = order.prescriptionRefunds ?? [];
  const replacement = (order.prescriptionReplacements ?? []).find(row => row.prescriptionId === prescription.backendId)
    ?? (prescription.replacedByOrderId ? { replacementOrderId: prescription.replacedByOrderId, amountPence: 0, carriedChargesPence: 0 } : null);
  return {
    /** A refund awaiting confirmation anywhere on the payment holds its balance. */
    paymentHeld: refunds.some(row => !refundIsSettled(row.status)),
    replacement,
  };
}
