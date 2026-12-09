import type { PatientOrder } from '../context/AppContext';
import { discountPence } from './commercial';

export type PaymentBreakdownRow = {
  key: string;
  label: string;
  /** What the patient paid for this line; negative for the order's discount. */
  paidPence: number;
  /**
   * What goes back for this line: 0 when it is not refunded, null when the refund has
   * no line split to show (an older part refund recorded as one sum). Negative on the
   * discount row, for the discount that stays off the refund.
   */
  refundPence: number | null;
  /**
   * Curaleaf's RRP for the same packs (suggested pack price × packs), in pence. Medicine
   * rows only, and only when the order's quote gave a suggested price.
   */
  rrpPence?: number;
};

const packs = (count: number) => `${count} pack${count === 1 ? '' : 's'}`;

/**
 * One payment covers every prescription on the order: each medicine with its packs and
 * price, any discount, then any dispensing or delivery charge. Refund keys match
 * refundComposition.
 */
export function paymentBreakdownRows(
  order: PatientOrder,
  refund: PatientOrder['refund'] | undefined,
  nameFor: (item: { name?: string; productId: string; formulaId?: string }) => string,
  /** List one prescription's medicines only, when the task is about that prescription alone. */
  onlyPrescriptionId?: number,
): PaymentBreakdownRow[] {
  const several = order.prescriptions.length > 1;
  const scoped = several && onlyPrescriptionId !== undefined;
  // A refund for one prescription lists its own medicines; every other line keeps its money.
  const own = refund?.prescriptionId && refund.breakdown ? refund.breakdown : null;
  const ownMedicinePence = (prescription: PatientOrder['prescriptions'][number], item: PatientOrder['prescriptions'][number]['items'][number]) => {
    if (!own || prescription.backendId !== refund?.prescriptionId) return 0;
    // Demo lines are keyed rx:product; live lines carry the medicine's name, or its pack id.
    const matches = own.medicines.filter(line => line.orderLineId.endsWith(`:${item.productId}`) || line.label === item.name || line.label === item.productId);
    const lines = matches.length || prescription.items.length > 1 ? matches : own.medicines;
    return lines.reduce((sum, line) => sum + line.amountPence, 0);
  };
  const charges = [
    ...(order.dispensingFee ? [{ key: 'charge:dispensing', label: 'Dispensing charge', paidPence: Math.round(order.dispensingFee * 100), ownRefundPence: own?.dispensingFeePence ?? 0 }] : []),
    ...(order.pharmacyDelivery ? [{ key: 'charge:delivery', label: 'Delivery', paidPence: Math.round(order.pharmacyDelivery * 100), ownRefundPence: own?.deliveryFeePence ?? 0 }] : []),
  ];
  const medicines = order.prescriptions.flatMap((prescription, index) => (scoped && prescription.id !== onlyPrescriptionId ? [] : prescription.items).map(item => ({
    key: `medicine:${item.productId}`,
    label: `${nameFor(item)} · ${packs(item.qty)}${several && !scoped ? ` (Rx ${index + 1})` : ''}`,
    paidPence: Math.round(item.retail * item.qty * 100),
    ...(item.suggestedRetail != null && item.suggestedRetail > 0 ? { rrpPence: Math.round(item.suggestedRetail * item.qty * 100) } : {}),
    ownRefundPence: ownMedicinePence(prescription, item),
  })));
  // Dispensing and delivery are shared by the whole order. One prescription's list shows
  // them only when its own refund took a share.
  const shownCharges = scoped
    ? charges.filter(row => own && row.ownRefundPence > 0).map(row => ({ ...row, label: `${row.label}, shared` }))
    : charges;
  const paidPence = Math.round(order.payment.amount * 100);
  const withRefund = ({ ownRefundPence, ...row }: (typeof medicines)[number]): PaymentBreakdownRow => ({
    ...row,
    refundPence: !refund
      ? null
      : own
        ? ownRefundPence
        : refund.lines?.length
          ? refund.lines.find(line => line.key === row.key)?.amountPence ?? 0
          : refund.amountPence >= paidPence ? row.paidPence : null,
  });
  // The whole order's list takes off its discount, so the rows add up to the total. One
  // prescription's list leaves it out.
  const discount = scoped ? 0 : discountPence(medicines.reduce((sum, row) => sum + row.paidPence, 0), order.discount);
  // Its refund cell, negative like the paid cell, so the refund column adds up too. A full
  // refund with no line split returns what was paid, which is after the discount. A split
  // refund shows a 'discount' line when it has one. Refunds do not yet take a share of the
  // discount back (neither the server's refund route nor refundComposition passes it in),
  // so a split refund normally has none and the cell shows "–".
  const discountRefund = (): number | null => {
    if (!refund || own) return null;
    if (refund.lines?.length) {
      const line = refund.lines.find(candidate => candidate.key === 'discount');
      return line ? -line.amountPence : null;
    }
    return refund.amountPence >= paidPence ? -discount : null;
  };
  return [
    ...medicines.map(withRefund),
    ...(discount > 0 ? [{ key: 'discount', label: 'Discount', paidPence: -discount, refundPence: discountRefund() }] : []),
    ...shownCharges.map(withRefund),
  ];
}
