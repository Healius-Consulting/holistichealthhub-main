import type { PatientOrder } from '../context/AppContext';
import type { OrderRefundState, PharmacyPrescriptionFinanceReport } from '../shared/contracts';
import { londonDay } from './financeTrend';

type FinanceRow = PharmacyPrescriptionFinanceReport['rows'][number];

const pence = (pounds: number) => Math.round(pounds * 100);

type SettlementInput = {
  organisationId: string;
  orders: readonly PatientOrder[];
  patientName?: (patientId: string | null) => string;
  range: { from?: string; to?: string };
};

/**
 * Settled cash for a range of London days, from the demo orders. The same rules as the
 * server's settlement snapshot (api-sql pharmacy-ledger), so the demo Overview and
 * Financials agree with each other and with a live account: a payment counts on the day
 * it was paid, a completed refund comes off the day it was issued, and gross profit is
 * what the patient paid, fees included, less wholesale cost, for costed orders only.
 */
export function sandboxSettlement(input: SettlementInput) {
  const inRange = (day: string) => (!input.range.from || day >= input.range.from) && (!input.range.to || day <= input.range.to);
  const mine = input.orders.filter(order => order.organisationId === input.organisationId);
  const name = input.patientName ?? (() => 'Patient record');
  const allRows = mine.filter(order => order.payment.paidAt).map(order => financeRowFromOrder(order, name(order.patientId)));
  const rows = allRows
    .filter(row => inRange(londonDay(row.paidAt!)))
    .sort((left, right) => right.paidAt!.localeCompare(left.paidAt!));
  const refundsIssued = allRows.filter(row => (row.refundAmountPence ?? 0) > 0 && row.refundedAt && inRange(londonDay(row.refundedAt)));
  const awaiting = mine.filter(order => !order.payment.paidAt && order.payment.status === 'sent' && !order.cancellation && inRange(londonDay(order.date)));

  const sum = (list: FinanceRow[], pick: (row: FinanceRow) => number) => list.reduce((total, row) => total + pick(row), 0);
  const gross = (row: FinanceRow) => row.grossPatientRevenuePence ?? row.patientRevenuePence;
  const medicine = (row: FinanceRow) => row.grossProductRevenuePence ?? row.productRevenuePence;
  const packsOf = (row: FinanceRow) => row.lines.reduce((total, line) => total + line.quantity, 0);

  const refundPence = sum(refundsIssued, row => row.refundAmountPence ?? 0);
  const revenuePence = sum(rows, gross) - refundPence;
  const refundedMedicine = (row: FinanceRow) => Math.min(row.refundAmountPence ?? 0, medicine(row));
  const medicineRevenuePence = sum(rows, medicine) - sum(refundsIssued, refundedMedicine);
  // Gross profit is what patients paid, fees included, less wholesale; costed orders
  // only, so one awaiting its cost adds revenue, not profit.
  const costed = (row: FinanceRow) => row.wholesaleProductPence != null;
  const costedPayments = rows.filter(costed);
  const costedRevenue = sum(costedPayments, gross) - sum(refundsIssued.filter(costed), row => row.refundAmountPence ?? 0);
  const grossProfitPence = costedRevenue - sum(costedPayments, row => row.wholesaleProductPence ?? 0);
  const packCount = sum(rows, packsOf);
  const costedPacks = sum(costedPayments, packsOf);
  const costedPatients = new Set(costedPayments.map(row => row.patientId)).size;

  const netByPatient = new Map<string, number>();
  for (const row of rows) netByPatient.set(row.patientId, (netByPatient.get(row.patientId) ?? 0) + gross(row));
  for (const row of refundsIssued) netByPatient.set(row.patientId, (netByPatient.get(row.patientId) ?? 0) - (row.refundAmountPence ?? 0));
  const payingNets = [...netByPatient.values()].filter(net => net > 0);
  const averageSpendPence = payingNets.length ? Math.round(payingNets.reduce((total, net) => total + net, 0) / payingNets.length) : 0;

  return {
    allRows,
    rows,
    refundsIssued,
    headline: {
      revenuePence,
      revenueOrderCount: rows.length,
      medicineRevenuePence,
      grossProfitPence,
      marginPercent: costedRevenue > 0 ? Math.round((grossProfitPence / costedRevenue) * 1000) / 10 : null,
      grossProfitComplete: costedPayments.length === rows.length,
      costedOrderCount: costedPayments.length,
      averageSpendPence,
      averageRevenuePerPatientPence: averageSpendPence,
      averageGrossProfitPerPatientPence: costedPatients ? Math.round(grossProfitPence / costedPatients) : 0,
      packCount,
      averageItemPricePence: packCount ? Math.round(medicineRevenuePence / packCount) : 0,
      averageGrossProfitPerItemPence: costedPacks ? Math.round(grossProfitPence / costedPacks) : 0,
      payingPatientCount: payingNets.length,
      awaitingPaymentCount: awaiting.length,
      awaitingPaymentValuePence: awaiting.reduce((total, order) => total + pence(order.payment.amount), 0),
      refundPence,
    },
  };
}

