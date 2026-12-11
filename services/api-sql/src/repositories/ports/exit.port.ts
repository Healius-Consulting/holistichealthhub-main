/**
 * Exit (Partner Terms 6.3, Release C): what offboarding, the exit export, the 60-day
 * scrub and the six-year purge read and write.
 */

export type ExitPatientRow = {
  id: string;
  firstName: string;
  surname: string;
  dob: string;
  email: string;
  mobile: string;
  address: string | null;
  postcode: string;
  status: string;
  createdAt: string;
  activatedAt: string | null;
  archivedAt: string | null;
};

export type ExitPrescriptionRow = {
  id: string;
  patientId: string;
  serialNumber: string;
  issueDate: string;
  expiryDate: string;
  status: string;
  patientNameSnapshot: string;
  patientDobSnapshot: string;
  prescriberSnapshot: unknown;
  fileId: string | null;
  createdAt: string;
};

export type ExitFileRow = {
  id: string;
  patientId: string | null;
  storagePath: string;
  originalFilename: string;
  contentType: string;
  status: string;
  uploadedAt: string | null;
};

export type ExitOrderRow = {
  id: string;
  orderNumber: string | null;
  patientId: string;
  status: string;
  paymentStatus: string;
  fulfilmentStatus: string;
  paymentRoute: string;
  totalPence: number | string;
  medicineTotalPence: number | string;
  dispensingFeePence: number | string;
  deliveryPence: number | string;
  pharmacyDeliveryPence: number | string;
  createdAt: string;
  paidAt: string | null;
  collectedAt: string | null;
  cancelledAt: string | null;
};

export type ExitOrderLineRow = {
  id: string;
  orderId: string;
  prescriptionId: string | null;
  formulaName: string | null;
  packId: string;
  quantity: number;
  fixedPatientPricePence: number | string;
  lineMedicineRevenuePence: number | string;
  placementState: string;
};

export type ExitPaymentRow = {
  id: string;
  orderId: string;
  route: string;
  status: string;
  amountPence: number | string;
  transactionReference: string | null;
  manualTender: string | null;
  manualReference: string | null;
  createdAt: string;
  paidAt: string | null;
};

export type ExitRefundRow = {
  id: string;
  orderId: string;
  paymentId: string;
  amountPence: number | string;
  cause: string;
  status: string;
  createdAt: string;
  confirmedAt: string | null;
};

export type ExitDispenseRow = { id: string; orderId: string; patientId: string; dispensedAt: string };

export type ExitData = {
  patients: ExitPatientRow[];
  prescriptions: ExitPrescriptionRow[];
  files: ExitFileRow[];
  orders: ExitOrderRow[];
  orderLines: ExitOrderLineRow[];
  payments: ExitPaymentRow[];
  refunds: ExitRefundRow[];
  dispenses: ExitDispenseRow[];
};

export type ScrubTargets = {
  patientIds: string[];
  submissionIds: string[];
  /** Copies still in storage. */
  filePaths: string[];
  orders: Array<{ id: string; quoteSnapshot: unknown }>;
  /** The branch's Curaleaf and Worldpay credentials in Secret Manager. */
  secretResourceNames: string[];
};

export type PurgeTargets = {
  staffUids: string[];
  requestIds: string[];
  /** Onboarding forms, licences, CBPM declarations, signed Terms, Worldpay files and the exit ZIP. */
  filePaths: string[];
  /** Credentials still in Secret Manager: only a branch scrubbed before the scrub deleted them. */
  secretResourceNames: string[];
};

export type OffboardedBranch = {
  id: string;
  name: string;
  gphcNumber: string;
  status: 'OFFBOARDED';
  classification: 'STANDARD' | 'TRAINING' | 'ALLOCATION_HOLDING';
  archivedAt: string | null;
  offboardedAt: string | null;
  exitExportPath: string | null;
  exitExportCreatedAt: string | null;
  recordsDeletedAt: string | null;
  exitPurgedAt: string | null;
};

export interface ExitRepository {
  offboard(input: { organisationId: string; uid: string; reason: string | null; retentionUntil: string }): Promise<void>;
  /** Back to suspended (PAUSED); the exit fields are cleared. */
  reinstate(organisationId: string): Promise<void>;
  setExitExport(organisationId: string, storagePath: string | null): Promise<void>;
  loadExitData(organisationId: string): Promise<ExitData>;
  listOffboarded(): Promise<OffboardedBranch[]>;
  scrubTargets(organisationId: string): Promise<ScrubTargets>;
  scrubOrderSnapshot(orderId: string, quoteSnapshot: Record<string, unknown>): Promise<void>;
  /** One transaction: personal fields blanked, enquiries deleted, integrations disconnected, recordsDeletedAt set. */
  scrubBranch(input: { organisationId: string; patientIds: string[]; submissionIds: string[] }): Promise<Record<string, number>>;
  purgeTargets(organisation: { id: string; gphcNumber: string }): Promise<PurgeTargets>;
  /** Blanks one staff member's name and email and disables them. The row stays: orders point at it. */
  anonymiseStaff(uid: string): Promise<void>;
  /**
   * One transaction: the audit trail, signed documents, onboarding papers and working
   * tables go; the branch's contact details and credentials are blanked; exitPurgedAt
   * is set. Orders, payments, refunds and referral fees stay.
   */
  purgeBranch(input: { organisationId: string; gphcNumber: string; staffUids: string[]; requestIds: string[] }): Promise<Record<string, number>>;
}
