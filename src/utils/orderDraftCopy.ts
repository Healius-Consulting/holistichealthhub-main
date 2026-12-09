import type { LineItem, PatientOrder, Prescription } from '../context/AppContext';

/**
 * A medicine copied onto a replacement draft. Curaleaf's suggested price is dropped, as
 * the new quote supplies the current one. A paid replacement is charged at Curaleaf's
 * quote, never the pharmacy's own price, so it starts from that suggested price and
 * carries no staff price; any other replacement keeps the line as it was.
 */
export function replacementLineCopy(item: LineItem, paidReplacement: boolean): LineItem {
  const { suggestedRetail, priceOverridden, ...line } = item;
  if (paidReplacement) return { ...line, retail: suggestedRetail ?? line.retail };
  return priceOverridden ? { ...line, priceOverridden } : line;
}

/**
 * Cancel and redraft. The pharmacy can cancel only while an order awaits payment, and
 * the usual reason is a mistake in what was entered. Nothing has gone to Curaleaf yet,
 * so the new draft is a fresh order, not a replacement: every prescription, medicine
 * and charge comes across, and no payment, placement or barcode link does.
 *
 * The serial, dates and prescriber stay editable, because any of them may be the
 * mistake. A Clinic barcode link is not copied: the same barcode is read again from
 * the copy on file, so Curaleaf's prescription is linked to the new order only.
 */
export function draftCopyOfOrder(source: PatientOrder, draft: PatientOrder, firstRxId: number): PatientOrder {
  return {
    ...draft,
    patientId: source.patientId ?? draft.patientId,
    dispensingFee: source.dispensingFee,
    discount: source.discount ? { ...source.discount } : null,
    pharmacyDelivery: draft.pharmacyDeliveryAllowed ? source.pharmacyDelivery : 0,
    // A pharmacy that took payment in store keeps doing so; a link goes by what is connected now.
    paymentRoute: source.paymentRoute === 'manual' ? 'manual' : draft.paymentRoute,
    prescriptions: source.prescriptions.map((prescription, index) => draftCopyOfPrescription(prescription, firstRxId + index)),
  };
}

function draftCopyOfPrescription(source: Prescription, id: number): Prescription {
  return {
    id,
    entryMode: source.entryMode,
    prescriber: source.prescriber,
    prescriberId: source.prescriberId,
    prescriberPin: source.prescriberPin,
    prescriberGmcNumber: source.prescriberGmcNumber,
    prescriberGphcNumber: source.prescriberGphcNumber,
    serialNumber: source.serialNumber,
    issueDate: source.issueDate,
    expiryDate: source.expiryDate,
    copyFileName: source.fileId || source.copyFileName ? (source.copyFileName ?? 'Prescription copy on file') : null,
    fileId: source.fileId ?? null,
    deliveryAddress: source.deliveryAddress ?? null,
    // The price on the cancelled order was entered like everything else, so it is kept
    // as the pharmacy's choice: a later quote updates cost but leaves it. Curaleaf's
    // suggested price is dropped, as the new quote supplies the current one.
    items: source.items.map(({ suggestedRetail: _suggestedRetail, ...item }) => ({ ...item, ...(item.retail > 0 ? { priceOverridden: true } : {}) })),
    placed: false,
    purchaseOrderId: null,
    status: 'draft',
    invoiceRef: null,
    trackingNumber: null,
    carrier: null,
  };
}
