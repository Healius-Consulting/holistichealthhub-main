import type { CRMPatient, PatientOrder, PharmacyTenant } from '../context/AppContext';
import type { PharmacyOverview } from '../shared/contracts';
import { londonDay } from './financeTrend';
import { orderStage, stageMatchesFilter } from './orderStage';
import { demoPatientCensus } from './patientCensus';
import { sandboxSettlement } from './sandboxFinanceReport';

const DAY = 86_400_000;
/** The live Overview only flags a collection once it has sat on the shelf this long. */
const AGED_COLLECTION_DAYS = 10;

type Organisation = Pick<PharmacyTenant, 'id' | 'name' | 'status'>;

function percentChange(current: number, previous: number) {
  if (!(previous > 0)) return null;
  return Math.round(((current - previous) / previous) * 100);
}

function ageDays(at: Date | string | null | undefined, now: Date) {
  const time = at ? new Date(at).getTime() : Number.NaN;
  return Number.isFinite(time) ? Math.max(0, Math.floor((now.getTime() - time) / DAY)) : 0;
}

/** "Surname, F", as the live Overview names a patient. */
function patientLabel(patient: CRMPatient | undefined) {
  const parts = patient?.name.trim().split(/\s+/).filter(Boolean) ?? [];
  if (parts.length === 0) return 'Patient record';
  if (parts.length === 1) return parts[0]!;
  return `${parts[parts.length - 1]}, ${parts[0]![0]!.toUpperCase()}`;
}

