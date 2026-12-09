import { createPrescriptionRefundRouter } from './prescription-refund.router.js';
import { createPrescriptionReplacementRouter } from './prescription-replacement.router.js';
import { resolvePrescriptionReplacement, stampPrescriptionReplacement } from '../../application/orders/prescription-replacement.js';
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { HttpError } from '../../domain/common/errors.js';
import { assertCuraleafTestPaymentAllowed } from '../../domain/organisation/curaleaf-payment-lock.js';
import { queryWorldpayPayment, submitWorldpayRefund } from '../../application/integrations/worldpay.service.js';
import { verifyWorldpayRefund } from '../../application/payments/worldpay-query.js';
import { catalogFromPortalOrderSources, resolveStaffRefund } from '../../application/payments/refund-composition.js';
import { assertCuraleafSerialAvailableForCreate, executeCuraleafOrderPlacement, fetchCuraleafQuote } from '../../application/integrations/curaleaf.service.js';
import { curaleafOwnsCancellation, curaleafRequiresSupplierCancel, stampCuraleafCancellationOnSnapshot } from '../../application/integrations/curaleaf-events.js';
import {
  curaleafCancellationBlocksPlacement,
  evaluateQuoteReview,
  readQuoteReview,
  stampQuoteReviewOnSnapshot,
  supplierOrderCancelled,
} from '../../application/orders/quote-review.js';
import {
  assertPatientEligibleForOrder,
  promotePatientAfterCuraleafPlacement,
  recordCollectedDispense,
} from '../../application/patient-finance/patient-finance.js';
import {
  applyPharmacyHandout,
  normalisedFulfilmentLines,
} from '../../application/orders/curaleaf-fulfilment.js';
import { dispatchEmailEvent } from '../../application/notifications/email-dispatch.js';
import { pharmacyEmailContext } from '../../application/notifications/email-outbox.js';
import { queueCollectionReadyEmail } from '../../application/notifications/collection-ready-email.js';
import { SqlIdentityRepository } from '../../repositories/sql/identity.sql.js';
import { SqlIntegrationRepository } from '../../repositories/sql/integration.sql.js';
import { SqlNotificationRepository } from '../../repositories/sql/notification.sql.js';
import { SqlOrganisationRepository } from '../../repositories/sql/organisation.sql.js';
import { SqlOrderRepository } from '../../repositories/sql/order.sql.js';
import { SqlOrderLineRepository } from '../../repositories/sql/order-line.sql.js';
import { SqlPharmacyPriceRepository } from '../../repositories/sql/pharmacy-price.sql.js';
import { SqlPatientFinanceRepository } from '../../repositories/sql/patient-finance.sql.js';
import { SqlPatientRepository } from '../../repositories/sql/patient.sql.js';
import { SqlPaymentRepository } from '../../repositories/sql/payment.sql.js';
import { orphanedPrescriptionFileIds, purgeOrderPrescriptionFiles, purgeUnlinkedPrescriptionFileIds } from '../../application/prescriptions/prescription-file-purge.js';
import { persistCuraleafPrescriptionIdentity } from '../../application/prescriptions/curaleaf-prescription-record.js';
import type { OrderRecord } from '../../repositories/ports/order.port.js';
import type { PrescriptionFileRecord } from '../../repositories/ports/prescription.port.js';
import { requireCsrf } from '../../security/csrf.js';
import { assertTenantScope, type TenantScope } from '../../security/request-context.js';
import { requireStaff } from '../../security/require-staff.js';
import { toPortalOrder, toPortalOrderDraft } from './pharmacy-contracts.js';
import { requirePharmacyOperationalWrites } from './require-operational-writes.js';
import {
  loadOrderChildren,
  loadOrganisationOrderChildren,
  mapPortalOrderFromSql,
} from './order-sql-overlay.js';
import { stampPackFieldsOnSnapshot } from '../../application/orders/prescription-units.js';
import { applyStaffLinePrices } from '../../domain/commercial/rules.js';
import { CURRENT_PRICING_POLICY_VERSION, authoritativeQuoteLineItems, authoritativeQuotePricing, evaluateQuoteGate, quoteCheckInput } from '../../application/orders/quote-gate.js';
import { replacementPrescriptionPolicy } from '../../application/orders/replacement-resolution.js';
import { generateOrderNumber, pharmacyDeliveryChargeAllowed, pharmacyDeliveryPermitted } from '../../application/orders/order-policy.js';
import {
  completedManualRefund,
  orderAllowsManualCancellation,
  orderMoneyWasTaken,
  pendingManualRefund,
  snapshotRefundCompleted,
  stampUnpaidManualCancellation,
  withPendingPaidRefund,
} from '../../application/orders/paid-refund.js';
import { assertSerialAvailableForCreate, serialAvailabilityHttpError } from '../../application/prescriptions/serial-availability.js';
import {
  normalizeSerialNumber,
  prescriptionFileIsUsable,
  serialClaimsFromPrescriptions,
} from '../../application/prescriptions/serial-reuse.js';
import { SqlPrescriptionRepository } from '../../repositories/sql/prescription.sql.js';
import { SqlPrescriptionSerialRepository } from '../../repositories/sql/serial-use.sql.js';
import { prescriptionCorrelationKey, prescriptionOwnershipError } from '../../application/prescriptions/order-line-ownership.js';
import { curaleafSubOrders, snapshotRxKey, snapshotRxList } from '../../application/prescriptions/snapshot-rx.js';

const UUID_LIKE = /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;

