import { dataConnect } from '../../bootstrap/firebase.js';
import { asUuid } from '../../domain/common/uuid.js';
import { SCRUBBED_DOB } from '../../domain/organisation/offboarding.js';
import type { ExitData, ExitRepository, OffboardedBranch, PurgeTargets, ScrubTargets } from '../ports/exit.port.js';

const ROW_LIMIT = 20_000;

const OFFBOARD_GQL = `
  mutation OffboardOrganisation($id: UUID!, $uid: String!, $reason: String, $retentionUntil: Date!) @transaction {
    organisation_update(key: { id: $id }, data: {
      status: OFFBOARDED
      intakeEnabled: false
      offboardedAt_expr: "request.time"
      offboardedByUid: $uid
      offboardReason: $reason
      recordsDeletedAt: null
      updatedAt_expr: "request.time"
    })
    prescriptionFile_updateMany(where: { organisationId: { eq: $id }, deletedAt: { isNull: true } }, data: { retentionUntil: $retentionUntil })
  }
`;

const REINSTATE_GQL = `
  mutation ReinstateOrganisation($id: UUID!) @transaction {
    organisation_update(key: { id: $id }, data: {
      status: PAUSED
      pausedReason: "Reinstated after offboarding"
      pausedAt_expr: "request.time"
      offboardedAt: null
      offboardedByUid: null
      offboardReason: null
      exitExportPath: null
      exitExportCreatedAt: null
      updatedAt_expr: "request.time"
    })
    prescriptionFile_updateMany(where: { organisationId: { eq: $id }, deletedAt: { isNull: true } }, data: { retentionUntil: null })
  }
`;

const SET_EXPORT_GQL = `
  mutation SetExitExport($id: UUID!, $path: String) {
    organisation_update(key: { id: $id }, data: { exitExportPath: $path, exitExportCreatedAt_expr: "request.time" })
  }
`;

const CLEAR_EXPORT_GQL = `
  mutation ClearExitExport($id: UUID!) {
    organisation_update(key: { id: $id }, data: { exitExportPath: null, exitExportCreatedAt: null })
  }
`;

const EXIT_DATA_GQL = `
  query ExitData($id: UUID!, $limit: Int!) {
    patients(where: { organisationId: { eq: $id } }, orderBy: { createdAt: ASC }, limit: $limit) {
      id firstName surname dob email mobile address postcode status createdAt activatedAt archivedAt
    }
    prescriptions(where: { organisationId: { eq: $id } }, orderBy: { createdAt: ASC }, limit: $limit) {
      id patientId serialNumber issueDate expiryDate status patientNameSnapshot patientDobSnapshot prescriberSnapshot fileId createdAt
    }
    prescriptionFiles(where: { organisationId: { eq: $id }, deletedAt: { isNull: true } }, orderBy: { createdAt: ASC }, limit: $limit) {
      id patientId storagePath originalFilename contentType status uploadedAt
    }
    orders(where: { organisationId: { eq: $id } }, orderBy: { createdAt: ASC }, limit: $limit) {
      id orderNumber patientId status paymentStatus fulfilmentStatus paymentRoute totalPence medicineTotalPence
      dispensingFeePence deliveryPence pharmacyDeliveryPence createdAt paidAt collectedAt cancelledAt
    }
    orderLines(where: { order: { organisationId: { eq: $id } } }, limit: $limit) {
      id orderId prescriptionId formulaName packId quantity fixedPatientPricePence lineMedicineRevenuePence placementState
    }
    payments(where: { organisationId: { eq: $id } }, orderBy: { createdAt: ASC }, limit: $limit) {
      id orderId route status amountPence transactionReference manualTender manualReference createdAt paidAt
    }
    refunds(where: { organisationId: { eq: $id } }, orderBy: { createdAt: ASC }, limit: $limit) {
      id orderId paymentId amountPence cause status createdAt confirmedAt
    }
    dispenseEvents(where: { organisationId: { eq: $id } }, orderBy: { dispensedAt: ASC }, limit: $limit) {
      id orderId patientId dispensedAt
    }
  }
`;

const LIST_OFFBOARDED_GQL = `
  query ListOffboardedOrganisations {
    organisations(where: { status: { eq: OFFBOARDED } }, limit: 500) {
      id name gphcNumber status classification archivedAt offboardedAt exitExportPath exitExportCreatedAt recordsDeletedAt exitPurgedAt
    }
  }
`;

