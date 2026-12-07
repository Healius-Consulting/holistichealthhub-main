import type { PatientOrder } from '../context/AppContext';

export type PaymentBreakdownRow = {
  key: string;
  label: string;
  /** What the patient paid for this line. */
  paidPence: number;
  /**
   * What goes back for this line: 0 when it is not refunded, null when the refund has
   * no line split to show (an older part refund recorded as one sum).
   */
  refundPence: number | null;
};

const packs = (count: number) => `${count} pack${count === 1 ? '' : 's'}`;

/**
 * One payment covers every prescription on the order: each medicine with its packs and
 * price, then any dispensing or delivery charge. Refund keys match refundComposition.
 */
export function paymentBreakdownRows(
  order: PatientOrder,
  refund: PatientOrder['refund'] | undefined,
  nameFor: (item: { name?: string; productId: string; formulaId?: string }) => string,
): PaymentBreakdownRow[] {
  const several = order.prescriptions.length > 1;
  const rows = [
    ...order.prescriptions.flatMap((prescription, index) => prescription.items.map(item => ({
      key: `medicine:${item.productId}`,
      label: `${nameFor(item)} · ${packs(item.qty)}${several ? ` (Rx ${index + 1})` : ''}`,
      paidPence: Math.round(item.retail * item.qty * 100),
    }))),
    ...(order.dispensingFee ? [{ key: 'charge:dispensing', label: 'Dispensing charge', paidPence: Math.round(order.dispensingFee * 100) }] : []),
    ...(order.pharmacyDelivery ? [{ key: 'charge:delivery', label: 'Delivery', paidPence: Math.round(order.pharmacyDelivery * 100) }] : []),
  ];
  const paidPence = Math.round(order.payment.amount * 100);
  return rows.map(row => ({
    ...row,
    refundPence: !refund
      ? null
      : refund.lines?.length
        ? refund.lines.find(line => line.key === row.key)?.amountPence ?? 0
        : refund.amountPence >= paidPence ? row.paidPence : null,
  }));
}