function shiftMonth(day: string, months: number) {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const first = new Date(Date.UTC(year, month - 1 + months, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${first.getUTCFullYear()}-${String(first.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(date, last)).padStart(2, '0')}`;
}

/**
 * The demo Overview, worked out from the demo patients and orders on the same rules the
 * server uses (api-sql buildSqlPharmacyOverview), so every figure and queue item matches
 * Orders, Patients and Financials, and moves when staff act on a demo order.
 */
export function sandboxOverview(input: {
  organisation: Organisation;
  patients: readonly CRMPatient[];
  orders: readonly PatientOrder[];
  enquiries?: ReadonlyArray<{ submittedAt?: string | null }>;
  now?: Date;
}): PharmacyOverview {
  const now = input.now ?? new Date();
  const organisationId = input.organisation.id;
  const patients = input.patients.filter(patient => patient.organisationId === organisationId);
  const orders = input.orders.filter(order => order.organisationId === organisationId);
  const patientById = new Map(patients.map(patient => [patient.id, patient]));
  const enquiries = [...(input.enquiries ?? [])].sort((left, right) => String(right.submittedAt ?? '').localeCompare(String(left.submittedAt ?? '')));

  const staged = orders
    .filter(order => order.payment.status !== 'none')
    .map(order => ({ order, stage: orderStage(order, now).stage }));
  const awaitingPayment = staged.filter(item => item.stage === 'awaiting-payment').map(item => item.order);
  const supplierOrders = staged.filter(item => stageMatchesFilter(item.stage, 'awaiting-fulfilment')).map(item => item.order);
  const readyForCollection = staged.filter(item => item.stage === 'ready').map(item => item.order);

  const reference = (order: PatientOrder) => `#${order.orderNumber ?? order.backendId ?? order.id}`;
  const target = (order: PatientOrder) => ({ kind: 'order' as const, id: order.backendId ?? String(order.id) });
  const priorityItems: PharmacyOverview['priorityItems'] = [];
  for (const order of awaitingPayment) {
    const age = ageDays(order.payment.sentAt ?? order.date, now);
    priorityItems.push({
      id: `payment-${order.id}`,
      kind: 'payment',
      ageDays: age,
      maskedPatientLabel: patientLabel(patientById.get(order.patientId ?? '')),
      orderReference: reference(order),
      recordTarget: target(order),
      summary: age === 0 ? 'Payment link sent today.' : `Payment outstanding for ${age} day${age === 1 ? '' : 's'}.`,
      actionLabel: 'Open Order',
    });
  }
  for (const order of readyForCollection) {
    const readyAt = order.prescriptions.map(rx => rx.readyAt ?? rx.goodsInAt).filter(Boolean).sort().at(-1);
    const age = ageDays(readyAt ?? order.date, now);
    if (age < AGED_COLLECTION_DAYS) continue;
    priorityItems.push({
      id: `collection-${order.id}`,
      kind: 'collection',
      ageDays: age,
      maskedPatientLabel: patientLabel(patientById.get(order.patientId ?? '')),
      orderReference: reference(order),
      recordTarget: target(order),
      summary: `Ready to collect for ${age} day${age === 1 ? '' : 's'}.`,
      actionLabel: 'Open Order',
    });
  }
  priorityItems.sort((left, right) => right.ageDays - left.ageDays);

  // This month so far, against the same days last month, as the live headline does.
  const today = londonDay(now);
  const monthStart = `${today.slice(0, 8)}01`;
  const settle = (from: string, to: string) => sandboxSettlement({ organisationId, orders, range: { from, to } }).headline;
  const current = settle(monthStart, today);
  const prior = settle(shiftMonth(monthStart, -1), shiftMonth(today, -1));
  const revenueByMonth = new Map<string, number>();
  for (const order of orders) {
    if (!order.payment.paidAt) continue;
    const month = londonDay(order.payment.paidAt).slice(0, 7);
    revenueByMonth.set(month, (revenueByMonth.get(month) ?? 0) + Math.round(order.payment.amount * 100));
  }
  const priorMonths = [...revenueByMonth.entries()].filter(([month]) => month < today.slice(0, 7));
  const bestPrior = priorMonths.reduce((best, [, value]) => Math.max(best, value), 0);

  const activePatients = patients.filter(patient => patient.commercialStatus === 'Active').length;
  const asOf = now.toISOString();
  const status = input.organisation.status;
  return {
    asOf,
    organisation: {
      id: organisationId,
      name: input.organisation.name,
      tradingName: input.organisation.name,
      status: status === 'paused' || status === 'live' || status === 'intake_live' || status === 'onboarding' ? status : 'onboarding',
      trainingMode: true,
      allocationHoldingMode: false,
    },
    enquiries: {
      pendingCount: enquiries.length,
      latestSubmittedAt: enquiries[0]?.submittedAt ?? null,
      state: enquiries.length ? 'hhh_reviewing' : 'none',
    },
    summary: {
      activePatients,
      awaitingPayment: awaitingPayment.length,
      supplierFulfilment: supplierOrders.length,
      readyForCollection: readyForCollection.length,
      urgentTotal: priorityItems.length,
    },
    finance: {
      period: 'this_month',
      timezone: 'Europe/London',
      periodStart: `${monthStart}T00:00:00.000Z`,
      periodEnd: asOf,
      ...current,
      comparison: {
        revenuePercent: percentChange(current.revenuePence, prior.revenuePence),
        grossProfitPercent: percentChange(current.grossProfitPence, prior.grossProfitPence),
        averageRevenuePercent: percentChange(current.averageRevenuePerPatientPence, prior.averageRevenuePerPatientPence),
      },
      recordRevenueMonth: priorMonths.length > 0 && current.revenuePence > bestPrior,
    },
    patientCensus: demoPatientCensus([...patients], [...orders], now),
    priorityItems,
    recentSessions: [],
    handover: {
      activePatients,
      activePaymentLinks: awaitingPayment.length,
      supplierOrdersInProgress: supplierOrders.length,
      agedCollections: priorityItems.filter(item => item.kind === 'collection').length,
    },
    integrations: [
      { integration: 'curaleaf', state: 'connected', environment: 'test', checkedAt: asOf, detail: 'Last catalogue fetch succeeded.' },
      { integration: 'worldpay', state: 'not-configured', environment: null, checkedAt: null, detail: 'Connect Worldpay in Settings.' },
    ],
  };
}