const SCRUB_TARGETS_GQL = `
  query ExitScrubTargets($id: UUID!, $limit: Int!) {
    patients(where: { organisationId: { eq: $id } }, limit: $limit) { id }
    eligibilitySubmissions(where: { assignedOrganisationId: { eq: $id } }, limit: $limit) { id }
    prescriptionFiles(where: { organisationId: { eq: $id }, deletedAt: { isNull: true } }, limit: $limit) { storagePath }
    orders(where: { organisationId: { eq: $id } }, limit: $limit) { id quoteSnapshot }
    integrationConnections(where: { organisationId: { eq: $id }, secretResourceName: { isNull: false } }, limit: 50) { secretResourceName }
  }
`;

const SCRUB_ORDER_SNAPSHOT_GQL = `
  mutation ScrubOrderSnapshot($id: UUID!, $quoteSnapshot: Any!) {
    order_update(key: { id: $id }, data: { quoteSnapshot: $quoteSnapshot, updatedAt_expr: "request.time" })
  }
`;

const EMPTY_OUTBOX = `{ encryptedRecipient: null, toRecipients: null, ccRecipients: null, payload: $empty }`;

/**
 * Partner Terms 6.3, 60 days after exit. Every personal field the branch's patients
 * left goes; the rows stay so payments, refunds and referral fees keep their amounts.
 * The enquiries HHH sent the branch are deleted outright (nothing financial hangs off
 * them). Audit entries, the SCR access log and marketing suppressions stay.
 */
const SCRUB_BRANCH_GQL = `
  mutation ScrubExitedBranch($org: UUID!, $patientIds: [UUID!]!, $submissionIds: [UUID!]!, $empty: Any!, $dob: Date!) @transaction {
    identities: patientIdentity_deleteMany(where: { organisationId: { eq: $org } })
    conditions: patientCondition_deleteMany(where: { patientId: { in: $patientIds } })
    patients: patient_updateMany(where: { organisationId: { eq: $org } }, data: {
      firstName: "Deleted" surname: "patient" dob: $dob email: "" mobile: "" address: null postcode: ""
      sourceSubmissionId: null updatedAt_expr: "request.time"
    })
    prescriptions: prescription_updateMany(where: { organisationId: { eq: $org } }, data: {
      serialNumber: "" patientNameSnapshot: "" patientDobSnapshot: $dob prescriberSnapshot: $empty updatedAt_expr: "request.time"
    })
    serialUses: prescriptionSerialUse_updateMany(where: { organisationId: { eq: $org } }, data: {
      serialNumber: "" curaleafPrescriptionId: null updatedAt_expr: "request.time"
    })
    files: prescriptionFile_updateMany(where: { organisationId: { eq: $org } }, data: {
      originalFilename: "deleted" sha256: null status: DELETED deletedAt_expr: "request.time" updatedAt_expr: "request.time"
    })
    drafts: orderDraft_updateMany(where: { organisationId: { eq: $org } }, data: { payload: $empty updatedAt_expr: "request.time" })
    payments: payment_updateMany(where: { organisationId: { eq: $org } }, data: { providerPayload: null hostedPaymentUrl: null updatedAt_expr: "request.time" })
    refunds: refund_updateMany(where: { organisationId: { eq: $org } }, data: { verificationPayload: null })
    operations: integrationOperation_updateMany(where: { organisationId: { eq: $org } }, data: { requestPayload: null responsePayload: null updatedAt_expr: "request.time" })
    receipts: goodsReceipt_updateMany(where: { organisationId: { eq: $org } }, data: { notes: null })
    receiptLines: goodsReceiptLine_updateMany(where: { receipt: { organisationId: { eq: $org } } }, data: { notes: null })
    outboxByBranch: notificationOutbox_updateMany(where: { organisationId: { eq: $org } }, data: ${EMPTY_OUTBOX})
    outboxByPatient: notificationOutbox_updateMany(where: { patientId: { in: $patientIds } }, data: ${EMPTY_OUTBOX})
    outboxByEnquiry: notificationOutbox_updateMany(where: { eligibilitySubmissionId: { in: $submissionIds } }, data: ${EMPTY_OUTBOX})
    tasks: staffTask_deleteMany(where: { organisationId: { eq: $org } })
    prices: pharmacyPrice_deleteMany(where: { organisationId: { eq: $org } })
    contactNotes: patientContactEvent_updateMany(where: { organisationId: { eq: $org } }, data: { note: null })
    integrations: integrationConnection_updateMany(where: { organisationId: { eq: $org } }, data: {
      status: DISCONNECTED, secretResourceName: null, maskedCredential: null, leaseUntil: null, updatedAt_expr: "request.time"
    })
    enquiryConditions: eligibilityCondition_deleteMany(where: { submissionId: { in: $submissionIds } })
    enquiries: eligibilitySubmission_deleteMany(where: { id: { in: $submissionIds } })
    branch: organisation_update(key: { id: $org }, data: { recordsDeletedAt_expr: "request.time", exitExportPath: null, updatedAt_expr: "request.time" })
  }
`;

