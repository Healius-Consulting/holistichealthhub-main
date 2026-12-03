import { toCsv } from '../patient-contact/contact-log.js';
import type { ExitData, ExitFileRow } from '../../repositories/ports/exit.port.js';

/**
 * The exit export (Partner Terms 6.3): the branch's patient, prescription, order and
 * payment records as CSV files, plus the prescription copies, in one ZIP that HHH
 * admin sends the pharmacy on request before the records are scrubbed.
 */

const ukTime = (iso: string | null | undefined) => (iso
  ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  : '');

const pounds = (pence: number | string | null | undefined) => (pence === null || pence === undefined || pence === '' ? '' : (Number(pence) / 100).toFixed(2));

function prescriberName(snapshot: unknown) {
  if (!snapshot || typeof snapshot !== 'object') return '';
  const value = snapshot as Record<string, unknown>;
  const name = value.name ?? value.fullName ?? value.prescriberName ?? [value.firstName, value.lastName].filter(Boolean).join(' ');
  return typeof name === 'string' ? name : '';
}

function extensionFor(file: Pick<ExitFileRow, 'contentType' | 'originalFilename'>) {
  const byType: Record<string, string> = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png', 'image/heic': '.heic', 'image/webp': '.webp' };
  if (byType[file.contentType]) return byType[file.contentType];
  const match = /\.[A-Za-z0-9]{1,5}$/.exec(file.originalFilename ?? '');
  return match ? match[0].toLowerCase() : '';
}

/** Copies are named by id, not by their upload name, which can carry the patient's name. */
export function exitFileName(file: Pick<ExitFileRow, 'id' | 'contentType' | 'originalFilename'>) {
  return `prescription-copies/${file.id}${extensionFor(file)}`;
}