/**
 * Demo and training finance: the report the API gives, built from the demo orders on
 * the board, so Financials, Orders and Overview tell one story. Nothing here reaches a
 * server.
 */
export function sandboxFinanceReport(input: SettlementInput & {
  patientName: (patientId: string | null) => string;
  now?: Date;
}): PharmacyPrescriptionFinanceReport {
  const now = input.now ?? new Date();
  const { allRows, rows, headline } = sandboxSettlement(input);
  const sum = (list: FinanceRow[], pick: (row: FinanceRow) => number) => list.reduce((total, row) => total + pick(row), 0);

  const realised = rows.filter(row => row.realised);
  const costedRealised = realised.filter(row => row.wholesaleComplete);
  const pendingCollection = rows.filter(row => row.pendingCollection);
  const refunded = rows.filter(row => row.refunded || row.partialRefund);
  const refundPending = rows.filter(row => row.refundPending);
  const ageDays = (row: FinanceRow) => (now.getTime() - new Date(row.paidAt!).getTime()) / 86_400_000;

  return {
    organisationId: input.organisationId,
    currency: 'GBP',
    range: { from: input.range.from ?? null, to: input.range.to ?? null },
    periodCounts: {
      '30': allRows.filter(row => row.realised && ageDays(row) <= 30).length,
      '90': allRows.filter(row => row.realised && ageDays(row) <= 90).length,
      '365': allRows.filter(row => row.realised && ageDays(row) <= 365).length,
      all: allRows.filter(row => row.realised).length,
    },
    totals: {
      prescriptionCount: rows.length,
      paidPrescriptionCount: realised.length,
      pendingCollectionCount: pendingCollection.length,
      pendingPatientRevenuePence: sum(pendingCollection, row => row.patientRevenuePence),
      pendingPrescriptionCount: 0,
      refundedPrescriptionCount: refunded.length,
      refundedPatientPence: sum(refunded, row => row.refundAmountPence ?? 0),
      refundPendingCount: refundPending.length,
      refundPendingPatientPence: sum(refundPending, row => row.patientRevenuePence),
      patientRevenuePence: headline.revenuePence,
      revenuePence: headline.revenuePence,
      grossProfitPence: headline.grossProfitPence,
      marginPercent: headline.marginPercent,
      averageRevenuePerPatientPence: headline.averageRevenuePerPatientPence,
      averageGrossProfitPerPatientPence: headline.averageGrossProfitPerPatientPence,
      averageItemPricePence: headline.averageItemPricePence,
      averageGrossProfitPerItemPence: headline.averageGrossProfitPerItemPence,
      packCount: headline.packCount,
      medicineRevenuePence: headline.medicineRevenuePence,
      awaitingPaymentCount: headline.awaitingPaymentCount,
      awaitingPaymentValuePence: headline.awaitingPaymentValuePence,
      refundsIssuedPence: headline.refundPence,
      productRevenuePence: sum(realised, row => row.productRevenuePence),
      dispensingFeesPence: sum(realised, row => row.dispensingFeePence),
      pharmacyDeliveryFeesPence: sum(realised, row => row.pharmacyDeliveryPence),
      wholesaleKnownForCount: costedRealised.length,
      wholesalePendingForCount: realised.length - costedRealised.length,
      wholesaleProductPence: sum(costedRealised, row => row.wholesaleProductPence ?? 0),
      shippingPence: 0,
      wholesalePence: sum(costedRealised, row => row.wholesalePence ?? 0),
      productMarginPence: sum(costedRealised, row => row.productMarginPence ?? 0),
      totalContributionPence: sum(costedRealised, row => row.totalContributionPence ?? 0),
    },
    rows,
  };
}