const PURGE_TARGETS_GQL = `
  query ExitPurgeTargets($id: UUID!, $gphc: String!) {
    staffUsers(where: { organisationId: { eq: $id } }, limit: 1000) { uid }
    byBranch: pharmacyOnboardingRequests(where: { organisationId: { eq: $id } }, limit: 100) { id filledFormStoragePath licenceStoragePath cbpmDeclarationPath }
    byGphc: pharmacyOnboardingRequests(where: { gphcNumber: { eq: $gphc } }, limit: 100) { id filledFormStoragePath licenceStoragePath cbpmDeclarationPath }
    partnerTermsAcceptances(where: { organisationId: { eq: $id } }, limit: 500) { signedCopyPath }
    worldpayApplications(where: { gphcNumber: { eq: $gphc } }, limit: 50) { pdfStoragePath xlsxStoragePath }
    organisation(key: { id: $id }) { exitExportPath }
    integrationConnections(where: { organisationId: { eq: $id }, secretResourceName: { isNull: false } }, limit: 50) { secretResourceName }
  }
`;

/**
 * Six years after exit. What goes: the audit trail, sessions, signed Terms, onboarding
 * requests, Worldpay applications, ClickUp records and the branch's working tables.
 * What stays: HHH's finance records (the scrubbed patients, orders, payments, refunds,
 * allocations and referral fees) and the rows they need, the branch and its staff
 * (Order.createdBy is a required staff link, so deleting staff would delete orders).
 * The branch's contact details and stored credentials are blanked; staff are
 * anonymised one by one before this runs (anonymiseStaff).
 */
const PURGE_BRANCH_GQL = `
  mutation PurgeExitedBranch($org: UUID!, $gphc: String!, $staffUids: [String!]!, $requestIds: [UUID!]!) @transaction {
    sessionsByBranch: staffSession_deleteMany(where: { organisationId: { eq: $org } })
    sessionsByStaff: staffSession_deleteMany(where: { staffUid: { in: $staffUids } })
    auditByBranch: auditLog_deleteMany(where: { organisationId: { eq: $org } })
    auditByStaff: auditLog_deleteMany(where: { actorUid: { in: $staffUids } })
    outbox: notificationOutbox_deleteMany(where: { organisationId: { eq: $org } })
    webhookEvents: integrationWebhookEvent_deleteMany(where: { organisationId: { eq: $org } })
    scrChecks: scrAccessRecord_deleteMany(where: { organisationId: { eq: $org } })
    contacts: patientContactEvent_deleteMany(where: { organisationId: { eq: $org } })
    setupTasks: setupTask_deleteMany(where: { organisationId: { eq: $org } })
    checklist: organisationChecklistItem_deleteMany(where: { organisationId: { eq: $org } })
    domains: organisationDomain_deleteMany(where: { organisationId: { eq: $org } })
    referralTokens: referralToken_deleteMany(where: { organisationId: { eq: $org } })
    staffTasks: staffTask_deleteMany(where: { organisationId: { eq: $org } })
    directory: pharmacyDirectoryProfile_deleteMany(where: { organisationId: { eq: $org } })
    termsGates: partnerTermsGate_deleteMany(where: { organisationId: { eq: $org } })
    termsPrompts: partnerTermsPrompt_deleteMany(where: { organisationId: { eq: $org } })
    termsOpensByBranch: partnerTermsDocumentOpen_deleteMany(where: { organisationId: { eq: $org } })
    termsOpensByRequest: partnerTermsDocumentOpen_deleteMany(where: { onboardingRequestId: { in: $requestIds } })
    termsByRequest: partnerTermsAcceptance_deleteMany(where: { onboardingRequestId: { in: $requestIds } })
    termsByBranch: partnerTermsAcceptance_deleteMany(where: { organisationId: { eq: $org } })
    worldpayNotes: pharmacyWorldpaySubmission_deleteMany(where: { gphcNumber: { eq: $gphc } })
    worldpayApplications: worldpayApplication_deleteMany(where: { gphcNumber: { eq: $gphc } })
    requests: pharmacyOnboardingRequest_deleteMany(where: { id: { in: $requestIds } })
    clickupOutbox: clickupOutbox_deleteMany(where: { gphcNumber: { eq: $gphc } })
    clickupCard: clickupCard_deleteMany(where: { gphcNumber: { eq: $gphc } })
    visits: pharmacyOnboardingVisit_deleteMany(where: { gphcNumber: { eq: $gphc } })
    deferrals: pharmacyOnboardingDeferral_deleteMany(where: { gphcNumber: { eq: $gphc } })
    integrations: integrationConnection_updateMany(where: { organisationId: { eq: $org } }, data: {
      status: DISCONNECTED, secretResourceName: null, maskedCredential: null, leaseUntil: null, updatedAt_expr: "request.time"
    })
    branch: organisation_update(key: { id: $org }, data: {
      superintendentName: "Removed after exit", mainContactName: null, mainContactPhone: null, mainContactEmail: null,
      pharmacyPhone: null, pharmacyEmail: null, primaryContactUid: null, offboardReason: null, pausedReason: null,
      exitExportPath: null, exitPurgedAt_expr: "request.time", updatedAt_expr: "request.time"
    })
  }
`;

