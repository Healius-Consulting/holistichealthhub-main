import assert from 'node:assert/strict';
import test from 'node:test';
import { draftCopyOfOrder, replacementLineCopy } from '../src/utils/orderDraftCopy.ts';
import type { PatientOrder, Prescription } from '../src/context/AppContext.tsx';

const rx = (overrides: Partial<Prescription>): Prescription => ({
  id: 11,
  backendId: 'rx-backend-1',
  entryMode: 'manual',
  prescriber: 'Dr A Prescriber',
  prescriberPin: '1234',
  serialNumber: 'SN-1',
  issueDate: '2026-12-01',
  expiryDate: '2026-12-29',
  serialInherited: true,
  copyFileName: 'script.pdf',
  fileId: 'file-1',
  items: [{ productId: 'p-1', name: 'Medicine One', qty: 2, cost: 40, retail: 60 }],
  placed: true,
  purchaseOrderId: 'PO-1',
  status: 'awaiting-approval',
  invoiceRef: 'INV-1',
  trackingNumber: 'TRK',
  carrier: 'DPD',
  ...overrides,
});

const source = {
  id: 5,
  backendId: 'order-backend-5',
  organisationId: 'org-1',
  patientId: 'patient-1',
  date: new Date('2026-12-01'),
  dispensingFee: 7.5,
  discount: { mode: 'amount', amount: 5 },
  pharmacyDelivery: 4,
  pharmacyDeliveryAllowed: true,
  paymentRoute: 'manual',
  payment: { status: 'cancelled', route: 'pharmacy', amount: 120, ref: 'PAY-1', sentAt: new Date(), paidAt: null, manualTender: null, manualReference: null, manualNotes: null, manualRecordedBy: null },
  prescriptions: [
    rx({}),
    rx({ id: 12, backendId: 'rx-backend-2', entryMode: 'clinic', clinicScanId: 'scan-9', curaleafPrescriptionId: 'CL-9', items: [{ productId: 'p-2', name: 'Medicine Two', qty: 1, cost: 30, retail: 45 }] }),
  ],
  cancellation: { status: 'cancelled' },
} as unknown as PatientOrder;

const blankDraft = (overrides: Partial<PatientOrder> = {}) => ({
  id: 9,
  organisationId: 'org-1',
  patientId: null,
  date: new Date('2026-12-07'),
  dispensingFee: 0,
  pharmacyDelivery: 0,
  pharmacyDeliveryAllowed: true,
  paymentRoute: 'worldpay',
  payment: { status: 'none', route: null, amount: 0, ref: null, sentAt: null, paidAt: null, manualTender: null, manualReference: null, manualNotes: null, manualRecordedBy: null },
  prescriptions: [],
  ...overrides,
}) as PatientOrder;

test('a redraft copies every prescription, medicine and charge onto a new unpaid draft', () => {
  const draft = draftCopyOfOrder(source, blankDraft(), 40);
  assert.equal(draft.id, 9);
  assert.equal(draft.patientId, 'patient-1');
  assert.equal(draft.payment.status, 'none');
  assert.equal(draft.dispensingFee, 7.5);
  assert.deepEqual(draft.discount, { mode: 'amount', amount: 5 });
  assert.equal(draft.pharmacyDelivery, 4);
  assert.equal(draft.paymentRoute, 'manual');
  assert.equal(draft.redoContext, undefined, 'nothing was placed, so this is not a replacement');
  assert.deepEqual(draft.prescriptions.map(item => item.id), [40, 41]);
  assert.deepEqual(draft.prescriptions.map(item => item.items.map(line => [line.productId, line.qty])), [[['p-1', 2]], [['p-2', 1]]]);
  assert.notEqual(draft.prescriptions[0].items[0], source.prescriptions[0].items[0], 'line items are copies');
});

test('a redraft keeps what was entered editable and drops placement, payment and barcode links', () => {
  const [manual, clinic] = draftCopyOfOrder(source, blankDraft(), 40).prescriptions;
  assert.equal(manual.serialNumber, 'SN-1');
  assert.equal(manual.issueDate, '2026-12-01');
  assert.equal(manual.prescriberPin, '1234');
  assert.equal(manual.fileId, 'file-1');
  assert.equal(manual.copyFileName, 'script.pdf');
  assert.equal(manual.serialInherited, undefined, 'the serial may be the mistake, so it is not locked');
  assert.equal(manual.backendId, undefined);
  assert.equal(manual.status, 'draft');
  assert.equal(manual.placed, false);
  assert.equal(manual.purchaseOrderId, null);
  assert.equal(manual.invoiceRef, null);
  assert.equal(clinic.entryMode, 'clinic');
  assert.equal(clinic.clinicScanId, undefined, 'the barcode is read again for the new order');
  assert.equal(clinic.curaleafPrescriptionId, undefined);
});

test('a redraft follows what the pharmacy can offer now', () => {
  const linkSource = { ...source, paymentRoute: 'worldpay' } as PatientOrder;
  assert.equal(draftCopyOfOrder(linkSource, blankDraft({ paymentRoute: 'manual' }), 1).paymentRoute, 'manual');
  assert.equal(draftCopyOfOrder(source, blankDraft({ pharmacyDeliveryAllowed: false }), 1).pharmacyDelivery, 0);
});

test('a redraft keeps the cancelled order\'s own price, so a new quote does not replace it', () => {
  const priced = {
    ...source,
    prescriptions: [rx({ items: [{ productId: 'p-1', name: 'Medicine One', qty: 1, cost: 68, retail: 95, suggestedRetail: 85 }] })],
  } as PatientOrder;
  const [line] = draftCopyOfOrder(priced, blankDraft(), 1).prescriptions[0].items;
  assert.equal(line.retail, 95);
  assert.equal(line.priceOverridden, true);
  assert.equal('suggestedRetail' in line, false, 'the new quote supplies the current RRP');
  // A line with no price yet takes its price from the quote as usual.
  const unpriced = { ...source, prescriptions: [rx({ items: [{ productId: 'p-1', name: 'Medicine One', qty: 1, cost: null, retail: 0 }] })] } as PatientOrder;
  assert.equal(draftCopyOfOrder(unpriced, blankDraft(), 1).prescriptions[0].items[0].priceOverridden, undefined);
});

test('a paid replacement starts at Curaleaf\'s suggested price, as the server charges it', () => {
  // Paid at £95 against an £85 RRP: the server prices the replacement at the quote.
  const line = replacementLineCopy({ productId: 'p-1', name: 'Medicine One', qty: 1, cost: 68, retail: 95, suggestedRetail: 85, priceOverridden: true }, true);
  assert.equal(line.retail, 85);
  assert.equal('priceOverridden' in line, false, 'the server ignores staff prices on a paid replacement');
  assert.equal('suggestedRetail' in line, false, 'the new quote supplies the current RRP');
  // With no suggested price on the source, the line keeps its price until the quote arrives.
  assert.equal(replacementLineCopy({ productId: 'p-1', qty: 1, cost: 68, retail: 95 }, true).retail, 95);
});

test('any other replacement keeps the line as it was, less the old suggested price', () => {
  const line = replacementLineCopy({ productId: 'p-1', qty: 1, cost: 68, retail: 95, suggestedRetail: 85, priceOverridden: true }, false);
  assert.deepEqual(line, { productId: 'p-1', qty: 1, cost: 68, retail: 95, priceOverridden: true });
  assert.deepEqual(replacementLineCopy({ productId: 'p-1', qty: 1, cost: 68, retail: 95 }, false), { productId: 'p-1', qty: 1, cost: 68, retail: 95 });
});
