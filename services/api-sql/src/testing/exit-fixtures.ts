import type { ExitData } from '../repositories/ports/exit.port.js';

/** One branch's records, one of each, for the exit export and retention tests. */
export const SAMPLE_EXIT_DATA: ExitData = {
  patients: [{
    id: 'p-1', firstName: 'Jane', surname: 'Smith', dob: '1980-01-01', email: 'jane@example.com', mobile: '07700900000',
    address: '1 High Street', postcode: 'AB1 2CD', status: 'ACTIVE', createdAt: '2026-06-01T09:00:00Z', activatedAt: '2026-06-02T09:00:00Z', archivedAt: null,
  }],
  prescriptions: [{
    id: 'rx-1', patientId: 'p-1', serialNumber: 'SN123', issueDate: '2026-06-01', expiryDate: '2026-11-30', status: 'ACTIVE',
    patientNameSnapshot: 'Jane Smith', patientDobSnapshot: '1980-01-01', prescriberSnapshot: { name: 'Dr A Jones' }, fileId: 'f-1', createdAt: '2026-06-01T10:00:00Z',
  }],
  files: [{ id: 'f-1', patientId: 'p-1', storagePath: 'prescriptions/f-1', originalFilename: 'JaneSmith_rx.PDF', contentType: 'application/pdf', status: 'ACTIVE', uploadedAt: '2026-06-01T10:00:00Z' }],
  orders: [{
    id: 'o-1', orderNumber: 'HHH-1001', patientId: 'p-1', status: 'COMPLETED', paymentStatus: 'PAID', fulfilmentStatus: 'COLLECTED', paymentRoute: 'WORLDPAY',
    totalPence: 12345, medicineTotalPence: 11000, dispensingFeePence: 1000, deliveryPence: 345, pharmacyDeliveryPence: 0,
    createdAt: '2026-06-03T09:00:00Z', paidAt: '2026-06-03T09:05:00Z', collectedAt: '2026-06-05T12:00:00Z', cancelledAt: null,
  }],
  orderLines: [{ id: 'l-1', orderId: 'o-1', prescriptionId: 'rx-1', formulaName: 'Flower 20/1', packId: 'pack-10g', quantity: 1, fixedPatientPricePence: 11000, lineMedicineRevenuePence: 11000, placementState: 'PLACED' }],
  payments: [{ id: 'pay-1', orderId: 'o-1', route: 'WORLDPAY', status: 'PAID', amountPence: '12345', transactionReference: 'WP-1', manualTender: null, manualReference: null, createdAt: '2026-06-03T09:00:00Z', paidAt: '2026-06-03T09:05:00Z' }],
  refunds: [{ id: 'r-1', orderId: 'o-1', paymentId: 'pay-1', amountPence: 345, cause: 'DELIVERY_NOT_NEEDED', status: 'CONFIRMED', createdAt: '2026-06-04T09:00:00Z', confirmedAt: '2026-06-04T10:00:00Z' }],
  dispenses: [{ id: 'd-1', orderId: 'o-1', patientId: 'p-1', dispensedAt: '2026-06-05T12:00:00Z' }],
};