/** A staff member after the six-year purge: no name, no email, cannot sign in. Email is unique, hence the uid. */
const ANONYMISE_STAFF_GQL = `
  mutation AnonymiseExitedStaff($uid: String!, $email: String!) {
    staffUser_update(key: { uid: $uid }, data: {
      email: $email, displayName: "Former staff member", status: REMOVED, disabled: true, preferences: null, updatedAt_expr: "request.time"
    })
  }
`;

/** Unique per person, never deliverable (.invalid is reserved, RFC 2606). */
export const anonymisedStaffEmail = (uid: string) => `removed-${uid.toLowerCase().replace(/[^a-z0-9-]/g, '')}@exit.invalid`;

type Path = string | null | undefined;
const paths = (...values: Path[]) => values.filter((value): value is string => Boolean(value));

export class SqlExitRepository implements ExitRepository {
  async offboard(input: { organisationId: string; uid: string; reason: string | null; retentionUntil: string }) {
    await dataConnect.executeGraphql(OFFBOARD_GQL, {
      variables: { id: asUuid(input.organisationId), uid: input.uid, reason: input.reason, retentionUntil: input.retentionUntil },
    });
  }

  async reinstate(organisationId: string) {
    await dataConnect.executeGraphql(REINSTATE_GQL, { variables: { id: asUuid(organisationId) } });
  }

  async setExitExport(organisationId: string, storagePath: string | null) {
    await dataConnect.executeGraphql(storagePath ? SET_EXPORT_GQL : CLEAR_EXPORT_GQL, {
      variables: storagePath ? { id: asUuid(organisationId), path: storagePath } : { id: asUuid(organisationId) },
    });
  }

  async loadExitData(organisationId: string): Promise<ExitData> {
    const result = await dataConnect.executeGraphql<Record<string, unknown[]>, { id: string; limit: number }>(EXIT_DATA_GQL, {
      variables: { id: asUuid(organisationId), limit: ROW_LIMIT },
    });
    const data = result.data;
    return {
      patients: (data.patients ?? []) as ExitData['patients'],
      prescriptions: (data.prescriptions ?? []) as ExitData['prescriptions'],
      files: (data.prescriptionFiles ?? []) as ExitData['files'],
      orders: (data.orders ?? []) as ExitData['orders'],
      orderLines: (data.orderLines ?? []) as ExitData['orderLines'],
      payments: (data.payments ?? []) as ExitData['payments'],
      refunds: (data.refunds ?? []) as ExitData['refunds'],
      dispenses: (data.dispenseEvents ?? []) as ExitData['dispenses'],
    };
  }

  async listOffboarded(): Promise<OffboardedBranch[]> {
    const result = await dataConnect.executeGraphql<{ organisations: OffboardedBranch[] }, Record<string, never>>(LIST_OFFBOARDED_GQL);
    return result.data.organisations ?? [];
  }