function financeRowFromOrder(order: PatientOrder, patientName: string): FinanceRow {
  const items = order.prescriptions.flatMap(prescription => prescription.items);
  const paidAt = new Date(order.payment.paidAt!).toISOString();
  const grossDispensing = pence(order.dispensingFee || 0);
  const grossDelivery = pence(order.pharmacyDelivery || 0);
  const grossPatient = pence(order.payment.amount);
  const grossMedicine = Math.max(0, grossPatient - grossDispensing - grossDelivery);

  const refunds = [order.refund, ...(order.prescriptionRefunds ?? [])].filter((refund): refund is OrderRefundState => Boolean(refund));
  const completed = refunds.filter(refund => refund.status === 'completed');
  const refundAmount = Math.min(grossPatient, completed.reduce((total, refund) => total + refund.amountPence, 0));
  const refundedAt = completed.map(refund => refund.verifiedAt ?? refund.confirmedAt ?? refund.requestedAt).sort().at(-1) ?? null;
  const fullyRefunded = refundAmount > 0 && refundAmount >= grossPatient;
  const partialRefund = refundAmount > 0 && !fullyRefunded;
  const refundPending = refunds.some(refund => refund.status !== 'completed');

  // A refund comes off medicines first, then delivery, then the dispensing fee.
  const medicine = fullyRefunded ? 0 : Math.max(0, grossMedicine - refundAmount);
  const deliveryRefund = Math.max(0, refundAmount - grossMedicine);
  const delivery = fullyRefunded ? 0 : Math.max(0, grossDelivery - deliveryRefund);
  const dispensing = fullyRefunded ? 0 : Math.max(0, grossDispensing - Math.max(0, deliveryRefund - grossDelivery));

  const costKnown = items.length > 0 && items.every(item => item.cost != null);
  const wholesale = costKnown ? items.reduce((total, item) => total + pence((item.cost ?? 0) * item.qty), 0) : null;
  const statuses = order.prescriptions.map(prescription => prescription.status);
  const collected = statuses.length > 0 && statuses.every(status => status === 'collected');
  const retained = !fullyRefunded && !refundPending;
  const updatedAt = new Date(order.date).toISOString();
  return {
    orderId: order.orderNumber ?? order.backendId ?? String(order.id),
    patientId: order.patientId ?? `order:${order.id}`,
    patientName,
    createdAt: updatedAt,
    updatedAt,
    recognisedAt: retained && collected ? paidAt : null,
    paidAt,
    refundedAt: refundAmount > 0 ? new Date(refundedAt ?? paidAt).toISOString() : null,
    financialEventAt: paidAt,
    paymentStatus: fullyRefunded ? 'refunded' : 'paid',
    fulfilmentStatus: collected ? 'collected' : statuses.some(status => status === 'ready' || status === 'received') ? 'ready_for_collection' : 'processing',
    recognised: retained,
    realised: retained && collected,
    pendingCollection: retained && !collected,
    refunded: fullyRefunded,
    partialRefund,
    refundAmountPence: refundAmount,
    refundPending,
    productRevenuePence: medicine,
    grossPatientRevenuePence: grossPatient,
    grossProductRevenuePence: grossMedicine,
    dispensingFeePence: dispensing,
    pharmacyDeliveryPence: delivery,
    patientRevenuePence: medicine + delivery + dispensing,
    wholesaleProductPence: wholesale,
    shippingPence: costKnown ? 0 : null,
    wholesalePence: wholesale,
    productMarginPence: wholesale == null ? null : medicine - wholesale,
    totalContributionPence: wholesale == null ? null : medicine + delivery + dispensing - wholesale,
    wholesaleComplete: costKnown,
    shippingKnown: costKnown,
    lines: items.map(item => ({
      packId: item.productId,
      name: item.name,
      quantity: item.qty,
      unitPricePence: pence(item.retail),
      wholesaleUnitPence: item.cost == null ? null : pence(item.cost),
      productMarginPence: item.cost == null ? null : pence((item.retail - item.cost) * item.qty),
    })),
  };
}