function plusDaysIso(isoDate: string, days: number) {
  const parsed = new Date(`${isoDate}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  parsed.setUTCDate(parsed.getUTCDate() + days);
  return parsed.toISOString().slice(0, 10);
}

function serialPolicyConflict(policy: {
  allowed: boolean;
  reusesSourceSerial: boolean;
  reason?: string;
  occupyingOrderId?: string;
}) {
  if (policy.allowed) return null;
  if (policy.reason === 'SERIAL_IN_USE') {
    return new HttpError(409, 'This prescription serial is already on another live order.', 'SERIAL_IN_USE', {
      occupyingOrderId: policy.occupyingOrderId,
    });
  }
  if (policy.reason === 'SERIAL_REUSE_EXPIRED') {
    return new HttpError(409, 'This prescription cannot be reused. Enter a new serial.', 'SERIAL_REUSE_EXPIRED');
  }
  if (policy.reason === 'SERIAL_BASKET_MISMATCH') {
    return new HttpError(409, 'A copied serial can only be used for the same prescribed medicines.', 'SERIAL_BASKET_MISMATCH');
  }
  if (policy.reason === 'SERIAL_REQUIRED') {
    return new HttpError(409, 'Enter the prescription serial exactly as printed.', 'SERIAL_REQUIRED');
  }
  return new HttpError(409, 'This replacement requires a new valid prescription copy.', 'REPLACEMENT_PRESCRIPTION_REQUIRED', { reason: policy.reason });
}

const uuidLikeSchema = z.string().regex(/^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i);

function refundRecord(snapshot: unknown): Record<string, any> {
  const root = snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) ? snapshot as Record<string, unknown> : {};
  return root.refund && typeof root.refund === 'object' && !Array.isArray(root.refund) ? root.refund as Record<string, unknown> : {};
}

async function paymentForManualRefund(
  paymentRepo: SqlPaymentRepository,
  order: OrderRecord,
) {
  const existing = await paymentRepo.findPaymentByOrderId(order.id, order.organisationId);
  if (existing && ['PAID', 'REFUND_REQUIRED', 'REFUNDED'].includes(existing.status)) return existing;
  const created = await paymentRepo.createPayment({
    organisationId: order.organisationId,
    orderId: order.id,
    patientId: order.patientId,
    status: 'PAID',
    amountPence: Math.max(0, Number(order.totalPence || 0)),
    currency: order.currency || 'GBP',
    route: String(order.paymentRoute || '').toUpperCase() === 'WORLDPAY' ? 'WORLDPAY' : 'MANUAL',
    receiptHash: `refund-${order.id}`,
  });
  if (!created.id) throw new HttpError(503, 'A payment record could not be stored for this refund.', 'PAYMENT_RECORD_MISSING');
  return {
    id: created.id,
    organisationId: order.organisationId,
    orderId: order.id,
    patientId: order.patientId,
    status: 'PAID' as const,
    amountPence: Math.max(0, Number(order.totalPence || 0)),
    currency: order.currency || 'GBP',
    route: String(order.paymentRoute || '').toUpperCase() === 'WORLDPAY' ? 'WORLDPAY' as const : 'MANUAL' as const,
    receiptHash: `refund-${order.id}`,
    version: 1,
    createdAt: new Date().toISOString(),
  };
}

const pharmacyDeliveryPenceSchema = z.number().int().min(0).max(1500);
const draftPayloadSchema = z.record(z.string(), z.unknown()).superRefine((payload, context) => {
  if (payload.pharmacyDeliveryPence === undefined) return;
  const parsed = pharmacyDeliveryPenceSchema.safeParse(payload.pharmacyDeliveryPence);
  if (!parsed.success) {
    context.addIssue({
      code: 'custom',
      path: ['pharmacyDeliveryPence'],
      message: 'Pharmacy Delivery must be integer pence from £0 to £15.',
    });
  }
});

const draftInputSchema = z.object({
  organisationId: z.string().optional(),
  patientId: z.union([uuidLikeSchema, z.literal(''), z.null()]).optional(),
  payload: draftPayloadSchema.default({}),
});

const createOrderInputSchema = z.object({
  organisationId: z.string().optional(),
  patientId: uuidLikeSchema,
  draftId: z.union([uuidLikeSchema, z.literal(''), z.null()]).optional(),
  lineItems: z.array(z.object({
    productId: z.string().optional(),
    packId: z.string(),
    formulaId: z.string().optional(),
    name: z.string().optional(),
    quantity: z.number().int().positive(),
    packSize: z.number().int().positive().optional(),
    unitsNeededCount: z.number().int().positive().optional(),
    unitPricePence: z.number().int().nonnegative().optional(),
    localPrescriptionId: z.string().optional(),
    wholesalePackPricePence: z.number().int().nonnegative().optional(),
  })).default([]),
  prescriptions: z.array(z.object({
    clientKey: z.string().optional(),
    hhhPrescriptionId: z.string().optional(),
    // Compatibility for order snapshots created before clientKey was explicit.
    id: z.string().optional(),
    fileId: z.string().optional(),
    clinicScanId: z.string().optional(),
    curaleafPrescriptionId: z.string().optional(),
    serialNumber: z.string().optional(),
    issueDate: z.string().optional(),
    expiryDate: z.string().optional(),
    patient: z.object({
      name: z.string(),
      dob: z.string(),
    }).optional(),
    prescriber: z.object({
      id: z.string().optional(),
      pin: z.string().optional(),
      gmcNumber: z.number().nullable().optional(),
      gphcNumber: z.string().nullable().optional(),
      name: z.string().optional(),
      initials: z.string().optional(),
    }).optional(),
    items: z.array(z.object({
      formulaId: z.string().optional(),
      unitsNeededCount: z.number().optional(),
      packId: z.string().optional(),
      quantity: z.number().int().positive().optional(),
    })).default([]),
  })).default([]),
  dispensingFeePence: z.number().int().nonnegative().default(0),
  discountPence: z.number().int().nonnegative().optional(),
  // The tick in the submit confirm: staff accept that these prices are fixed once sent.
  pricesConfirmed: z.boolean().optional(),
  pharmacyDeliveryPence: pharmacyDeliveryPenceSchema.default(0),
  medicineTotalPence: z.number().int().nonnegative().optional(),
  deliveryPence: z.number().int().nonnegative().optional(),
  taxPence: z.number().int().nonnegative().optional(),
  totalPence: z.number().int().positive().optional(),
  paymentRoute: z.enum(['manual', 'worldpay', 'MANUAL', 'WORLDPAY']).default('manual'),
  currency: z.string().default('GBP'),
  pricingQuote: z.record(z.string(), z.unknown()).optional(),
  quoteSnapshot: z.record(z.string(), z.unknown()).optional(),
  redoContext: z.object({
    originalOrderId: uuidLikeSchema,
    // Which cancelled prescription this replaces. Optional only for legacy single-prescription orders.
    originalPrescriptionId: uuidLikeSchema.optional(),
    replacementPreviewVersion: z.string().length(64).optional(),
    isPaidRedo: z.boolean(),
    requireCuraleafAuth: z.literal(true),
    priceResolution: z.enum(['absorb', 'refund_and_recharge']).optional(),
  }).nullable().optional(),
});

export function createPortalOrderRouter(): Router {
  const router = Router();
  router.use(createPrescriptionRefundRouter());
  router.use(createPrescriptionReplacementRouter());
  const orderRepo = new SqlOrderRepository();
  const orderLineRepo = new SqlOrderLineRepository();
  const paymentRepo = new SqlPaymentRepository();
  const integrationRepo = new SqlIntegrationRepository();
  const identityRepo = new SqlIdentityRepository();
  const notificationRepo = new SqlNotificationRepository();
  const organisationRepo = new SqlOrganisationRepository();
  const patientRepo = new SqlPatientRepository();
  const patientFinanceRepo = new SqlPatientFinanceRepository();
  const prescriptionRepo = new SqlPrescriptionRepository();
  const serialRepo = new SqlPrescriptionSerialRepository();
  const pharmacyPriceRepo = new SqlPharmacyPriceRepository();
  const patientFinanceDeps = { patientRepo, patientFinanceRepo };
  // A prescription copy removed because of something staff did is audited. An audit
  // failure never stops the removal.
  const auditPurgedPrescriptionFiles = (scope: TenantScope, link: { orderId?: string; draftId?: string }) => ({
    onDeleted: (file: PrescriptionFileRecord) => identityRepo.appendAudit({
      organisationId: scope.organisationId,
      actorUid: scope.uid,
      actorRole: scope.role,
      event: 'prescription_file.deleted',
      recordType: 'PrescriptionFile',
      recordId: file.id,
      requestId: scope.requestId,
      sessionHashPrefix: scope.sessionHash.slice(0, 12),
      surface: scope.surface,
      details: { filename: file.originalFilename, ...link },
    }).catch(() => undefined),
  });

  // GET /v1/portal/order-drafts - List active tenant drafts
  router.get('/portal/order-drafts', requireStaff('pharmacy'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const drafts = await orderRepo.listTenantDrafts(scope.organisationId);
      res.status(200).json(drafts.map(toPortalOrderDraft));
    } catch (error) {
      next(error);
    }
  });

  // POST /v1/portal/order-drafts - Create or save order draft
  router.post('/portal/order-drafts', requireCsrf, requireStaff('pharmacy'), requirePharmacyOperationalWrites, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const input = draftInputSchema.parse(req.body);
      const organisation = await organisationRepo.findOrganisationById(scope.organisationId);
      if (!organisation) throw new HttpError(404, 'Pharmacy record not found.', 'NOT_FOUND');
      const pharmacyDeliveryPence = Number(input.payload.pharmacyDeliveryPence ?? 0);
      if (!pharmacyDeliveryChargeAllowed(pharmacyDeliveryPence, organisation.pharmacyDeliveryEnabled)) {
        throw new HttpError(409, 'Pharmacy Delivery is not enabled for new drafts.', 'PHARMACY_DELIVERY_NOT_ALLOWED');
      }

      if (input.patientId) {
        const patient = await patientRepo.findPatientById(scope.organisationId, input.patientId);
        assertPatientEligibleForOrder(patient);
      }

      const result = await orderRepo.createDraft({
        organisationId: scope.organisationId,
        patientId: input.patientId || null,
        payload: input.payload,
        pharmacyDeliveryEnabledAtCreation: organisation.pharmacyDeliveryEnabled,
        createdByUid: scope.uid,
      });

      res.status(201).json({ id: result.id, status: 'draft_created' });
    } catch (error) {
      next(error);
    }
  });

  // GET /v1/portal/order-drafts/:id - Get order draft
  router.get('/portal/order-drafts/:id', requireStaff('pharmacy'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const draftId = String(req.params.id || '');
      const draft = await orderRepo.findDraftById(draftId, scope.organisationId);

      if (!draft) {
        throw new HttpError(404, 'Order draft not found.', 'NOT_FOUND');
      }

      res.status(200).json(toPortalOrderDraft(draft));
    } catch (error) {
      next(error);
    }
  });

  // PATCH /v1/portal/order-drafts/:id - Update existing order draft
  router.patch('/portal/order-drafts/:id', requireCsrf, requireStaff('pharmacy'), requirePharmacyOperationalWrites, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const draftId = String(req.params.id || '');
      const input = draftInputSchema.parse(req.body);
      const draft = await orderRepo.findDraftById(draftId, scope.organisationId);
      if (!draft) throw new HttpError(404, 'Order draft not found.', 'NOT_FOUND');
      const pharmacyDeliveryPence = Number(input.payload.pharmacyDeliveryPence ?? 0);
      if (!pharmacyDeliveryChargeAllowed(pharmacyDeliveryPence, draft.pharmacyDeliveryEnabledAtCreation)) {
        throw new HttpError(409, 'Pharmacy Delivery was not enabled when this draft was created.', 'PHARMACY_DELIVERY_NOT_ALLOWED');
      }

      const updated = await orderRepo.updateDraft({
        id: draftId,
        organisationId: scope.organisationId,
        patientId: input.patientId || null,
        payload: input.payload,
      });

      if (!updated) {
        throw new HttpError(404, 'Order draft not found.', 'NOT_FOUND');
      }

      const orphanedFileIds = orphanedPrescriptionFileIds(draft.payload, input.payload);
      if (orphanedFileIds.length) {
        await purgeUnlinkedPrescriptionFileIds(scope.organisationId, orphanedFileIds, auditPurgedPrescriptionFiles(scope, { draftId })).catch(error =>
          console.warn('[Order draft] Orphaned prescription file purge failed:', {
            draftId,
            error: error instanceof Error ? error.message : 'Unknown purge error',
          }),
        );
      }

      res.status(200).json({ id: draftId, status: 'draft_updated' });
    } catch (error) {
      next(error);
    }
  });

  // DELETE /v1/portal/order-drafts/:id - Delete order draft
  router.delete('/portal/order-drafts/:id', requireCsrf, requireStaff('pharmacy'), requirePharmacyOperationalWrites, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const draftId = String(req.params.id || '');
      const draft = await orderRepo.findDraftById(draftId, scope.organisationId);
      if (!draft) {
        throw new HttpError(404, 'Order draft not found.', 'NOT_FOUND');
      }
      const deleted = await orderRepo.deleteDraft(draftId, scope.organisationId);

      if (!deleted) {
        throw new HttpError(404, 'Order draft not found.', 'NOT_FOUND');
      }

      await purgeUnlinkedPrescriptionFileIds(
        scope.organisationId,
        orphanedPrescriptionFileIds(draft.payload, {}),
        auditPurgedPrescriptionFiles(scope, { draftId }),
      ).catch(error =>
        console.warn('[Order draft] Prescription file purge failed:', {
          draftId,
          error: error instanceof Error ? error.message : 'Unknown purge error',
        }),
      );

      res.status(204).end();
    } catch (error) {
      next(error);
    }
  });

  // POST /v1/portal/orders - Promote draft or submit order
  router.post('/portal/orders', requireCsrf, requireStaff('pharmacy'), requirePharmacyOperationalWrites, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const input = createOrderInputSchema.parse(req.body);
      const ownershipError = prescriptionOwnershipError(input);
      if (ownershipError) throw new HttpError(400, ownershipError, 'PRESCRIPTION_LINE_OWNERSHIP_INVALID');
      const organisation = await organisationRepo.findOrganisationById(scope.organisationId);
      if (!organisation) throw new HttpError(404, 'Pharmacy record not found.', 'NOT_FOUND');
      const curaleafConnection = await integrationRepo.findConnection(scope.organisationId, 'CURALEAF').catch(() => null);
      assertCuraleafTestPaymentAllowed(organisation, curaleafConnection?.environment);
      const sourceDraft = input.draftId
        ? await orderRepo.findDraftById(input.draftId, scope.organisationId)
        : null;
      if (input.draftId && !sourceDraft) throw new HttpError(404, 'Order draft not found.', 'NOT_FOUND');
      const pharmacyDeliveryAllowed = pharmacyDeliveryPermitted({
        draftEnabledAtCreation: sourceDraft?.pharmacyDeliveryEnabledAtCreation,
        organisationEnabled: organisation.pharmacyDeliveryEnabled,
      });
      let pharmacyDeliveryPence = input.pharmacyDeliveryPence ?? 0;
      if (!pharmacyDeliveryChargeAllowed(pharmacyDeliveryPence, pharmacyDeliveryAllowed)) {
        throw new HttpError(409, 'Pharmacy Delivery was not enabled when this order was started.', 'PHARMACY_DELIVERY_NOT_ALLOWED');
      }

      const patient = await patientRepo.findPatientById(scope.organisationId, input.patientId);
      assertPatientEligibleForOrder(patient);

      let medicineTotalPence = 0;
      let dispensingFeePence = input.dispensingFeePence ?? 0;
      if (!input.redoContext?.isPaidRedo && dispensingFeePence > 0) {
        throw new HttpError(400, 'New orders do not include a dispensing charge.', 'DISPENSING_CHARGE_RETIRED');
      }
      let deliveryPence = 0;
      let taxPence = 0;
      let totalPence = 0;
      let authoritativeRawQuote: unknown = null;
      let liveQuoteEvaluation: ReturnType<typeof evaluateQuoteGate> | null = null;
      const redoContext = input.redoContext;
      if (redoContext?.priceResolution === 'refund_and_recharge') {
        throw new HttpError(409, 'Cancel the source order and use paid-order resolution instead of creating a new payment link.', 'REDO_REFUND_RECHARGE_REMOVED');
      }
      let paymentRoute = input.paymentRoute.toUpperCase() === 'WORLDPAY' ? 'WORLDPAY' as const : 'MANUAL' as const;
      let replacement: null | {
        source: OrderRecord;
        payment: Awaited<ReturnType<SqlPaymentRepository['findPaymentByOrderId']>> & {};
        activeAllocationId: string | null;
        activeAllocationPence: number;
        transferPence: number;
        rawQuote: unknown;
        pharmacyAdjustmentPence: number;
        reusesSourceSerial: boolean;
        prescriptionId: string;
        sourceCustomerReference: string;
        carriedChargesPence: number;
        sourceResolvedAfter: boolean;
      } = null;
      let sourceSerial: string | null = null;

      if (redoContext?.isPaidRedo) {
        const source = await orderRepo.findOrderById(redoContext.originalOrderId, scope.organisationId);
        if (!source || source.patientId !== input.patientId) {
          throw new HttpError(409, 'The paid source order could not be matched to this patient and pharmacy.', 'REPLACEMENT_SOURCE_MISMATCH');
        }
        if (source.archivedAt || String(source.resolutionStatus || '').toUpperCase() === 'RESOLVED') {
          throw new HttpError(409, 'This source order has already been resolved.', 'REPLACEMENT_SOURCE_RESOLVED');
        }
        if (!orderMoneyWasTaken(source) || snapshotRefundCompleted(source.quoteSnapshot)) {
          throw new HttpError(409, 'The source order has no transferable settled payment.', 'REPLACEMENT_PAYMENT_UNAVAILABLE');
        }
        const payment = await paymentRepo.findPaymentByOrderId(source.id, scope.organisationId);
        if (!payment || !['PAID', 'REFUND_REQUIRED'].includes(payment.status)) {
          throw new HttpError(409, 'The settled source payment could not be verified.', 'REPLACEMENT_PAYMENT_UNAVAILABLE');
        }

        // The replacement belongs to one cancelled prescription. Its medicines,
        // supplier state and carry-over are resolved against that prescription
        // alone; the sibling prescriptions keep their own payment share.
        const [allSourceLines, sourceRefunds, sourceAllocations] = await Promise.all([
          orderLineRepo.listByOrderId(source.id),
          paymentRepo.listRefundsByOrderId(source.id, scope.organisationId),
          paymentRepo.listPaymentAllocations(payment.id, scope.organisationId),
        ]);
        const resolved = resolvePrescriptionReplacement({
          order: source,
          payment,
          allocations: sourceAllocations,
          refunds: sourceRefunds,
          lines: allSourceLines,
          prescriptionId: redoContext.originalPrescriptionId ?? null,
        });
        if (redoContext.replacementPreviewVersion && redoContext.replacementPreviewVersion !== resolved.previewVersion) {
          throw new HttpError(409, 'The paid balance changed since this replacement was prepared. Review the refreshed carry-over.', 'REPLACEMENT_PREVIEW_STALE');
        }
        const sourcePrescription = resolved.sourceRx;
        const sourceLines = resolved.sourceLines;
        sourceSerial = String(sourcePrescription.serialNumber || '') || null;
        const sourceRxItems = Array.isArray(sourcePrescription.items) ? sourcePrescription.items as Array<Record<string, unknown>> : [];
        const replacementRx = (input.prescriptions[0] ?? {}) as {
          serialNumber?: string;
          fileId?: string;
          issueDate?: string;
          items?: Array<{ packId?: string; formulaId?: string; quantity?: number; unitsNeededCount?: number }>;
        };
        const replacementSerial = normalizeSerialNumber(replacementRx.serialNumber);
        const liveSerial = replacementSerial ? await serialRepo.findLive(scope.organisationId, replacementSerial) : null;
        const replacementFile = replacementRx.fileId
          ? await prescriptionRepo.findFileById(String(replacementRx.fileId), scope.organisationId)
          : null;
        const prescriptionPolicy = replacementPrescriptionPolicy({
          sourceSerial: String(sourcePrescription.serialNumber || ''),
          sourceIssueDate: String(sourcePrescription.issueDate || ''),
          sourceOrderId: source.id,
          sourcePatientId: source.patientId,
          liveOrderId: liveSerial?.orderId,
          livePatientId: liveSerial?.patientId,
          currentPatientId: input.patientId,
          replacementSerial,
          replacementIssueDate: replacementRx.issueDate,
          replacementHasUsableFile: prescriptionFileIsUsable(replacementFile),
          sourceLines: (sourceRxItems.length ? sourceRxItems : sourceLines).map(line => ({
            packId: String((line as { packId?: string }).packId || ''),
            formulaId: String((line as { formulaId?: string }).formulaId || ''),
            quantity: Number((line as { quantity?: number }).quantity || 0),
            unitsNeededCount: Number((line as { unitsNeededCount?: number }).unitsNeededCount || 0),
          })),
          replacementLines: (replacementRx.items?.length ? replacementRx.items : input.lineItems).map(line => ({
            packId: String((line as { packId?: string }).packId || ''),
            formulaId: String((line as { formulaId?: string }).formulaId || ''),
            quantity: Number((line as { quantity?: number }).quantity || 0),
            unitsNeededCount: Number((line as { unitsNeededCount?: number }).unitsNeededCount || 0),
          })),
        });
        if (!prescriptionPolicy.allowed) {
          throw serialPolicyConflict(prescriptionPolicy);
        }
        // A replacement charges only what the source still carries, never the
        // draft's own dispensing and delivery: those were paid once for the order.
        dispensingFeePence = resolved.charges.dispensing.carriedPence;
        pharmacyDeliveryPence = resolved.charges.delivery.carriedPence;
        const { transferPence, activeAllocation, activeAllocationPence } = resolved;

        const connection = await integrationRepo.findConnection(scope.organisationId, 'CURALEAF').catch(() => null);
        if (!connection?.secretResourceName) throw new HttpError(409, 'A live Curaleaf quote is required for this replacement.', 'QUOTE_UNAVAILABLE');
        const basket = input.lineItems.map(line => ({ packId: line.packId, quantity: line.quantity }));
        const rawQuote = await fetchCuraleafQuote(connection, basket);
        const evaluated = evaluateQuoteGate({ rawQuote, basket, dispensingFeePence, pharmacyDeliveryPence });
        if (evaluated.status === 'OUT_OF_STOCK') throw new HttpError(409, 'The replacement contains an out-of-stock item. Recheck later or refund the unresolved value.', 'QUOTE_OUT_OF_STOCK');
        if (evaluated.status !== 'MATCHED') throw new HttpError(409, 'The replacement quote requires reconciliation.', 'QUOTE_RECONCILIATION_REQUIRED');
        authoritativeRawQuote = rawQuote;
        liveQuoteEvaluation = evaluated;
        ({ medicineTotalPence, deliveryPence, taxPence, totalPence } = authoritativeQuotePricing(evaluated));
        const pharmacyAdjustmentPence = totalPence - transferPence;
        if (pharmacyAdjustmentPence !== 0 && redoContext.priceResolution !== 'absorb') {
          throw new HttpError(409, 'Record that the pharmacy will absorb the replacement difference before committing.', 'REPLACEMENT_ABSORB_REQUIRED', { pharmacyAdjustmentPence });
        }
        paymentRoute = payment.route;
        replacement = {
          source,
          payment,
          activeAllocationId: activeAllocation?.id ?? null,
          activeAllocationPence,
          transferPence,
          rawQuote,
          pharmacyAdjustmentPence,
          reusesSourceSerial: prescriptionPolicy.reusesSourceSerial,
          prescriptionId: resolved.prescriptionId,
          sourceCustomerReference: resolved.customerReference,
          carriedChargesPence: resolved.carriedChargesPence,
          sourceResolvedAfter: resolved.sourceResolvedAfter,
        };
      }

      if (!liveQuoteEvaluation) {
        const connection = await integrationRepo.findConnection(scope.organisationId, 'CURALEAF').catch(() => null);
        if (!connection?.secretResourceName) throw new HttpError(409, 'A live Curaleaf quote is required before creating this order.', 'QUOTE_UNAVAILABLE');
        const basket = input.lineItems.map(line => ({ packId: line.packId, quantity: line.quantity }));
        authoritativeRawQuote = await fetchCuraleafQuote(connection, basket);
        liveQuoteEvaluation = evaluateQuoteGate({ rawQuote: authoritativeRawQuote, basket, dispensingFeePence, pharmacyDeliveryPence });
        if (liveQuoteEvaluation.status === 'OUT_OF_STOCK') {
          throw new HttpError(409, 'The order contains an out-of-stock item. Recheck the quote before payment.', 'QUOTE_OUT_OF_STOCK');
        }
        if (liveQuoteEvaluation.status !== 'MATCHED') {
          throw new HttpError(409, 'The live supplier quote does not exactly match this order basket.', 'QUOTE_RECONCILIATION_REQUIRED');
        }
        ({ medicineTotalPence, deliveryPence, taxPence, totalPence } = authoritativeQuotePricing(liveQuoteEvaluation));
      }
      const orderNumber = generateOrderNumber();

      let authoritativeLineItems = authoritativeQuoteLineItems(input.lineItems, liveQuoteEvaluation);
      let orderDiscountPence = 0;
      if (!replacement) {
        const requestedPrice = new Map(input.lineItems.map(line => [line.packId, line.unitPricePence]));
        const staffPrices = applyStaffLinePrices({
          lines: authoritativeLineItems.map(line => ({
            ...line,
            unitPricePence: requestedPrice.get(line.packId) || line.unitPricePence,
          })),
          quoteItems: liveQuoteEvaluation.quote.items,
          discountPence: input.discountPence ?? 0,
          pharmacyDeliveryPence,
        });
        if ('error' in staffPrices) throw new HttpError(400, staffPrices.error, 'LINE_PRICE_REJECTED');
        authoritativeLineItems = staffPrices.lines;
        medicineTotalPence = staffPrices.medicineTotalPence;
        totalPence = staffPrices.totalPence;
        orderDiscountPence = staffPrices.discountPence;
      }

      let quoteSnapshot = stampPackFieldsOnSnapshot({
        ...(input.quoteSnapshot ?? {}),
        prescriptions: input.prescriptions,
        lineItems: authoritativeLineItems,
        pricingQuote: authoritativeRawQuote,
        quote: authoritativeRawQuote,
        medicineTotalPence,
        orderDiscountPence,
        dispensingFeePence,
        pharmacyDeliveryPence,
        deliveryPence,
        taxPence,
        totalPence,
        pricingPolicyVersion: CURRENT_PRICING_POLICY_VERSION,
        ...(input.pricesConfirmed ? { priceConfirmation: { confirmedAt: new Date().toISOString(), staffUid: scope.uid } } : {}),
      }, authoritativeLineItems);
      if (replacement) {
        quoteSnapshot = {
          ...(quoteSnapshot && typeof quoteSnapshot === 'object' ? quoteSnapshot as Record<string, unknown> : {}),
          pricingQuote: replacement.rawQuote,
          quote: replacement.rawQuote,
          pharmacyContributionPence: replacement.pharmacyAdjustmentPence,
          redoContext: {
            originalOrderId: replacement.source.id,
            originalPrescriptionId: replacement.prescriptionId,
            sourceCustomerReference: replacement.sourceCustomerReference,
            transferPence: replacement.transferPence,
            carriedChargesPence: replacement.carriedChargesPence,
            isPaidRedo: true,
            requireCuraleafAuth: true,
            priceResolution: replacement.pharmacyAdjustmentPence === 0 ? 'matched' : 'absorb',
            reusesSourceSerial: replacement.reusesSourceSerial,
          },
        };
      }

      const serialConnection = await integrationRepo.findConnection(scope.organisationId, 'CURALEAF').catch(() => null);
      for (const rx of input.prescriptions) {
        const availability = await assertSerialAvailableForCreate({
          organisationId: scope.organisationId,
          clinicOwned: Boolean(rx.clinicScanId || rx.curaleafPrescriptionId),
          serialNumber: rx.serialNumber,
          issueDate: rx.issueDate,
          sourceSerial,
          sourceOrderId: replacement?.source.id ?? redoContext?.originalOrderId ?? null,
          currentPatientId: input.patientId,
          findLive: (organisationId, serialNumber) => serialRepo.findLive(organisationId, serialNumber),
          lookupCuraleaf: serialConnection?.secretResourceName
            ? serial => assertCuraleafSerialAvailableForCreate(serialConnection, serial)
            : undefined,
        });
        const conflict = serialAvailabilityHttpError(availability);
        if (conflict) throw conflict;
      }

      const result = await orderRepo.createOrder({
        organisationId: scope.organisationId,
        patientId: input.patientId,
        draftId: input.draftId || null,
        orderNumber,
        status: 'SUBMITTED',
        paymentStatus: 'PENDING',
        fulfilmentStatus: 'SUPPLIER_PENDING',
        paymentRoute,
        currency: input.currency,
        medicineTotalPence,
        dispensingFeePence,
        pharmacyDeliveryPence,
        deliveryPence,
        taxPence,
        totalPence: totalPence > 0 ? totalPence : 1,
        quoteSnapshot,
        createdByUid: scope.uid,
      });

      if (result.id) {
        const rxSqlIds = new Map<string, string>();
        const today = new Date().toISOString().slice(0, 10);
        for (const [index, rx] of input.prescriptions.entries()) {
          const localKey = prescriptionCorrelationKey(rx, index);
          const serial = normalizeSerialNumber(rx.serialNumber);
          const issueDate = String(rx.issueDate || '').slice(0, 10) || today;
          const expiryDate = String(rx.expiryDate || '').slice(0, 10) || plusDaysIso(issueDate, 28);
          const fileId = rx.fileId && UUID_LIKE.test(rx.fileId) ? rx.fileId : null;
          const pendingSupplierId = (typeof rx.curaleafPrescriptionId === 'string' && rx.curaleafPrescriptionId.trim())
            || `pending:${result.id}:${localKey}`;
          try {
            const saved = await prescriptionRepo.recordSupplierPrescription({
              organisationId: scope.organisationId,
              orderId: result.id,
              patientId: input.patientId,
              fileId,
              supplierPrescriptionId: pendingSupplierId,
              serialNumber: serial || `RX-${result.id.replace(/-/g, '').slice(0, 8)}-${index}`,
              issueDate,
              expiryDate,
              status: 'PENDING_PLACEMENT',
              patientNameSnapshot: rx.patient?.name?.trim() || 'Unknown patient',
              patientDobSnapshot: (rx.patient?.dob || '').slice(0, 10) || '1900-01-01',
              prescriberSnapshot: rx.prescriber ?? {},
              placementState: 'PENDING_PLACEMENT',
            });
            rxSqlIds.set(localKey, saved.id);
          } catch (error) {
            console.error('[Order create] Prescription row failed:', error);
            await orderRepo.updateOrderStatus({
              id: result.id,
              organisationId: scope.organisationId,
              status: 'EXCEPTION',
              paymentStatus: 'FAILED',
              fulfilmentStatus: 'EXCEPTION',
            }).catch(statusError => console.error('[Order create] Failed to quarantine partial order:', statusError));
            throw new HttpError(500, 'The prescription records could not be saved. No payment was requested.', 'PRESCRIPTION_RECORD_CREATE_FAILED');
          }
        }

        if (rxSqlIds.size !== input.prescriptions.length) {
          throw new HttpError(500, 'The prescription records could not be saved. No payment was requested.', 'PRESCRIPTION_RECORD_CREATE_FAILED');
        }

        quoteSnapshot = {
          ...(quoteSnapshot && typeof quoteSnapshot === 'object' ? quoteSnapshot as Record<string, unknown> : {}),
          prescriptions: input.prescriptions.map((rx, index) => ({
            ...rx,
            hhhPrescriptionId: rxSqlIds.get(prescriptionCorrelationKey(rx, index)) ?? null,
            id: undefined,
          })),
        };
        await orderRepo.updateQuoteSnapshot({
          id: result.id,
          organisationId: scope.organisationId,
          quoteSnapshot,
        });

        await orderLineRepo.replaceOrderLines(result.id, authoritativeLineItems.map(item => {
          const localKey = String(item.localPrescriptionId || '').trim();
          const onlyId = rxSqlIds.size === 1 ? [...rxSqlIds.values()][0] : null;
          return {
            orderId: result.id as string,
            packId: item.packId,
            formulaId: item.formulaId ?? null,
            formulaName: item.name ?? null,
            quantity: item.quantity,
            prescriptionId: rxSqlIds.get(localKey) ?? onlyId ?? null,
            fixedPatientPricePence: item.unitPricePence,
            wholesalePackPricePence: item.wholesalePackPricePence,
            lineMedicineRevenuePence: item.unitPricePence * item.quantity,
          };
        }));

        for (const claim of serialClaimsFromPrescriptions(input.prescriptions)) {
          try {
            await serialRepo.claim({
              organisationId: scope.organisationId,
              serialNumber: claim.serialNumber,
              issueDate: claim.issueDate,
              patientId: input.patientId,
              orderId: result.id,
              sourceOrderId: replacement?.source.id ?? redoContext?.originalOrderId ?? null,
            });
          } catch (error) {
            if (error instanceof Error && error.message === 'SERIAL_IN_USE') {
              throw new HttpError(409, 'This prescription serial is already on another live order.', 'SERIAL_IN_USE', {
                occupyingOrderId: (error as { occupyingOrderId?: string }).occupyingOrderId,
              });
            }
            throw error;
          }
        }

        if (replacement) {
          const basket = input.lineItems.map(line => ({ packId: line.packId, quantity: line.quantity }));
          try {
            const quoteCheck = await paymentRepo.createQuoteCheck({
              ...quoteCheckInput({
                organisationId: scope.organisationId,
                orderId: result.id,
                paymentId: replacement.payment.id,
                phase: 'REPLACEMENT',
                basket,
                rawQuote: replacement.rawQuote,
                dispensingFeePence,
                pharmacyDeliveryPence,
              }),
              status: replacement.pharmacyAdjustmentPence === 0 ? 'MATCHED' : 'ABSORBED',
              comparison: {
                reason: replacement.pharmacyAdjustmentPence === 0 ? 'replacement_matches_allocation' : 'replacement_absorbed',
                signedAdjustmentPence: replacement.pharmacyAdjustmentPence,
                sourceOrderId: replacement.source.id,
                sourcePrescriptionId: replacement.prescriptionId,
              },
              decidedByUid: scope.uid,
            });
            let sourceAllocationId = replacement.activeAllocationId;
            if (!sourceAllocationId) {
              const sourceAllocation = await paymentRepo.createPaymentAllocation({
                organisationId: scope.organisationId,
                paymentId: replacement.payment.id,
                orderId: replacement.source.id,
                amountPence: replacement.activeAllocationPence,
              });
              sourceAllocationId = sourceAllocation.id;
            }
            const moved = await paymentRepo.transferPaymentAllocation({
              allocationId: sourceAllocationId,
              organisationId: scope.organisationId,
              fromOrderId: replacement.source.id,
              toOrderId: result.id,
              amountPence: replacement.transferPence,
              sourcePrescriptionId: replacement.prescriptionId,
              carriedChargesPence: replacement.carriedChargesPence,
            });
            await orderRepo.updateQuoteSnapshot({
              id: result.id,
              organisationId: scope.organisationId,
              quoteSnapshot: {
                ...(quoteSnapshot as Record<string, unknown>),
                quoteChecks: [{
                  id: quoteCheck.id,
                  phase: quoteCheck.phase,
                  status: quoteCheck.status,
                  checkedAt: quoteCheck.createdAt,
                  basketFingerprint: quoteCheck.basketFingerprint,
                  baselineQuoteCheckId: quoteCheck.baselineQuoteCheckId,
                  patientTotalPence: Number(quoteCheck.patientTotalPence),
                  wholesaleTotalPence: Number(quoteCheck.wholesaleTotalPence),
                  shippingPence: Number(quoteCheck.shippingPence),
                  comparison: quoteCheck.comparison,
                }],
                paymentAllocation: {
                  id: moved.id,
                  paymentId: moved.paymentId,
                  sourceOrderId: replacement.source.id,
                  sourcePrescriptionId: replacement.prescriptionId,
                  carriedChargesPence: replacement.carriedChargesPence,
                  replacementOrderId: result.id,
                  amountPence: replacement.transferPence,
                  status: moved.status,
                  updatedAt: moved.updatedAt,
                },
              },
              fulfilmentStatus: 'SUPPLIER_PENDING',
            });
            await orderRepo.updateQuoteSnapshot({
              id: replacement.source.id,
              organisationId: scope.organisationId,
              quoteSnapshot: stampPrescriptionReplacement(replacement.source.quoteSnapshot, {
                prescriptionId: replacement.prescriptionId,
                replacementOrderId: result.id,
                transferPence: replacement.transferPence,
                carriedChargesPence: replacement.carriedChargesPence,
              }),
            });
            await orderRepo.linkPrescriptionReplacement({
              sourceOrderId: replacement.source.id,
              replacementOrderId: result.id,
              organisationId: scope.organisationId,
              resolveSource: replacement.sourceResolvedAfter,
            });
            await orderRepo.appendPlacementEvent({
              organisationId: scope.organisationId,
              orderId: result.id,
              toState: 'PENDING_PLACEMENT',
              reason: 'Paid allocation committed to replacement; new prescription authentication remains required.',
              externalReference: replacement.source.orderNumber || replacement.source.id,
              actorUid: scope.uid,
            });
          } catch (error) {
            await orderRepo.updateQuoteSnapshot({
              id: result.id,
              organisationId: scope.organisationId,
              quoteSnapshot: {
                ...(quoteSnapshot as Record<string, unknown>),
                resolution: {
                  status: 'RECONCILIATION_REQUIRED',
                  reason: 'replacement_commit_incomplete',
                },
              },
              fulfilmentStatus: 'EXCEPTION',
            }).catch(() => undefined);
            throw new HttpError(409, 'The replacement was saved but its paid allocation could not be committed. The source order remains unarchived for reconciliation.', 'REPLACEMENT_COMMIT_RECONCILIATION', {
              replacementOrderId: result.id,
              cause: error instanceof Error ? error.message : 'Unknown allocation error',
            });
          }
        }
      }

      // Each pack's price on this order becomes the branch's price for its next orders.
      // Replacements are charged at Curaleaf's quote, not a price the pharmacy chose, so
      // they leave it alone. The order lines above are the record of what was charged:
      // a failure here is logged and never fails the order.
      if (!replacement && !redoContext?.isPaidRedo) {
        await pharmacyPriceRepo.upsertMany(scope.organisationId, authoritativeLineItems.map(item => ({
          packId: item.packId,
          formulaId: item.formulaId ?? null,
          patientPricePence: item.unitPricePence,
        })), new Date().toISOString()).catch(error => console.error('[Order create] Pharmacy price save failed:', error));
      }

      if (input.draftId) {
        await orderRepo.deleteDraft(input.draftId, scope.organisationId).catch(() => undefined);
      }

      await dispatchEmailEvent('order.accepted', {
        notificationRepo,
        identityRepo,
        organisationRepo,
        organisationId: scope.organisationId,
        patientId: input.patientId,
        orderId: result.id,
        payload: {
          orderNumber,
          amountPence: totalPence,
          currency: input.currency,
        },
        keyParts: ['pharmacy-order-accepted', result.id, orderNumber],
      });

      res.status(201).json({
        id: result.id,
        orderNumber,
        status: replacement ? 'replacement_committed' : 'order_submitted',
        ...(replacement ? {
          paymentAllocation: {
            sourceOrderId: replacement.source.id,
            sourcePrescriptionId: replacement.prescriptionId,
            amountPence: replacement.transferPence,
            carriedChargesPence: replacement.carriedChargesPence,
            sourceResolved: replacement.sourceResolvedAfter,
          },
        } : {}),
      });
    } catch (error) {
      next(error);
    }
  });

  // GET /v1/portal/orders - List tenant orders
  router.get('/portal/orders', requireStaff('pharmacy'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const orders = await orderRepo.listTenantOrders(scope.organisationId);
      const children = await loadOrganisationOrderChildren(scope.organisationId, paymentRepo, orderLineRepo);
      res.status(200).json(orders.map(order => mapPortalOrderFromSql(order, {
        refunds: children.refundsByOrder.get(order.id) ?? [],
        lines: children.linesByOrder.get(order.id) ?? [],
        quoteChecks: children.quoteChecksByOrder.get(order.id) ?? [],
        paymentAllocations: children.paymentAllocationsByOrder.get(order.id) ?? [],
        replacementAllocations: children.replacementsBySourceOrder.get(order.id) ?? [],
      })));
    } catch (error) {
      next(error);
    }
  });

  // GET /v1/portal/pricing - the caller's own branch prices, one per pack. Never another branch's.
  router.get('/portal/pricing', requireStaff('pharmacy'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const prices = await pharmacyPriceRepo.listForBranch(scope.organisationId);
      res.status(200).json(prices.map(price => ({
        packId: price.packId,
        patientPricePence: price.patientPricePence,
        setAt: price.setAt,
      })));
    } catch (error) {
      next(error);
    }
  });

  // GET /v1/portal/orders/:id - Get tenant order details
  router.get('/portal/orders/:id', requireStaff('pharmacy'), async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const orderId = String(req.params.id || '');
      const order = await orderRepo.findOrderById(orderId, scope.organisationId);

      if (!order) {
        throw new HttpError(404, 'Order not found.', 'NOT_FOUND');
      }

      const overlay = await loadOrderChildren(order, paymentRepo, orderLineRepo);
      res.status(200).json(mapPortalOrderFromSql(order, overlay));
    } catch (error) {
      next(error);
    }
  });

  // POST /v1/portal/orders/:id/prescriptions/:prescriptionId/place - Place prescription manually
  router.post('/portal/orders/:id/prescriptions/:prescriptionId/place', requireCsrf, requireStaff('pharmacy'), requirePharmacyOperationalWrites, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const orderId = String(req.params.id || '');
      const prescriptionId = String(req.params.prescriptionId || '');

      const order = await orderRepo.findOrderById(orderId, scope.organisationId);
      if (!order) {
        throw new HttpError(404, 'Order not found.', 'NOT_FOUND');
      }

      if (order.paymentStatus !== 'PAID' && !order.paidAt) {
        throw new HttpError(409, 'Order must be paid before placing with Curaleaf.', 'ORDER_NOT_PAID');
      }
      if (curaleafCancellationBlocksPlacement(order.quoteSnapshot)) {
        throw new HttpError(409, 'This Curaleaf order was cancelled.', 'CURALEAF_ORDER_CANCELLED');
      }

      await orderRepo.updateOrderStatus({
        id: orderId,
        organisationId: scope.organisationId,
        status: 'PROCESSING',
        fulfilmentStatus: 'SUPPLIER_PENDING',
      });

      // Submit purchase order to Curaleaf API if connected (deduped — never double-submit)
      const connection = await integrationRepo.findConnection(scope.organisationId, 'CURALEAF').catch(() => null);
      let curaleafResult: any = null;
      if (connection?.secretResourceName) {
        try {
          curaleafResult = await executeCuraleafOrderPlacement(connection, order);
        } catch (curaleafErr) {
          console.warn('Curaleaf purchase order submission note:', curaleafErr);
        }
      }

      if (curaleafResult?.prescriptionId || curaleafResult?.purchaseOrder) {
        await persistCuraleafPrescriptionIdentity({
          organisationId: scope.organisationId,
          orderId,
          patientId: order.patientId,
          snapshot: order.quoteSnapshot,
          prescriptionId: curaleafResult.prescriptionId,
          prescriberId: curaleafResult.prescriberId,
          purchaseOrder: curaleafResult.purchaseOrder ?? null,
          fulfilmentStatus: curaleafResult.purchaseOrder ? 'SUPPLIER_PROCESSING' : undefined,
        });
      }

      await promotePatientAfterCuraleafPlacement(patientFinanceDeps, order, curaleafResult).catch(err =>
        console.warn('Patient activation after Curaleaf placement note:', err),
      );

      await orderRepo.appendPlacementEvent({
        organisationId: scope.organisationId,
        orderId,
        orderLineId: prescriptionId,
        fromState: 'PENDING_PLACEMENT',
        toState: 'PLACED',
        reason: curaleafResult?.skipped
          ? `Prescription already placed with Curaleaf (${curaleafResult.reason})`
          : curaleafResult?.purchaseOrder?.id
            ? 'Prescription placed with Curaleaf Laboratories'
            : 'Prescription placed manually with pharmacy dispensing',
        externalReference: curaleafResult?.purchaseOrder?.id || order.orderNumber,
        actorUid: scope.uid,
      });

      res.status(200).json({ success: true, status: 'placed_manually', curaleaf: curaleafResult });
    } catch (error) {
      next(error);
    }
  });

  router.post('/portal/orders/:id/cancellations', requireCsrf, requireStaff('pharmacy'), requirePharmacyOperationalWrites, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const orderId = String(req.params.id || '');
      const input = z.object({
        organisationId: z.string().optional(),
        reason: z.enum(['added_in_error', 'patient_request', 'other']),
        note: z.string().max(1000).optional(),
      }).parse(req.body);
      const order = await orderRepo.findOrderById(orderId, scope.organisationId);
      if (!order) throw new HttpError(404, 'Order not found.', 'NOT_FOUND');
      if (order.archivedAt || String(order.resolutionStatus || '').toUpperCase() === 'RESOLVED') {
        throw new HttpError(409, 'This order has already been resolved and cannot be cancelled again.', 'ORDER_ALREADY_RESOLVED');
      }
      if (!orderAllowsManualCancellation(order)) {
        if (orderMoneyWasTaken(order)) {
          throw new HttpError(409, 'A paid order cannot use pharmacy cancellation. Use its resolution workflow instead.', 'PAID_ORDER_REQUIRES_RESOLUTION');
        }
        throw new HttpError(409, 'This order is not available for pharmacy cancellation.', 'ORDER_CANCELLATION_NOT_AVAILABLE');
      }
      if (curaleafOwnsCancellation(order.quoteSnapshot) && !supplierOrderCancelled(order.quoteSnapshot)) {
        throw new HttpError(409, 'This order is already with Curaleaf. Cancellation is recorded when Curaleaf cancels the prescription or purchase order.', 'CURALEAF_CANCEL_REQUIRED');
      }
      const requiresCuraleafCancel = curaleafRequiresSupplierCancel(order.quoteSnapshot) && !supplierOrderCancelled(order.quoteSnapshot);
      const requestedAt = new Date().toISOString();
      const snapshot = requiresCuraleafCancel
        ? stampCuraleafCancellationOnSnapshot(order.quoteSnapshot, {
          action: 'requested',
          reason: input.reason,
          note: input.note,
          actorUid: scope.uid,
          now: requestedAt,
        })
        : stampUnpaidManualCancellation(order.quoteSnapshot, {
          reason: input.reason,
          note: input.note,
          actorUid: scope.uid,
          now: requestedAt,
        });
      const moneyTaken = orderMoneyWasTaken(order);
      const exception = requiresCuraleafCancel || moneyTaken || supplierOrderCancelled(snapshot);
      await orderRepo.updateQuoteSnapshot({
        id: orderId,
        organisationId: scope.organisationId,
        quoteSnapshot: snapshot,
        fulfilmentStatus: exception ? 'EXCEPTION' : undefined,
      });
      if (!requiresCuraleafCancel) {
        // Retire the checkout generation before the order becomes terminal. If the
        // order update then fails, the cancellation can be retried without leaving
        // a live reminder-eligible payment behind.
        await paymentRepo.cancelPendingPaymentsForOrder(orderId, scope.organisationId);
        await orderRepo.updateOrderStatus({
          id: orderId,
          organisationId: scope.organisationId,
          status: 'CANCELLED',
          paymentStatus: 'CANCELLED',
          cancelledAt: requestedAt,
        });
        await serialRepo.endLiveForOrder(scope.organisationId, orderId, 'hh_cancelled').catch(() => undefined);
      }
      const mapped = toPortalOrder({
        ...order,
        quoteSnapshot: snapshot,
        fulfilmentStatus: exception ? 'EXCEPTION' : order.fulfilmentStatus,
        status: !requiresCuraleafCancel ? 'CANCELLED' : order.status,
      } as any);
      res.status(201).json(mapped);
    } catch (error) { next(error); }
  });

  router.post('/portal/orders/:id/quote-review/resolve', requireCsrf, requireStaff('pharmacy'), requirePharmacyOperationalWrites, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const orderId = String(req.params.id || '');
      const input = z.object({
        organisationId: z.string().optional(),
        action: z.enum(['absorb', 'refresh']),
      }).parse(req.body);
      const order = await orderRepo.findOrderById(orderId, scope.organisationId);
      if (!order) throw new HttpError(404, 'Order not found.', 'NOT_FOUND');
      if (!orderMoneyWasTaken(order)) {
        throw new HttpError(409, 'Quote-review resolution is available only after payment.', 'PAYMENT_REQUIRED');
      }
      if (curaleafCancellationBlocksPlacement(order.quoteSnapshot)) {
        throw new HttpError(409, 'This Curaleaf purchase order was cancelled.', 'CURALEAF_ORDER_CANCELLED');
      }
      const connection = await integrationRepo.findConnection(scope.organisationId, 'CURALEAF').catch(() => null);
      const snapshot = (order.quoteSnapshot && typeof order.quoteSnapshot === 'object' ? order.quoteSnapshot : {}) as Record<string, any>;
      const review = readQuoteReview(snapshot);
      const now = new Date().toISOString();
      const lineItems = Array.isArray(snapshot.lineItems) ? snapshot.lineItems as Array<Record<string, unknown>> : [];
      const quoteItems = lineItems.map(item => ({
        packId: String(item.packId || item.productId || ''),
        quantity: Number(item.quantity || item.count || 1),
      })).filter(item => item.packId && item.quantity > 0);

      const persistAndMaybePlace = async (nextSnapshot: unknown, extra?: { dispensingFeePence?: number; medicineTotalPence?: number; place?: boolean }) => {
        await orderRepo.updateQuoteSnapshot({
          id: orderId,
          organisationId: scope.organisationId,
          quoteSnapshot: nextSnapshot,
          fulfilmentStatus: 'SUPPLIER_PENDING',
          dispensingFeePence: extra?.dispensingFeePence,
          medicineTotalPence: extra?.medicineTotalPence,
        });
        let placement = null;
        if (extra?.place && connection?.secretResourceName) {
          placement = await executeCuraleafOrderPlacement(connection, {
            ...order,
            quoteSnapshot: nextSnapshot,
            paymentStatus: 'PAID',
            paidAt: order.paidAt,
            status: 'PROCESSING',
          });
        }
        const latest = await orderRepo.findOrderById(orderId, scope.organisationId);
        return { order: latest, placement };
      };

      if (input.action === 'refresh') {
        if (!connection?.secretResourceName || !quoteItems.length) throw new HttpError(409, 'A live Curaleaf quote is required.', 'QUOTE_UNAVAILABLE');
        const latestQuote = await fetchCuraleafQuote(connection, quoteItems);
        const decision = evaluateQuoteReview({ snapshot, latestRaw: latestQuote, now });
        if (!decision.hold) {
          const approved = stampQuoteReviewOnSnapshot(snapshot, {
            status: 'approved',
            type: review?.type || 'supplier_cost_changed',
            fingerprint: decision.fingerprint,
            latestQuote,
            differences: [],
            patientDeltaPence: 0,
            checkedAt: now,
            approvedAt: now,
            approvedFingerprint: decision.fingerprint,
          });
          const result = await persistAndMaybePlace(approved, { place: true });
          res.status(200).json({ action: 'refresh', placed: Boolean(result.placement && 'purchaseOrder' in result.placement && result.placement.purchaseOrder), order: toPortalOrder(result.order as any) });
          return;
        }
        const held = stampQuoteReviewOnSnapshot(snapshot, decision.review);
        const result = await persistAndMaybePlace(held);
        res.status(200).json({ action: 'refresh', placed: false, order: toPortalOrder(result.order as any) });
        return;
      }

      if (!review || (review.status !== 'required' && review.status !== 'awaiting_top_up' && review.status !== 'awaiting_refund')) {
        throw new HttpError(409, 'This order is not waiting on quote review.', 'QUOTE_REVIEW_NOT_REQUIRED');
      }

      if (input.action === 'absorb') {
        if (review.type === 'out_of_stock') throw new HttpError(409, 'Out-of-stock lines cannot be absorbed.', 'STOCK_HOLD');
        const signedAdjustment = Number(review.patientDeltaPence || 0);
        const sourceCheck = review.quoteCheckId
          ? await paymentRepo.findQuoteCheckById(String(review.quoteCheckId), scope.organisationId)
          : null;
        if (sourceCheck) {
          await paymentRepo.createQuoteCheck({
            organisationId: scope.organisationId,
            orderId,
            paymentId: sourceCheck.paymentId ?? null,
            phase: 'FINAL_PLACEMENT',
            status: 'ABSORBED',
            baselineQuoteCheckId: sourceCheck.baselineQuoteCheckId ?? null,
            basketFingerprint: sourceCheck.basketFingerprint,
            quoteFingerprint: sourceCheck.quoteFingerprint,
            patientTotalPence: Number(sourceCheck.patientTotalPence),
            wholesaleTotalPence: Number(sourceCheck.wholesaleTotalPence),
            shippingPence: Number(sourceCheck.shippingPence),
            taxPence: Number(sourceCheck.taxPence),
            rawQuote: sourceCheck.rawQuote,
            comparison: { ...(sourceCheck.comparison && typeof sourceCheck.comparison === 'object' ? sourceCheck.comparison as Record<string, unknown> : {}), decision: 'ABSORB', signedAdjustmentPence: signedAdjustment },
            decidedByUid: scope.uid,
          });
        }
        const approved = stampQuoteReviewOnSnapshot({
          ...snapshot,
          pharmacyContributionPence: signedAdjustment,
        }, {
          ...review,
          status: 'approved',
          approvedAt: now,
          approvedFingerprint: review.fingerprint,
          pharmacyContributionPence: signedAdjustment,
        });
        const result = await persistAndMaybePlace(approved, { place: true });
        res.status(200).json({ action: 'absorb', order: toPortalOrder(result.order as any) });
        return;
      }

      throw new HttpError(400, 'Unsupported quote review action.', 'QUOTE_REVIEW_ACTION');
    } catch (error) { next(error); }
  });

  // POST /v1/portal/orders/:id/curaleaf-cancellation - Record Curaleaf order cancellation
  router.post('/portal/orders/:id/curaleaf-cancellation', requireCsrf, requireStaff('pharmacy'), requirePharmacyOperationalWrites, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const orderId = String(req.params.id || '');
      const input = z.object({
        organisationId: z.string().optional(),
        action: z.enum(['contacted', 'confirmed']).default('contacted'),
        reference: z.string().trim().min(3).max(160).optional(),
        note: z.string().max(1000).optional(),
        reason: z.string().min(1).max(255).optional(),
      }).parse(req.body);

      const order = await orderRepo.findOrderById(orderId, scope.organisationId);
      if (!order) {
        throw new HttpError(404, 'Order not found.', 'NOT_FOUND');
      }

      const snapshot = stampCuraleafCancellationOnSnapshot(order.quoteSnapshot, {
        action: input.action,
        reference: input.reference || input.reason || 'curaleaf_contact',
        note: input.note,
        actorUid: scope.uid,
      });
      await orderRepo.updateQuoteSnapshot({
        id: orderId,
        organisationId: scope.organisationId,
        quoteSnapshot: snapshot,
        fulfilmentStatus: input.action === 'confirmed' || supplierOrderCancelled(snapshot)
          ? 'EXCEPTION'
          : undefined,
      });
      const latest = await orderRepo.findOrderById(orderId, scope.organisationId);
      res.status(200).json(toPortalOrder({
        ...(latest as object),
        quoteSnapshot: snapshot,
      } as any));
    } catch (error) {
      next(error);
    }
  });

  // Curaleaf does not expose a REJECTED prescription state. Keep the legacy
  // route fail-closed so older clients cannot recreate the false-terminal path.
  router.post('/portal/orders/:id/curaleaf-rejections', requireCsrf, requireStaff('pharmacy'), requirePharmacyOperationalWrites, (_req: Request, _res: Response, next: NextFunction) => {
    next(new HttpError(410, 'Curaleaf rejection recording is retired. Use the waiting, correction, cancellation, or reconciliation flow.', 'CURALEAF_REJECTION_ROUTE_RETIRED'));
  });

  // POST /v1/portal/orders/:id/refunds/manual - Prepare manual refund task
  router.post('/portal/orders/:id/refunds/manual', requireCsrf, requireStaff('pharmacy'), requirePharmacyOperationalWrites, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const orderId = String(req.params.id || '');
      const input = z.object({
        organisationId: z.string().optional(),
        reason: z.enum(['patient_cancelled', 'replacement_price_changed']),
        resolution: z.enum(['cancel', 'replace_new_payment']),
        scope: z.enum(['full', 'partial']),
        amountPence: z.number().int().positive(),
        includedMedicineIds: z.array(z.string().trim().min(1).max(80)).max(80).optional(),
        dispensingPercent: z.union([z.literal(0), z.literal(25), z.literal(50), z.literal(75), z.literal(100)]).optional(),
        deliveryPercent: z.union([z.literal(0), z.literal(25), z.literal(50), z.literal(75), z.literal(100)]).optional(),
      }).parse(req.body);

      const order = await orderRepo.findOrderById(orderId, scope.organisationId);
      if (!order) throw new HttpError(404, 'Order not found.', 'NOT_FOUND');
      if (order.archivedAt || String(order.resolutionStatus || '').toUpperCase() === 'RESOLVED') {
        throw new HttpError(409, 'This order has already been resolved and cannot start another refund.', 'ORDER_ALREADY_RESOLVED');
      }
      if ((curaleafOwnsCancellation(order.quoteSnapshot) || curaleafRequiresSupplierCancel(order.quoteSnapshot)) && !supplierOrderCancelled(order.quoteSnapshot)) {
        throw new HttpError(409, 'Confirm the Curaleaf cancellation before preparing a patient refund.', 'CURALEAF_CANCEL_REQUIRED');
      }
      if (!orderMoneyWasTaken(order)) {
        throw new HttpError(409, 'This order has no settled patient payment to refund.', 'REFUND_NOT_REQUIRED');
      }
      const existingRefunds = await paymentRepo.listRefundsByOrderId(orderId, scope.organisationId);
      if (snapshotRxList(order.quoteSnapshot).length > 1 || existingRefunds.some(row => row.prescriptionId)) {
        throw new HttpError(409, 'Select a prescription to refund its remaining medicines.', 'PRESCRIPTION_REFUND_REQUIRED');
      }
      if (existingRefunds.some(row => String(row.status).toUpperCase() === 'COMPLETED')) {
        throw new HttpError(409, 'This order refund is already confirmed.', 'REFUND_ALREADY_COMPLETED');
      }
      if (snapshotRefundCompleted(order.quoteSnapshot)) {
        throw new HttpError(409, 'This order refund is already confirmed.', 'REFUND_ALREADY_COMPLETED');
      }

      const snapshot = (order.quoteSnapshot && typeof order.quoteSnapshot === 'object' ? order.quoteSnapshot : {}) as Record<string, any>;
      const payment = await paymentForManualRefund(paymentRepo, order);
      const allocations = await paymentRepo.listPaymentAllocations(payment.id, scope.organisationId);
      const activeAllocation = allocations.find(row => row.orderId === orderId && row.status === 'ACTIVE');
      const sourceLines = await orderLineRepo.listByOrderId(orderId);
      const snapshotLineItems = Array.isArray(snapshot.lineItems) ? snapshot.lineItems : Array.isArray(snapshot.items) ? snapshot.items : [];
      const catalog = catalogFromPortalOrderSources({
        orderLines: sourceLines,
        snapshotLineItems,
        dispensingFeePence: Number(order.dispensingFeePence || 0),
        pharmacyDeliveryPence: Number(order.pharmacyDeliveryPence || 0),
        paidPence: Number(payment.amountPence || order.totalPence || 0),
      });
      const resolved = resolveStaffRefund(catalog, input);
      if (!resolved.composed) throw new HttpError(409, resolved.error, 'REFUND_COMPOSITION_INVALID');
      const refundAmountPence = resolved.composed.amountPence;
      const refundScope = resolved.composed.scope;
      const refundLines = resolved.composed.lines;
      const existingOpen = existingRefunds.find(row => ['PENDING_CONFIRMATION', 'VERIFICATION_PENDING', 'RECONCILIATION_REQUIRED'].includes(String(row.status).toUpperCase()));
      if (existingOpen && Number(existingOpen.amountPence) !== refundAmountPence) {
        throw new HttpError(409, 'A refund is already open on this order for a different amount.', 'REFUND_ALREADY_OPEN');
      }
      const refundState = {
        ...pendingManualRefund(order, scope.uid),
        amountPence: refundAmountPence,
        scope: refundScope,
        lines: refundLines,
        partial: refundAmountPence < Number(payment.amountPence),
      };
      const transactionReference = String(payment.transactionReference || '').trim();
      const storedRefund = existingOpen
        ?? await paymentRepo.createRefund({
          organisationId: scope.organisationId,
          orderId,
          paymentId: payment.id,
          amountPence: refundState.amountPence,
          currency: order.currency || 'GBP',
          cause: input.reason,
          route: payment.route,
          status: 'PENDING_CONFIRMATION',
          idempotencyKey: `manual-refund:${scope.organisationId}:${orderId}`,
        });
      if (!activeAllocation) {
        await paymentRepo.createPaymentAllocation({
          organisationId: scope.organisationId,
          paymentId: payment.id,
          orderId,
          amountPence: Number(payment.amountPence),
        });
      }
      const nextSnapshot = withPendingPaidRefund({
        ...snapshot,
        cancellation: {
          ...(snapshot.cancellation && typeof snapshot.cancellation === 'object' ? snapshot.cancellation : {}),
          status: 'refund_required',
          reason: input.reason === 'replacement_price_changed' ? 'other' : 'patient_request',
        },
      }, { ...refundState, id: storedRefund.id });

      await orderRepo.updateQuoteSnapshot({
        id: orderId,
        organisationId: scope.organisationId,
        quoteSnapshot: nextSnapshot,
        fulfilmentStatus: 'EXCEPTION',
      });
      await orderRepo.updateOrderStatus({
        id: orderId,
        organisationId: scope.organisationId,
        status: 'CANCELLED',
        paymentStatus: 'REFUND_REQUIRED',
        cancelledAt: new Date().toISOString(),
      });
      await paymentRepo.updatePaymentOutcome({
        id: payment.id,
        orderId,
        status: 'REFUND_REQUIRED',
        providerPayload: payment.providerPayload,
        updateOrderPaymentStatus: false,
      });

      await purgeOrderPrescriptionFiles(scope.organisationId, order.quoteSnapshot, auditPurgedPrescriptionFiles(scope, { orderId })).catch(error =>
        console.warn('[Prescription file] Purge after cancellation note:', error),
      );

      if (payment.route !== 'WORLDPAY') {
        res.status(201).json({ ...refundState, id: storedRefund.id, method: 'pharmacy_manual' });
        return;
      }

      const priorVerification = String(storedRefund.verificationStatus || '');
      if (existingOpen && priorVerification) {
        const storedStatus = String(storedRefund.status).toUpperCase();
        const portalStatus = storedStatus === 'VERIFICATION_PENDING' ? 'verifying'
          : storedStatus === 'RECONCILIATION_REQUIRED' ? 'reconciliation_required'
            : 'pending_confirmation';
        const priorPayload = storedRefund.verificationPayload && typeof storedRefund.verificationPayload === 'object'
          ? storedRefund.verificationPayload as Record<string, unknown>
          : {};
        res.status(storedStatus === 'VERIFICATION_PENDING' ? 202 : 200).json({
          ...refundState,
          id: storedRefund.id,
          status: portalStatus,
          method: typeof priorPayload.requestReference === 'string' && priorVerification !== 'worldpay_api_unavailable'
            ? 'worldpay_api'
            : 'worldpay_portal',
          externalReference: storedRefund.externalReference ?? undefined,
          paymentReference: transactionReference || refundState.paymentReference,
          transactionReference: transactionReference || undefined,
          verificationReference: priorVerification,
        });
        return;
      }

      const providerPayload = payment.providerPayload && typeof payment.providerPayload === 'object' && !Array.isArray(payment.providerPayload)
        ? payment.providerPayload as Record<string, unknown>
        : {};
      const requestReference = `refund-${storedRefund.id}`;
      try {
        if (!transactionReference) {
          throw new HttpError(409, 'The Worldpay transaction reference is missing.', 'WORLDPAY_REFUND_PAYMENT_MISSING');
        }
        const connection = await integrationRepo.findConnection(scope.organisationId, 'WORLDPAY').catch(() => null);
        const submission = await submitWorldpayRefund({
          connection,
          organisationId: scope.organisationId,
          transactionReference,
          amountPence: refundAmountPence,
          currency: payment.currency,
          reference: requestReference,
          full: refundAmountPence === Number(payment.amountPence),
        });
        const externalReference = submission.commandId || submission.reference;
        const verificationPayload = {
          transactionReference,
          requestReference: submission.reference,
          commandId: submission.commandId,
          paymentId: submission.paymentId,
          providerStatus: submission.providerStatus,
        };
        await Promise.all([
          paymentRepo.markRefundVerification({
            id: storedRefund.id,
            status: 'VERIFICATION_PENDING',
            externalReference,
            confirmedByUid: scope.uid,
            verificationStatus: 'worldpay_refund_submitted',
            verificationPayload,
          }),
          paymentRepo.updatePaymentProvider({
            id: payment.id,
            providerPaymentId: submission.paymentId ?? payment.providerPaymentId,
            providerPayload: { ...providerPayload, refundSubmission: verificationPayload },
          }),
        ]);
        res.status(202).json({
          ...refundState,
          id: storedRefund.id,
          status: 'verifying',
          method: 'worldpay_api',
          paymentReference: transactionReference,
          transactionReference,
          externalReference,
          verificationReference: 'worldpay_refund_submitted',
        });
      } catch (error) {
        const code = error instanceof HttpError ? error.code : 'WORLDPAY_REFUND_OUTCOME_UNKNOWN';
        const ambiguous = ['WORLDPAY_TIMEOUT', 'WORLDPAY_UNAVAILABLE', 'WORLDPAY_REFUND_QUERY_UNAVAILABLE', 'WORLDPAY_REFUND_OUTCOME_UNKNOWN'].includes(code);
        await paymentRepo.markRefundVerification({
          id: storedRefund.id,
          status: ambiguous ? 'VERIFICATION_PENDING' : 'PENDING_CONFIRMATION',
          externalReference: requestReference,
          confirmedByUid: scope.uid,
          verificationStatus: ambiguous ? 'worldpay_submission_outcome_unknown' : 'worldpay_api_unavailable',
          verificationPayload: { transactionReference, requestReference, errorCode: code },
        });
        if (ambiguous) {
          res.status(202).json({
            ...refundState,
            id: storedRefund.id,
            status: 'verifying',
            method: 'worldpay_api',
            paymentReference: transactionReference,
            transactionReference,
            externalReference: requestReference,
            verificationReference: 'worldpay_submission_outcome_unknown',
            verificationMessage: 'Worldpay may have received the refund. HHH will verify the outcome before another refund can be attempted.',
          });
          return;
        }
        res.status(200).json({
          ...refundState,
          id: storedRefund.id,
          status: 'pending_confirmation',
          method: 'worldpay_portal',
          paymentReference: transactionReference,
          transactionReference,
          externalReference: requestReference,
          verificationReference: 'worldpay_api_unavailable',
          verificationMessage: error instanceof Error ? error.message : 'Worldpay could not accept an API refund.',
        });
      }
    } catch (error) {
      next(error);
    }
  });

  // POST /v1/portal/orders/:id/refunds/:refundId/confirm - Confirm completed manual refund
  router.post('/portal/orders/:id/refunds/:refundId/confirm', requireCsrf, requireStaff('pharmacy'), requirePharmacyOperationalWrites, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const orderId = String(req.params.id || '');
      const refundId = String(req.params.refundId || '');
      const input = z.object({
        organisationId: z.string().optional(),
        externalReference: z.string().trim().min(3).max(160),
      }).parse(req.body);

      const order = await orderRepo.findOrderById(orderId, scope.organisationId);
      if (!order) throw new HttpError(404, 'Order not found.', 'NOT_FOUND');
      const sqlRefunds = await paymentRepo.listRefundsByOrderId(orderId, scope.organisationId);
      if (sqlRefunds.some(row => row.id === refundId && row.prescriptionId)) throw new HttpError(409, 'Confirm this refund from its prescription.', 'PRESCRIPTION_REFUND_REQUIRED');
      const sqlRefund = sqlRefunds.find(row => row.id === refundId)
        ?? sqlRefunds.find(row => String(row.status).toUpperCase() === 'PENDING_CONFIRMATION')
        ?? null;
      if (sqlRefund && String(sqlRefund.status).toUpperCase() === 'COMPLETED') {
        if (sqlRefund.externalReference !== input.externalReference) {
          throw new HttpError(409, 'This refund was already confirmed with a different reference.', 'REFUND_REFERENCE_CONFLICT');
        }
        res.status(200).json({
          ...completedManualRefund(order, {
            refundId: sqlRefund.id,
            externalReference: input.externalReference,
            actorUid: sqlRefund.confirmedByUid || scope.uid,
            now: sqlRefund.confirmedAt || undefined,
          }),
          amountPence: Number(sqlRefund.amountPence),
          partial: Number(sqlRefund.amountPence) < Number(order.totalPence),
          reused: true,
        });
        return;
      }
      if (order.archivedAt || String(order.resolutionStatus || '').toUpperCase() === 'RESOLVED') {
        throw new HttpError(409, 'This order has already been resolved and cannot confirm another refund.', 'ORDER_ALREADY_RESOLVED');
      }
      if (!orderMoneyWasTaken(order) && !refundRecord(order.quoteSnapshot).id && !sqlRefund) {
        throw new HttpError(409, 'This order has no settled patient payment to refund.', 'REFUND_NOT_REQUIRED');
      }

      const snapshot = (order.quoteSnapshot && typeof order.quoteSnapshot === 'object' ? order.quoteSnapshot : {}) as Record<string, any>;
      const priorRefund = refundRecord(snapshot);
      const quoteDifference = priorRefund.kind === 'quote_difference' || priorRefund.reason === 'replacement_price_changed';
      if (!quoteDifference && (curaleafOwnsCancellation(order.quoteSnapshot) || curaleafRequiresSupplierCancel(order.quoteSnapshot)) && !supplierOrderCancelled(order.quoteSnapshot)) {
        throw new HttpError(409, 'Confirm the Curaleaf cancellation before recording a patient refund.', 'CURALEAF_CANCEL_REQUIRED');
      }
      const now = new Date().toISOString();
      if (!sqlRefund && priorRefund.id && priorRefund.id !== refundId && refundId !== `refund-${orderId}`) {
        throw new HttpError(404, 'Refund task not found.', 'NOT_FOUND');
      }
      if (sqlRefund && sqlRefund.id !== refundId && refundId !== `refund-${orderId}`) {
        throw new HttpError(404, 'Refund task not found.', 'NOT_FOUND');
      }

      if (!sqlRefund) {
        throw new HttpError(409, 'This legacy refund has no durable refund record and must be reconciled.', 'REFUND_RECONCILIATION_REQUIRED');
      }
      const payment = (await paymentRepo.listPaymentsByOrderId(orderId, scope.organisationId))
        .find(row => row.id === sqlRefund.paymentId) ?? null;
      if (!payment || !['PAID', 'REFUND_REQUIRED', 'REFUNDED'].includes(payment.status)) {
        await paymentRepo.markRefundVerification({
          id: sqlRefund.id,
          status: 'RECONCILIATION_REQUIRED',
          externalReference: input.externalReference,
          confirmedByUid: scope.uid,
          verificationStatus: 'settled_payment_missing',
        });
        throw new HttpError(409, 'The settled payment could not be matched to this refund.', 'REFUND_RECONCILIATION_REQUIRED');
      }

      let verificationStatus = 'manual_reference_recorded';
      let verificationPayload: unknown = null;
      if (payment.route === 'WORLDPAY') {
        const worldpayConnection = await integrationRepo.findConnection(scope.organisationId, 'WORLDPAY').catch(() => null);
        const transactionReference = String(payment.transactionReference || '').trim();
        const queried = transactionReference
          ? await queryWorldpayPayment(worldpayConnection, scope.organisationId, transactionReference)
          : { queried: false as const, reason: 'The Worldpay transaction reference is missing.' };
        if (!queried.queried) {
          await paymentRepo.markRefundVerification({
            id: sqlRefund.id,
            status: 'VERIFICATION_PENDING',
            externalReference: input.externalReference,
            confirmedByUid: scope.uid,
            verificationStatus: 'worldpay_query_pending',
          });
          res.status(202).json({ id: sqlRefund.id, status: 'verification_pending', externalReference: input.externalReference });
          return;
        }
        const provider = queried.query;
        const verification = verifyWorldpayRefund({
          query: provider,
          transactionReference,
          paymentId: provider.paymentId,
          paymentAmountPence: Number(payment.amountPence),
          refundAmountPence: Number(sqlRefund.amountPence),
          currency: payment.currency,
          expectedEntityId: queried.expectedEntityId,
          externalReference: input.externalReference,
        });
        if (!verification.verified) {
          await paymentRepo.markRefundVerification({
            id: sqlRefund.id,
            status: verification.pending ? 'VERIFICATION_PENDING' : 'RECONCILIATION_REQUIRED',
            externalReference: input.externalReference,
            confirmedByUid: scope.uid,
            verificationStatus: verification.reason,
            verificationPayload: { providerStatus: provider.providerStatus, paymentId: provider.paymentId },
          });
          if (verification.pending) {
            res.status(202).json({ id: sqlRefund.id, status: 'verification_pending', externalReference: input.externalReference });
            return;
          }
          throw new HttpError(409, 'Worldpay did not verify the refund reference, exact amount, currency, payment identity and completed state.', 'REFUND_RECONCILIATION_REQUIRED');
        }
        verificationStatus = Number(sqlRefund.amountPence) < Number(payment.amountPence)
          ? 'worldpay_partial_refund_verified'
          : 'worldpay_refund_verified';
        verificationPayload = {
          providerStatus: provider.providerStatus,
          paymentId: provider.paymentId,
          refundAmountPence: Number(sqlRefund.amountPence),
          providerEvidence: verification.evidence,
        };
      }

      const activeAllocations = await paymentRepo.listPaymentAllocations(payment.id, scope.organisationId);
      if (!activeAllocations.some(row => row.orderId === orderId && row.status === 'ACTIVE')) {
        await paymentRepo.createPaymentAllocation({
          organisationId: scope.organisationId,
          paymentId: payment.id,
          orderId,
          amountPence: Number(payment.amountPence),
        });
      }
      await paymentRepo.completeRefundAndConsumeAllocation({
        refundId: sqlRefund.id,
        organisationId: scope.organisationId,
        orderId,
        paymentId: payment.id,
        amountPence: Number(sqlRefund.amountPence),
        externalReference: input.externalReference,
        confirmedByUid: scope.uid,
        verificationStatus,
        verificationPayload,
      });

      const confirmedId = sqlRefund?.id || refundId || String(priorRefund.id || `refund-${orderId}`);
      const nextRefund = {
        ...completedManualRefund(order, {
          refundId: confirmedId,
          externalReference: input.externalReference,
          actorUid: scope.uid,
          now,
        }),
        amountPence: Number(sqlRefund.amountPence),
        partial: Number(sqlRefund.amountPence) < Number(payment.amountPence),
      };

      const nextSnapshot = quoteDifference
        ? stampQuoteReviewOnSnapshot({ ...snapshot, refund: nextRefund }, null)
        : { ...snapshot, refund: nextRefund };

      await orderRepo.updateQuoteSnapshot({
        id: orderId,
        organisationId: scope.organisationId,
        quoteSnapshot: nextSnapshot,
        fulfilmentStatus: 'EXCEPTION',
      });

      await orderRepo.markRefundResolution({
        orderId,
        organisationId: scope.organisationId,
        fullyRefunded: Number(sqlRefund.amountPence) >= Number(payment.amountPence),
      });
      await paymentRepo.updatePaymentOutcome({
        id: payment.id,
        orderId,
        status: Number(sqlRefund.amountPence) >= Number(payment.amountPence) ? 'REFUNDED' : 'PAID',
        providerPayload: payment.providerPayload,
        updateOrderPaymentStatus: false,
      });
      await serialRepo.endLiveForOrder(scope.organisationId, orderId, 'refunded').catch(() => undefined);

      await purgeOrderPrescriptionFiles(scope.organisationId, order.quoteSnapshot, auditPurgedPrescriptionFiles(scope, { orderId })).catch(error =>
        console.warn('[Prescription file] Purge after cancellation note:', error),
      );

      const [patient, organisation] = await Promise.all([
        patientRepo.findPatientById(scope.organisationId, order.patientId).catch(() => null),
        organisationRepo.findOrganisationById(scope.organisationId).catch(() => null),
      ]);
      if (patient?.email) {
        await dispatchEmailEvent('payment.refunded', {
          notificationRepo,
          organisationRepo,
          organisationId: scope.organisationId,
          patientId: order.patientId,
          orderId,
          to: { email: patient.email, displayName: patient.firstName || null },
          payload: {
            firstName: patient.firstName || 'Patient',
            amountPence: nextRefund.amountPence,
            currency: order.currency || 'GBP',
            orderNumber: order.orderNumber,
            receiptHash: payment.receiptHash || undefined,
            ...pharmacyEmailContext(organisation),
          },
          keyParts: ['patient-refunded', orderId, refundId],
        });
      }

      res.status(200).json(nextRefund);
    } catch (error) {
      next(error);
    }
  });

  // POST /v1/portal/orders/:id/handout - Hand out medication to patient
  router.post('/portal/orders/:id/handout', requireCsrf, requireStaff('pharmacy'), requirePharmacyOperationalWrites, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const orderId = String(req.params.id || '');
      const input = z.object({
        organisationId: z.string().optional(),
        prescriptionId: z.string().min(1).max(200).optional(),
        partial: z.boolean().optional(),
        shipmentId: z.string().optional(),
      }).parse(req.body || {});
      const order = await orderRepo.findOrderById(orderId, scope.organisationId);
      if (!order) throw new HttpError(404, 'Order not found.', 'NOT_FOUND');

      const snapshot = (order.quoteSnapshot && typeof order.quoteSnapshot === 'object' ? order.quoteSnapshot : {}) as Record<string, any>;
      const subOrders = curaleafSubOrders(snapshot);
      const prescriptionEntries = snapshotRxList(snapshot).map((prescription, index) => ({
        key: snapshotRxKey(prescription, index),
        prescription,
      }));
      const selectedRx = input.prescriptionId
        ? prescriptionEntries.find(entry => entry.key === input.prescriptionId)
        : null;
      const selectedRxKey = selectedRx?.key ?? null;
      if (input.prescriptionId && Object.keys(subOrders).length > 0 && !selectedRxKey) {
        throw new HttpError(404, 'Prescription fulfilment scope not found for this order.', 'PRESCRIPTION_NOT_FOUND');
      }
      const curaleafScopeKey = selectedRxKey && subOrders[selectedRxKey] ? selectedRxKey : null;
      const curaleaf = curaleafScopeKey
        ? subOrders[curaleafScopeKey]!
        : snapshot.curaleaf && typeof snapshot.curaleaf === 'object' ? snapshot.curaleaf : {};
      const requestedItems = selectedRx?.prescription.items || snapshot.lineItems || snapshot.items || [];
      const lines = normalisedFulfilmentLines({
        purchaseOrder: curaleaf,
        shipments: curaleaf.shipments || [],
        requestedItems,
        priorLines: curaleaf.lines,
      });
      const result = applyPharmacyHandout({
        lines,
        shipments: curaleaf.shipments || [],
        shipmentStates: curaleaf.shipmentStates || {},
        shipmentId: input.shipmentId,
        partial: input.partial === true,
      });
      if (!result.allowed) {
        throw new HttpError(409, 'Remaining packs are still open with Curaleaf. Use partial handover for arrived packs only.', 'REMAINDER_OPEN');
      }
      if (!order.patientId) {
        throw new HttpError(409, 'The order has no patient.', 'PATIENT_REQUIRED');
      }

      const collectedAt = new Date().toISOString();
      const dispenseKey = [selectedRxKey || 'order', input.shipmentId || (input.partial ? `partial-${collectedAt.slice(0, 10)}` : 'full')].join(':');
      await recordCollectedDispense(patientFinanceDeps, {
        organisationId: scope.organisationId,
        patientId: order.patientId,
        orderId,
        actorUid: scope.uid,
        dispenseKey,
        collectedAt,
      });

      const nextCuraleaf = {
        ...curaleaf,
        lines: result.lines,
        shipmentStates: result.shipmentStates,
      };
      const nextSubOrders = curaleafScopeKey
        ? { ...subOrders, [curaleafScopeKey]: nextCuraleaf }
        : subOrders;
      const allScopes = Object.keys(nextSubOrders).length
        ? Object.values(nextSubOrders)
        : [nextCuraleaf];
      const allLines = allScopes.flatMap(scopeValue => Array.isArray(scopeValue.lines) ? scopeValue.lines as Array<Record<string, any>> : []);
      const allRemainingOpen = allLines.some(line => Number(line.remaining || 0) > 0 || Number(line.collected || 0) < Number(line.ordered || 0));
      const anyReadyPacks = allLines.some(line => Number(line.received || 0) > Number(line.collected || 0));
      const nextStatus = anyReadyPacks
        ? 'READY_FOR_COLLECTION'
        : allRemainingOpen
          ? 'PARTIALLY_RECEIVED'
          : 'COLLECTED';
      await orderRepo.updateQuoteSnapshot({
        id: orderId,
        organisationId: scope.organisationId,
        quoteSnapshot: {
          ...snapshot,
          ...(curaleafScopeKey ? { curaleafSubOrders: nextSubOrders } : { curaleaf: nextCuraleaf }),
        },
        fulfilmentStatus: nextStatus,
      });

      if (!allRemainingOpen) {
        await orderRepo.updateOrderStatus({
          id: orderId,
          organisationId: scope.organisationId,
          status: 'COMPLETED',
          fulfilmentStatus: 'COLLECTED',
        });
        await purgeOrderPrescriptionFiles(scope.organisationId, snapshot, auditPurgedPrescriptionFiles(scope, { orderId })).catch(error =>
          console.warn('[Prescription file] Purge after collection:', {
            error: error instanceof Error ? error.message : 'Unknown purge error',
          }),
        );
      }

      await dispatchEmailEvent('collection.completed', {
        notificationRepo,
        identityRepo,
        organisationRepo,
        organisationId: scope.organisationId,
        patientId: order.patientId,
        orderId,
        payload: {
          orderNumber: order.orderNumber,
          summary: allRemainingOpen ? 'Partial collection completed.' : 'Collection completed.',
        },
        keyParts: ['pharmacy-collection-completed', orderId, dispenseKey],
      });

      res.status(200).json({
        id: orderId,
        status: allRemainingOpen ? 'partially_collected' : 'collected',
        collectedAt,
      });
    } catch (error) {
      next(error);
    }
  });

  // POST /v1/portal/orders/:id/ready-for-collection - Mark order ready for collection
  router.post('/portal/orders/:id/ready-for-collection', requireCsrf, requireStaff('pharmacy'), requirePharmacyOperationalWrites, async (req: Request, res: Response, next: NextFunction) => {
    try {
      const scope = assertTenantScope(req.context!);
      const orderId = String(req.params.id || '');
      const input = z.object({ shipmentId: z.string().min(1).max(200).optional() }).parse(req.body || {});
      const order = await orderRepo.findOrderById(orderId, scope.organisationId);
      if (!order) throw new HttpError(404, 'Order not found.', 'NOT_FOUND');

      const snapshot = (order.quoteSnapshot && typeof order.quoteSnapshot === 'object' ? order.quoteSnapshot : {}) as Record<string, any>;
      const curaleaf = snapshot.curaleaf && typeof snapshot.curaleaf === 'object' ? snapshot.curaleaf : {};
      const lines = Array.isArray(curaleaf.lines) ? curaleaf.lines : [];
      const readyPacks = lines.reduce((sum: number, line: any) => (
        sum + Math.max(0, Number(line.received || 0) - Number(line.collected || 0))
      ), 0);
      const totalPacks = lines.reduce((sum: number, line: any) => sum + Math.max(0, Number(line.ordered || 0)), 0);
      if (readyPacks < 1) {
        throw new HttpError(409, 'No pharmacy-checked packs are ready for collection.', 'NO_CHECKED_IN_PACKS');
      }
      const shipmentIds = Array.isArray(curaleaf.shipments)
        ? curaleaf.shipments.map((shipment: any) => String(shipment?.id || '')).filter(Boolean)
        : [];
      const shipmentId = input.shipmentId || (shipmentIds.length === 1 ? shipmentIds[0] : undefined);
      const shipmentStates = shipmentId
        ? { ...(curaleaf.shipmentStates || {}), [shipmentId]: 'ready_for_collection' }
        : curaleaf.shipmentStates;
      const remainingOpen = lines.some((line: any) => Number(line.remaining || 0) > 0 || Number(line.received || 0) < Number(line.ordered || 0));
      await orderRepo.updateQuoteSnapshot({
        id: orderId,
        organisationId: scope.organisationId,
        quoteSnapshot: { ...snapshot, curaleaf: { ...curaleaf, shipmentStates } },
        fulfilmentStatus: 'READY_FOR_COLLECTION',
      });

      await queueCollectionReadyEmail(
        { notificationRepo, patientRepo, organisationRepo },
        {
          organisationId: scope.organisationId,
          orderId,
          patientId: order.patientId,
          orderNumber: order.orderNumber,
          scopeKey: shipmentId ? `shipment:${shipmentId}` : remainingOpen ? 'partial' : 'full',
          readyPacks,
          totalPacks,
        },
      );

      res.status(200).json({ id: orderId, status: 'ready', readyAt: new Date().toISOString() });
    } catch (error) {
      next(error);
    }
  });

  // POST /v1/portal/orders/:id/cancel-and-archive - Cancel with Curaleaf & Replace Order
  router.post('/portal/orders/:id/cancel-and-archive', requireCsrf, requireStaff('pharmacy'), requirePharmacyOperationalWrites, async (req: Request, res: Response, next: NextFunction) => {
    try {
      assertTenantScope(req.context!);
      throw new HttpError(
        410,
        'This unsafe archive shortcut has been retired. Resolve the paid order through a committed replacement with payment allocation transfer, or a verified refund.',
        'REPLACEMENT_RESOLUTION_REQUIRED',
      );
    } catch (error) {
      next(error);
    }
  });

  return router;
}