  async scrubTargets(organisationId: string): Promise<ScrubTargets> {
    const result = await dataConnect.executeGraphql<{
      patients: Array<{ id: string }>;
      eligibilitySubmissions: Array<{ id: string }>;
      prescriptionFiles: Array<{ storagePath: string }>;
      orders: Array<{ id: string; quoteSnapshot: unknown }>;
      integrationConnections: Array<{ secretResourceName: Path }>;
    }, { id: string; limit: number }>(SCRUB_TARGETS_GQL, { variables: { id: asUuid(organisationId), limit: ROW_LIMIT } });
    return {
      patientIds: result.data.patients.map(row => asUuid(row.id)),
      submissionIds: result.data.eligibilitySubmissions.map(row => asUuid(row.id)),
      filePaths: paths(...result.data.prescriptionFiles.map(row => row.storagePath)),
      orders: result.data.orders,
      secretResourceNames: [...new Set(paths(...(result.data.integrationConnections ?? []).map(row => row.secretResourceName)))],
    };
  }

  async scrubOrderSnapshot(orderId: string, quoteSnapshot: Record<string, unknown>) {
    await dataConnect.executeGraphql(SCRUB_ORDER_SNAPSHOT_GQL, { variables: { id: asUuid(orderId), quoteSnapshot } });
  }

  async scrubBranch(input: { organisationId: string; patientIds: string[]; submissionIds: string[] }) {
    const result = await dataConnect.executeGraphql<Record<string, unknown>, Record<string, unknown>>(SCRUB_BRANCH_GQL, {
      variables: {
        org: asUuid(input.organisationId),
        patientIds: input.patientIds.map(id => asUuid(id)),
        submissionIds: input.submissionIds.map(id => asUuid(id)),
        empty: {},
        dob: SCRUBBED_DOB,
      },
    });
    return counts(result.data);
  }

  async purgeTargets(organisation: { id: string; gphcNumber: string }): Promise<PurgeTargets> {
    type Request = { id: string; filledFormStoragePath: Path; licenceStoragePath: Path; cbpmDeclarationPath: Path };
    const result = await dataConnect.executeGraphql<{
      staffUsers: Array<{ uid: string }>;
      byBranch: Request[];
      byGphc: Request[];
      partnerTermsAcceptances: Array<{ signedCopyPath: Path }>;
      worldpayApplications: Array<{ pdfStoragePath: Path; xlsxStoragePath: Path }>;
      organisation: { exitExportPath: Path } | null;
      integrationConnections: Array<{ secretResourceName: Path }>;
    }, { id: string; gphc: string }>(PURGE_TARGETS_GQL, { variables: { id: asUuid(organisation.id), gphc: organisation.gphcNumber } });
    const data = result.data;
    const requests = new Map([...data.byBranch, ...data.byGphc].map(row => [asUuid(row.id), row]));
    return {
      staffUids: data.staffUsers.map(row => row.uid),
      requestIds: [...requests.keys()],
      filePaths: [...new Set(paths(
        ...[...requests.values()].flatMap(row => [row.filledFormStoragePath, row.licenceStoragePath, row.cbpmDeclarationPath]),
        ...data.partnerTermsAcceptances.map(row => row.signedCopyPath),
        ...data.worldpayApplications.flatMap(row => [row.pdfStoragePath, row.xlsxStoragePath]),
        data.organisation?.exitExportPath,
      ))],
      secretResourceNames: [...new Set(paths(...(data.integrationConnections ?? []).map(row => row.secretResourceName)))],
    };
  }

  async anonymiseStaff(uid: string) {
    await dataConnect.executeGraphql(ANONYMISE_STAFF_GQL, { variables: { uid, email: anonymisedStaffEmail(uid) } });
  }

  async purgeBranch(input: { organisationId: string; gphcNumber: string; staffUids: string[]; requestIds: string[] }) {
    const result = await dataConnect.executeGraphql<Record<string, unknown>, Record<string, unknown>>(PURGE_BRANCH_GQL, {
      variables: {
        org: asUuid(input.organisationId),
        gphc: input.gphcNumber,
        staffUids: input.staffUids,
        requestIds: input.requestIds.map(id => asUuid(id)),
      },
    });
    return counts(result.data);
  }
}

/** Mutation results as row counts; single updates (the branch) count as one. */
function counts(data: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(data)
    .map(([key, value]) => [key, typeof value === 'number' ? value : value ? 1 : 0] as const)
    .filter(([, count]) => count > 0));
}