export function exitCsvFiles(data: ExitData): Array<{ name: string; csv: string }> {
  const patientName = new Map(data.patients.map(patient => [patient.id, `${patient.firstName} ${patient.surname}`.trim()]));
  const orderNumber = new Map(data.orders.map(order => [order.id, order.orderNumber ?? order.id]));
  return [
    {
      name: 'patients.csv',
      csv: toCsv(
        ['Patient ID', 'First name', 'Surname', 'Date of birth', 'Email', 'Mobile', 'Address', 'Postcode', 'Status', 'Added (UK time)', 'Activated (UK time)', 'Archived (UK time)'],
        data.patients.map(row => [row.id, row.firstName, row.surname, row.dob, row.email, row.mobile, row.address, row.postcode, row.status, ukTime(row.createdAt), ukTime(row.activatedAt), ukTime(row.archivedAt)]),
      ),
    },
    {
      name: 'prescriptions.csv',
      csv: toCsv(
        ['Prescription ID', 'Patient ID', 'Patient name', 'Date of birth', 'Serial number', 'Issue date', 'Expiry date', 'Prescriber', 'Status', 'Copy', 'Added (UK time)'],
        data.prescriptions.map(row => {
          const file = row.fileId ? data.files.find(candidate => candidate.id === row.fileId) : undefined;
          return [row.id, row.patientId, row.patientNameSnapshot || patientName.get(row.patientId) || '', row.patientDobSnapshot, row.serialNumber, row.issueDate, row.expiryDate, prescriberName(row.prescriberSnapshot), row.status, file ? exitFileName(file) : '', ukTime(row.createdAt)];
        }),
      ),
    },
    {
      name: 'prescription-copies.csv',
      csv: toCsv(
        ['File in this export', 'Patient ID', 'Patient name', 'Uploaded as', 'Uploaded (UK time)'],
        data.files.map(row => [exitFileName(row), row.patientId, row.patientId ? patientName.get(row.patientId) ?? '' : '', row.originalFilename, ukTime(row.uploadedAt)]),
      ),
    },
    {
      name: 'orders.csv',
      csv: toCsv(
        ['Order', 'Order ID', 'Patient ID', 'Patient name', 'Status', 'Payment status', 'Fulfilment', 'Payment route', 'Medicines (£)', 'Dispensing fee (£)', 'Delivery (£)', 'Pharmacy delivery (£)', 'Total (£)', 'Created (UK time)', 'Paid (UK time)', 'Collected (UK time)', 'Cancelled (UK time)'],
        data.orders.map(row => [row.orderNumber, row.id, row.patientId, patientName.get(row.patientId) ?? '', row.status, row.paymentStatus, row.fulfilmentStatus, row.paymentRoute, pounds(row.medicineTotalPence), pounds(row.dispensingFeePence), pounds(row.deliveryPence), pounds(row.pharmacyDeliveryPence), pounds(row.totalPence), ukTime(row.createdAt), ukTime(row.paidAt), ukTime(row.collectedAt), ukTime(row.cancelledAt)]),
      ),
    },
    {
      name: 'order-lines.csv',
      csv: toCsv(
        ['Order', 'Prescription ID', 'Product', 'Pack', 'Quantity', 'Unit price (£)', 'Line total (£)', 'Placement'],
        data.orderLines.map(row => [orderNumber.get(row.orderId) ?? row.orderId, row.prescriptionId, row.formulaName, row.packId, String(row.quantity), pounds(row.fixedPatientPricePence), pounds(row.lineMedicineRevenuePence), row.placementState]),
      ),
    },
    {
      name: 'payments.csv',
      csv: toCsv(
        ['Payment ID', 'Order', 'Route', 'Status', 'Amount (£)', 'Worldpay reference', 'Tender', 'Pharmacy reference', 'Created (UK time)', 'Paid (UK time)'],
        data.payments.map(row => [row.id, orderNumber.get(row.orderId) ?? row.orderId, row.route, row.status, pounds(row.amountPence), row.transactionReference, row.manualTender, row.manualReference, ukTime(row.createdAt), ukTime(row.paidAt)]),
      ),
    },
    {
      name: 'refunds.csv',
      csv: toCsv(
        ['Refund ID', 'Order', 'Payment ID', 'Amount (£)', 'Reason', 'Status', 'Created (UK time)', 'Confirmed (UK time)'],
        data.refunds.map(row => [row.id, orderNumber.get(row.orderId) ?? row.orderId, row.paymentId, pounds(row.amountPence), row.cause, row.status, ukTime(row.createdAt), ukTime(row.confirmedAt)]),
      ),
    },
    {
      name: 'dispenses.csv',
      csv: toCsv(
        ['Order', 'Patient ID', 'Patient name', 'Dispensed (UK time)'],
        data.dispenses.map(row => [orderNumber.get(row.orderId) ?? row.orderId, row.patientId, patientName.get(row.patientId) ?? '', ukTime(row.dispensedAt)]),
      ),
    },
  ];
}

export function exitReadme(input: { pharmacyName: string; gphcNumber: string; generatedAt: Date; recordsDueAt: string; counts: Record<string, number>; missingCopies: number }) {
  const day = (value: Date | string) => new Date(value).toLocaleDateString('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'long', year: 'numeric' });
  const lines = [
    `Holistic Health Hub: exit export for ${input.pharmacyName} (GPhC ${input.gphcNumber})`,
    `Made ${day(input.generatedAt)}.`,
    '',
    'Your pharmacy\'s records from the Holistic Health Hub platform, as Partner Terms clause 6.3 provides.',
    `Holistic Health Hub deletes these patient records from the platform on ${day(input.recordsDueAt)}.`,
    'Keep this file securely: it holds patient and prescription details.',
    '',
    'Contents:',
    ...Object.entries(input.counts).map(([name, count]) => `  ${name}: ${count} ${count === 1 ? 'row' : 'rows'}`),
    '  prescription-copies/: the prescription copies uploaded, named by file ID (see prescription-copies.csv)',
    ...(input.missingCopies ? ['', `${input.missingCopies} prescription ${input.missingCopies === 1 ? 'copy was' : 'copies were'} listed but could not be read from storage, so ${input.missingCopies === 1 ? 'is' : 'are'} not included.`] : []),
    '',
    'Times are UK time. Amounts are in pounds.',
  ];
  return `${lines.join('\r\n')}\r\n`;
}
