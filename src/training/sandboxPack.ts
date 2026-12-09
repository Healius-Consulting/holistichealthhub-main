import type {
  CatalogueItem,
  CRMPatient,
  LineItem,
  PatientOrder,
  PharmacyTenant,
  Prescription,
  PrescriptionFulfilmentLine,
} from '../context/AppContext';
import type {
  CuraleafQuote,
  PharmacyOverview,
  PortalPatientRecord,
  PortalPendingEnquiryRecord,
} from '../shared/contracts';
import { mapPortalEnquiryRecord, mapPortalPatientRecord } from '../utils/pharmacyPatientDirectory.ts';
import { sandboxOverview } from '../utils/sandboxOverview.ts';

export const TRAINING_REFERRAL_SOURCE = 'training_sandbox';

/** Catalogue-shaped example pack. Prefer a live Curaleaf fetch on Catalogue; this is fill only. */
export const TRAINING_PRODUCT = {
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  formulaId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
  name: 'Curaleaf flower 10g',
  type: 'flos',
  packSize: 10,
  unit: 'g',
  retail: 85,
  // £48 keeps the £85 RRP (and the demo's £90) under the "margin seems quite high" note,
  // which shows when profit is more than 100% of wholesale.
  cost: 48,
  supplierState: 'ACTIVE',
} as const;

/**
 * The demo medicines: a flower, an oil and a vape cartridge, so orders show more than one
 * line and the parcel check lists what really arrives. Generic names, demo prices.
 */
export const TRAINING_PRODUCTS = {
  flower: TRAINING_PRODUCT,
  oil: {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaab1',
    formulaId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaab2',
    name: 'Curaleaf oil 30ml',
    type: 'oil',
    packSize: 30,
    unit: 'ml',
    retail: 120,
    cost: 62,
    supplierState: 'ACTIVE',
  },
  vape: {
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaac1',
    formulaId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaac2',
    name: 'Curaleaf vape cartridge 1g',
    type: 'vape',
    packSize: 1,
    unit: 'g',
    retail: 60,
    cost: 31,
    supplierState: 'ACTIVE',
  },
} as const;

type ProductKey = keyof typeof TRAINING_PRODUCTS;

/** The demo medicines as catalogue entries, so an order can say what each one is. */
export const TRAINING_CATALOGUE: CatalogueItem[] = Object.values(TRAINING_PRODUCTS).map(product => ({
  id: product.id,
  formulaId: product.formulaId,
  name: product.name,
  cost: product.cost,
  retail: product.retail,
  availability: 'in',
  type: product.type,
  packSize: product.packSize,
  unit: product.unit,
  source: 'training',
}));
/** A demo line: the medicine, its packs, and how many pounds a pack is priced above Curaleaf's RRP. */
type DemoLine = [ProductKey, number?, number?];

export const TRAINING_PRESCRIBER = {
  id: 'sandbox-prescriber',
  name: 'Clinic prescriber',
  gmcNumber: '',
} as const;

const DAY = 24 * 60 * 60 * 1000;
/** Live marks a patient inactive once 56 days pass with no payment. */
const INACTIVE_AFTER_DAYS = 56;

type PatientSlug =
  | 'casey'
  | 'jamie'
  | 'riley'
  | 'avery'
  | 'taylor'
  | 'rowan'
  | 'harper'
  | 'morgan'
  | 'drew'
  | 'sage'
  | 'quinn'
  | 'blair'
  | 'ellis'
  | 'jordan';

/**
 * The demo people. Contact details are realistic in shape but can never reach anyone:
 * mobiles are in Ofcom's drama range (07700 900xxx) and email is example.com. Record ids
 * carry a number, not a name, so a patient's name never appears in a URL.
 */
const PATIENT_DIRECTORY: Record<PatientSlug, {
  ref: string;
  firstName: string;
  surname: string;
  dob: string;
  street: string;
  postcode: string;
  conditions: string[];
  heardAbout: string;
  marketingConsent: boolean;
  /** Days before today that HHH referred them to the pharmacy. */
  referredDaysAgo: number;
}> = {
  morgan: { ref: 'p01', firstName: 'Morgan', surname: 'Blake', dob: '1978-01-22', street: '14 Larch Avenue, Leeds', postcode: 'LS6 2QT', conditions: ['Chronic pain', 'Insomnia'], heardAbout: 'From my GP', marketingConsent: true, referredDaysAgo: 140 },
  taylor: { ref: 'p02', firstName: 'Taylor', surname: 'West', dob: '1975-02-28', street: 'Flat 3, 22 Moor Road, Leeds', postcode: 'LS10 2JF', conditions: ['Multiple sclerosis'], heardAbout: 'From my clinic', marketingConsent: false, referredDaysAgo: 100 },
  rowan: { ref: 'p03', firstName: 'Rowan', surname: 'Hale', dob: '1988-07-14', street: '7 Birch Close, Horsforth', postcode: 'LS18 4PL', conditions: ['Chronic pain'], heardAbout: 'Online search', marketingConsent: true, referredDaysAgo: 80 },
  quinn: { ref: 'p04', firstName: 'Quinn', surname: 'Fraser', dob: '1981-08-19', street: '31 Church Lane, Pudsey', postcode: 'LS28 7RB', conditions: ['Chronic pain', 'Anxiety'], heardAbout: 'Friend or family', marketingConsent: false, referredDaysAgo: 65 },
  blair: { ref: 'p05', firstName: 'Blair', surname: 'Ortiz', dob: '1977-05-27', street: '9 Station Terrace, Leeds', postcode: 'LS13 1DX', conditions: ['Multiple sclerosis'], heardAbout: 'From my clinic', marketingConsent: true, referredDaysAgo: 97 },
  avery: { ref: 'p06', firstName: 'Avery', surname: 'Quinn', dob: '1983-06-09', street: '56 Oakwood Grove, Leeds', postcode: 'LS8 2PU', conditions: ['Chronic pain'], heardAbout: 'Pharmacy QR link', marketingConsent: true, referredDaysAgo: 40 },
  sage: { ref: 'p07', firstName: 'Sage', surname: 'Nguyen', dob: '1990-12-01', street: '12 Victoria Street, Leeds', postcode: 'LS7 4AA', conditions: ['Insomnia'], heardAbout: 'Online search', marketingConsent: false, referredDaysAgo: 6 },
  harper: { ref: 'p08', firstName: 'Harper', surname: 'Lane', dob: '1993-10-08', street: '4 Mill Court, Leeds', postcode: 'LS11 5QR', conditions: ['Anxiety'], heardAbout: 'Social media', marketingConsent: true, referredDaysAgo: 66 },
  drew: { ref: 'p09', firstName: 'Drew', surname: 'Patel', dob: '1972-03-05', street: '88 Kirkstall Road, Leeds', postcode: 'LS4 2BT', conditions: ['Anxiety', 'Insomnia'], heardAbout: 'From my GP', marketingConsent: false, referredDaysAgo: 4 },
  riley: { ref: 'p10', firstName: 'Riley', surname: 'Shah', dob: '1994-11-18', street: '15 Park View, Leeds', postcode: 'LS12 3DN', conditions: ['Insomnia'], heardAbout: 'Pharmacy QR link', marketingConsent: true, referredDaysAgo: 95 },
  ellis: { ref: 'p11', firstName: 'Ellis', surname: 'Brook', dob: '1984-01-30', street: '2 Grange Mews, Leeds', postcode: 'LS17 6HL', conditions: ['Chronic pain'], heardAbout: 'Friend or family', marketingConsent: false, referredDaysAgo: 34 },
  jamie: { ref: 'p12', firstName: 'Jamie', surname: 'Cole', dob: '1986-09-03', street: '27 Hawthorn Road, Leeds', postcode: 'LS7 2NB', conditions: ['Anxiety'], heardAbout: 'Pharmacy QR link', marketingConsent: true, referredDaysAgo: 2 },
  casey: { ref: 'p13', firstName: 'Casey', surname: 'Reed', dob: '1991-04-12', street: '41 Beech Walk, Leeds', postcode: 'LS9 6QS', conditions: ['Chronic pain'], heardAbout: 'Online search', marketingConsent: false, referredDaysAgo: 1 },
  jordan: { ref: 'p14', firstName: 'Jordan', surname: 'Mercer', dob: '1969-09-15', street: '6 Ashfield Crescent, Otley', postcode: 'LS21 1AJ', conditions: ['Chronic pain'], heardAbout: 'From my GP', marketingConsent: false, referredDaysAgo: 200 },
};

const PATIENT_SLUGS = Object.keys(PATIENT_DIRECTORY) as PatientSlug[];

export function sandboxPatientId(organisationId: string, slug: PatientSlug) {
  return `training-${organisationId}-${PATIENT_DIRECTORY[slug].ref}`;
}

function daysAgo(days: number, now: Date) {
  return new Date(now.getTime() - days * DAY);
}

/**
 * A pharmacy-hours clock time some days back, so the activity log reads like a working
 * week rather than everything happening at the minute the demo opened.
 */
function at(now: Date, days: number, time: string) {
  const [hours, minutes] = time.split(':').map(Number) as [number, number];
  const value = daysAgo(days, now);
  value.setHours(hours, minutes, 0, 0);
  return value.getTime() > now.getTime() ? new Date(now.getTime() - 10 * 60 * 1000) : value;
}

function later(value: Date, minutes: number) {
  return new Date(value.getTime() + minutes * 60 * 1000);
}

function lineItem([key, qty = 1, aboveRrp = 0]: DemoLine): LineItem {
  const product = TRAINING_PRODUCTS[key];
  return {
    productId: product.id,
    formulaId: product.formulaId,
    name: product.name,
    qty,
    unitsNeededCount: product.packSize * qty,
    // Per-pack prices: the app multiplies by qty (lineRevenue), so a 2-pack line is £170, not £340.
    cost: product.cost,
    retail: product.retail + aboveRrp,
    // Curaleaf's RRP, as a live order carries it from its quote, so screens can compare.
    suggestedRetail: product.retail,
  };
}

function linesTotal(lines: DemoLine[]) {
  return lines.reduce((total, [key, qty = 1, aboveRrp = 0]) => total + (TRAINING_PRODUCTS[key].retail + aboveRrp) * qty, 0);
}

type PackCounts = Pick<PrescriptionFulfilmentLine, 'ordered' | 'allocated' | 'shipped' | 'received' | 'collected'>;

function fulfilment(productId: string, counts: PackCounts): PrescriptionFulfilmentLine {
  const remaining = Math.max(0, counts.ordered - Math.max(counts.shipped, counts.allocated));
  return {
    productId,
    requested: counts.ordered,
    sent: counts.shipped,
    supplierReportedOrdered: counts.ordered,
    remaining,
    returned: 0,
    backordered: false,
    quantityMismatch: false,
    cancelledRemainder: 0,
    remainingExpected: remaining,
    ...counts,
  };
}

function sandboxEnquiry(organisationId: string, now: Date): PortalPendingEnquiryRecord {
  return {
    id: `training-enquiry-${organisationId}-e01`,
    submittedAt: at(now, 1, '19:12').toISOString(),
    caseReference: 'SBX-ENQ-01',
    displayStatus: 'New enquiry',
    opened: false,
    sourceType: 'future_pharmacy_qr',
    firstName: 'Alex',
    surname: 'Hart',
    dob: '1989-08-23',
    email: 'alex.hart@example.com',
    mobile: '07700 900120',
    postcode: 'LS7 3PD',
    conditions: ['Chronic pain'],
    primaryCondition: 'Chronic pain',
    triedTwoTreatments: true,
    psychiatricExclusion: false,
    heardAbout: 'Pharmacy QR link',
  };
}

/**
 * Status follows the live rules: a patient is referred until their first order is placed
 * with Curaleaf, then active, and inactive once 56 days pass with no payment.
 */
function liveStatus(patientId: string, orders: PatientOrder[], now: Date): PortalPatientRecord['status'] {
  const own = orders.filter(order => order.patientId === patientId);
  if (!own.some(order => order.prescriptions.some(rx => rx.placed))) return 'referred';
  const lastPaid = Math.max(...own.map(order => (order.payment.paidAt ? new Date(order.payment.paidAt).getTime() : 0)));
  return now.getTime() - lastPaid > INACTIVE_AFTER_DAYS * DAY ? 'inactive' : 'active';
}

function sandboxPatients(organisationId: string, orders: PatientOrder[], now: Date): PortalPatientRecord[] {
  return PATIENT_SLUGS.map((slug, index) => {
    const person = PATIENT_DIRECTORY[slug];
    const id = sandboxPatientId(organisationId, slug);
    const referredAt = at(now, person.referredDaysAgo, `${String(9 + (index % 8)).padStart(2, '0')}:${String((index * 7) % 60).padStart(2, '0')}`).toISOString();
    return {
      id,
      organisationId,
      firstName: person.firstName,
      surname: person.surname,
      dob: person.dob,
      email: `${person.firstName}.${person.surname}@example.com`.toLowerCase(),
      mobile: `07700 900${String(101 + index).padStart(3, '0')}`,
      address: person.street,
      postcode: person.postcode,
      status: liveStatus(id, orders, now),
      conditions: person.conditions,
      primaryCondition: person.conditions[0]!,
      referralSource: TRAINING_REFERRAL_SOURCE,
      marketingConsent: person.marketingConsent,
      triedTwoTreatments: true,
      psychiatricExclusion: false,
      heardAbout: person.heardAbout,
      createdAt: referredAt,
      updatedAt: referredAt,
    };
  });
}

function quote(patientPackPrice: string, wholesalePackPrice: string, inStock = true): CuraleafQuote {
  return {
    shippingPrice: '0.00',
    taxRate: '0',
    items: [{
      packId: TRAINING_PRODUCT.id,
      quantity: 1,
      inStock,
      stockStatus: inStock ? 'in_stock' : 'out_of_stock',
      wholesalePackPrice,
      patientPackPrice,
    }],
  };
}

function rx(id: number, status: Prescription['status'], lines: DemoLine[], issuedAt: Date, extras: Partial<Prescription> = {}): Prescription {
  return {
    id,
    entryMode: 'clinic',
    prescriber: TRAINING_PRESCRIBER.name,
    prescriberId: TRAINING_PRESCRIBER.id,
    issueDate: daysAgo(2, issuedAt).toISOString().slice(0, 10),
    copyFileName: 'Prescription copy.pdf',
    fileId: `training-file-${id}`,
    items: lines.map(lineItem),
    placed: false,
    purchaseOrderId: null,
    status,
    invoiceRef: null,
    trackingNumber: null,
    carrier: null,
    ...extras,
  };
}

/** How far Curaleaf has got: `ordered` is a purchase order its lab has not accepted yet. */
type Progress = 'ordered' | 'allocated' | 'shipped' | 'received' | 'collected';
const PROGRESS_ORDER: Progress[] = ['ordered', 'allocated', 'shipped', 'received', 'collected'];

/**
 * A prescription Curaleaf has accepted, with its pack counts and the times each step
 * happened. `progress` moves every line on together; `counts` overrides that for one line.
 */
function placedRx(
  id: number,
  status: Prescription['status'],
  lines: DemoLine[],
  progress: Progress,
  times: { placed: Date; shipped?: Date; received?: Date; ready?: Date },
  extras: Partial<Prescription> & { counts?: PackCounts } = {},
): Prescription {
  const { counts, ...rest } = extras;
  const reached = (step: Progress) => PROGRESS_ORDER.indexOf(progress) >= PROGRESS_ORDER.indexOf(step);
  const items = lines.map(lineItem);
  const perLine = items.map(item => counts ?? {
    ordered: item.qty,
    allocated: reached('allocated') ? item.qty : 0,
    shipped: reached('shipped') ? item.qty : 0,
    received: reached('received') ? item.qty : 0,
    collected: reached('collected') ? item.qty : 0,
  });
  const ordered = perLine.reduce((total, line) => total + line.ordered, 0);
  const allocated = perLine.reduce((total, line) => total + line.allocated, 0);
  const shipped = perLine.reduce((total, line) => total + line.shipped, 0);
  return rx(id, status, lines, times.placed, {
    placed: true,
    placedAt: times.placed,
    purchaseOrderId: `PO-SBX-${id}`,
    // Curaleaf's own states: nothing picked yet, part picked, every pack picked.
    purchaseOrderState: allocated === 0 ? 'CREATED' : allocated >= ordered ? 'FULLY_ALLOCATED' : 'PROCESSING',
    curaleafPrescriptionState: 'ACTIVE',
    dispatchStatus: shipped === 0 ? 'not_dispatched' : shipped < ordered ? 'partial' : 'complete',
    latestShipmentAt: shipped > 0 && times.shipped ? times.shipped.toISOString() : null,
    receivedItems: perLine.some(line => line.received > 0)
      ? items.map((item, index) => ({ productId: item.productId, quantityReceived: perLine[index]!.received }))
      : undefined,
    goodsInAt: perLine.some(line => line.received > 0) ? times.received ?? null : undefined,
    readyAt: status === 'ready' || status === 'collected' ? times.ready ?? times.received ?? null : undefined,
    fulfilmentLines: items.map((item, index) => fulfilment(item.productId, perLine[index]!)),
    ...rest,
  });
}

type Payment = PatientOrder['payment'];

function paid(id: number, takenAt: Date, amount: number, note: string, tender: Payment['manualTender'] = 'epos-card'): Payment {
  return {
    status: 'paid',
    route: 'pharmacy',
    amount,
    ref: `TILL-SBX-${id}`,
    sentAt: takenAt,
    paidAt: takenAt,
    manualTender: tender,
    manualReference: `TILL-SBX-${id}`,
    manualNotes: note,
    manualRecordedBy: null,
  };
}

function requested(id: number, sentAt: Date, amount: number, note: string): Payment {
  return { ...paid(id, sentAt, amount, note), status: 'sent', paidAt: null };
}

type OrderContext = { organisationId: string; patients: Record<PatientSlug, string>; now: Date };

function order(ctx: OrderContext, id: number, slug: PatientSlug, createdAt: Date, payment: Payment, prescriptions: Prescription[], extras: Partial<PatientOrder> = {}): PatientOrder {
  return {
    id,
    backendId: `sandbox-order-${id}`,
    orderNumber: `SBX-${id}`,
    organisationId: ctx.organisationId,
    patientId: ctx.patients[slug],
    date: createdAt,
    dispensingFee: 0,
    pharmacyDelivery: 0,
    pharmacyDeliveryAllowed: false,
    paymentRoute: 'manual',
    payment,
    // Server ids and the per-prescription refund flag, as every live order has them, so a
    // cancelled demo prescription resolves the way a live one does.
    prescriptions: prescriptions.map(rx => ({ ...rx, backendId: rx.backendId ?? `sandbox-rx-${rx.id}` })),
    prescriptionRefundsEnabled: true,
    ...extras,
  };
}

/**
 * A collected repeat from earlier months: paid at the counter, sent to Curaleaf a few
 * minutes later, delivered within the week and collected soon after.
 */
function collectedOrder(ctx: OrderContext, id: number, slug: PatientSlug, days: number, time: string, lines: DemoLine[], tender: Payment['manualTender'] = 'epos-card'): PatientOrder {
  const created = at(ctx.now, days, time);
  const takenAt = later(created, 6);
  const placed = later(takenAt, 4);
  return order(ctx, id, slug, created, paid(id, takenAt, linesTotal(lines), 'Repeat prescription. Collected.', tender), [
    placedRx(id * 10 + 1, 'collected', lines, 'collected', {
      placed,
      shipped: at(ctx.now, days - 2, '15:20'),
      received: at(ctx.now, days - 3, '09:35'),
      ready: at(ctx.now, days - 3, '09:40'),
    }),
  ], { curaleafApprovedAt: at(ctx.now, days - 1, '10:05') });
}

function sandboxOrders(organisationId: string, now: Date): PatientOrder[] {
  const patients = Object.fromEntries(PATIENT_SLUGS.map(slug => [slug, sandboxPatientId(organisationId, slug)])) as Record<PatientSlug, string>;
  const ctx: OrderContext = { organisationId, patients, now };
  const flower = TRAINING_PRODUCT.retail;
  const tick = (days: number, time: string, minutes = 0) => later(at(now, days, time), minutes);
  // The pharmacy prices this flower pack £5 above Curaleaf's RRP, so training shows "RRP … · +£5.00".
  // Order 101 is the latest flower order (after 113 at 15:20), so the catalogue's Your Price
  // reads its price too.
  const aboveRrp: DemoLine[] = [['flower', 1, 5]];

  // Today's board: one order in every lane the tour points at.
  const current: PatientOrder[] = [
    order(ctx, 101, 'jamie', tick(1, '15:45'), requested(101, tick(1, '15:45', 3), linesTotal(aboveRrp), 'Payment requested. Not yet received.'), [
      rx(1011, 'draft', aboveRrp, tick(1, '15:45')),
    ]),
    order(ctx, 102, 'riley', tick(2, '11:05'), paid(102, tick(2, '11:05', 5), TRAINING_PRODUCTS.oil.retail, 'Paid. Waiting for Curaleaf prescription check.'), [
      rx(1021, 'awaiting-approval', [['oil']], tick(2, '11:05'), { curaleafPrescriptionState: 'PENDING' }),
    ]),
    order(ctx, 103, 'avery', tick(5, '10:20'), paid(103, tick(5, '10:20', 6), linesTotal([['flower'], ['vape']]), 'Purchase order dispatched. Packs not yet received.'), [
      placedRx(1031, 'dispatched', [['flower'], ['vape']], 'shipped', { placed: tick(5, '10:20', 11), shipped: tick(2, '15:40') }),
    ], { curaleafApprovedAt: tick(4, '09:15') }),
    order(ctx, 104, 'taylor', tick(6, '09:48'), paid(104, tick(6, '09:48', 7), linesTotal([['vape', 2]]), 'Goods-in recorded. Waiting for the patient.'), [
      placedRx(1041, 'received', [['vape', 2]], 'received', { placed: tick(6, '09:48', 14), shipped: tick(3, '14:55'), received: tick(1, '09:30') }),
    ], { curaleafApprovedAt: tick(5, '10:40') }),
    order(ctx, 105, 'rowan', tick(16, '14:10'), paid(105, tick(16, '14:10', 8), TRAINING_PRODUCTS.oil.retail, 'Ready for collection. Patient reminded by phone.', 'cash'), [
      placedRx(1051, 'ready', [['oil']], 'received', { placed: tick(16, '14:10', 15), shipped: tick(14, '16:05'), received: tick(12, '10:05'), ready: tick(12, '10:06') }),
    ], { curaleafApprovedAt: tick(15, '09:20') }),
    order(ctx, 106, 'harper', tick(3, '12:30'), paid(106, tick(3, '12:30', 4), flower, 'Purchase order allocated. Curaleaf is preparing the packs.'), [
      placedRx(1061, 'processing', [['flower']], 'allocated', { placed: tick(3, '12:30', 10) }),
    ], { curaleafApprovedAt: tick(2, '09:50') }),
    order(ctx, 107, 'morgan', tick(14, '11:15'), paid(107, tick(14, '11:15', 5), flower * 2, 'Collected. Monthly repeat.'), [
      placedRx(1071, 'collected', [['flower', 2]], 'collected', { placed: tick(14, '11:15', 9), shipped: tick(12, '15:30'), received: tick(11, '09:40'), ready: tick(11, '09:45') }),
    ], { curaleafApprovedAt: tick(13, '10:10') }),
    order(ctx, 108, 'drew', tick(1, '10:02'), paid(108, tick(1, '10:02', 4), flower, 'Paid basket held for a patient-price change.'), [
      rx(1081, 'awaiting-approval', [['flower']], tick(1, '10:02')),
    ], {
      quoteReview: {
        status: 'required',
        type: 'patient_price_changed',
        fingerprint: 'sandbox-patient-price-changed',
        latestQuote: quote('95.00', '48.00'),
        differences: [{
          category: 'patient_price',
          field: 'patientPackPrice',
          packId: TRAINING_PRODUCT.id,
          previous: '8500',
          latest: '9500',
        }],
        checkedAt: tick(1, '10:07').toISOString(),
        patientDeltaPence: 1000,
      },
    }),
    order(ctx, 109, 'sage', tick(3, '13:20'), paid(109, tick(3, '13:20', 5), flower + 5, 'Curaleaf cancelled the purchase order. Refund or replace still needed.'), [
      placedRx(1091, 'cancelled', [['flower']], 'allocated', { placed: tick(3, '13:20', 12) }, {
        purchaseOrderState: 'CANCELLED',
        curaleafPrescriptionState: 'CANCELLED',
      }),
    ], {
      dispensingFee: 0,
      pharmacyDelivery: 5,
      pharmacyDeliveryAllowed: true,
      cancellation: {
        // What the Curaleaf poller writes when Curaleaf cancels the purchase order.
        status: 'resolution_required',
        reason: 'other',
        note: 'Supplier cancelled the purchase order.',
        requestedAt: tick(1, '11:25').toISOString(),
        requestedBy: null,
        paymentLinkStatus: 'not_applicable',
      },
    }),
    order(ctx, 110, 'quinn', tick(2, '15:00'), paid(110, tick(2, '15:00', 6), flower, 'Refund due. Add the refund reference when it is done.'), [
      placedRx(1101, 'cancelled', [['flower']], 'allocated', { placed: tick(2, '15:00', 12) }, {
        purchaseOrderState: 'CANCELLED',
        curaleafPrescriptionState: 'CANCELLED',
      }),
    ], {
      cancellation: {
        status: 'refund_required',
        reason: 'patient_request',
        note: 'Patient asked to cancel. Refund is still outstanding.',
        requestedAt: tick(1, '09:40').toISOString(),
        requestedBy: null,
        paymentLinkStatus: 'not_applicable',
      },
      refund: {
        id: 'sandbox-refund-110',
        status: 'pending_confirmation',
        amountPence: Math.round(flower * 100),
        method: 'pharmacy_manual',
        paymentReference: 'TILL-SBX-110',
        reason: 'patient_cancelled',
        resolution: 'cancel',
        requestedAt: tick(1, '09:42').toISOString(),
      },
    }),
    order(ctx, 111, 'blair', tick(4, '10:40'), paid(111, tick(4, '10:40', 5), flower * 2, 'Split delivery. One pack is in transit; the other is still with Curaleaf.'), [
      placedRx(1111, 'dispatched', [['flower', 2]], 'shipped', { placed: tick(4, '10:40', 10), shipped: tick(1, '14:15') }, {
        counts: { ordered: 2, allocated: 2, shipped: 1, received: 0, collected: 0 },
        dispatchStatus: 'partial',
      }),
    ], { curaleafApprovedAt: tick(3, '09:30') }),
    order(ctx, 112, 'ellis', tick(1, '09:20'), paid(112, tick(1, '09:20', 4), linesTotal([['flower'], ['oil']]), 'Paid. Prescription is ready to send to Curaleaf.'), [
      rx(1121, 'draft', [['flower'], ['oil']], tick(1, '09:20')),
    ]),
    // Purchase order sent, but Curaleaf's lab has not picked anything yet (PO CREATED).
    order(ctx, 113, 'taylor', tick(1, '15:20'), paid(113, tick(1, '15:20', 6), flower, 'Purchase order sent. Waiting for Curaleaf’s lab to accept it.'), [
      placedRx(1131, 'processing', [['flower']], 'ordered', { placed: tick(1, '15:20', 12) }),
    ]),
    // Two prescriptions that went different ways, so each gets its own card: one of the two
    // flower packs is on its way, and Curaleaf's lab turned the oil down before picking it.
    // A rejection reaches us as a cancelled purchase order; Curaleaf has no REJECTED state.
    // The cancellation fields match what the Curaleaf poller writes on a live order. The £5
    // delivery was paid once for both, so it stays with the flower if the oil is replaced.
    order(ctx, 114, 'morgan', tick(4, '11:30'), paid(114, tick(4, '11:30', 5), linesTotal([['flower', 2], ['oil']]) + 5, 'Two prescriptions. Curaleaf cancelled the oil; one flower pack is on its way.'), [
      placedRx(1141, 'dispatched', [['flower', 2]], 'shipped', { placed: tick(4, '11:30', 12), shipped: tick(1, '14:40') }, {
        counts: { ordered: 2, allocated: 2, shipped: 1, received: 0, collected: 0 },
        dispatchStatus: 'partial',
      }),
      placedRx(1142, 'cancelled', [['oil']], 'ordered', { placed: tick(4, '11:30', 14) }, {
        purchaseOrderState: 'CANCELLED',
        curaleafPrescriptionState: 'CANCELLED',
      }),
    ], {
      curaleafApprovedAt: tick(3, '09:30'),
      pharmacyDelivery: 5,
      pharmacyDeliveryAllowed: true,
      cancellation: {
        status: 'resolution_required',
        reason: 'other',
        note: 'Curaleaf cancelled the oil purchase order.',
        requestedAt: tick(1, '10:15').toISOString(),
        requestedBy: null,
        paymentLinkStatus: 'not_applicable',
      },
      curaleafCancellation: {
        status: 'confirmed',
        purchaseOrderId: 'PO-SBX-1142',
        requestedAt: tick(1, '10:15').toISOString(),
        confirmedAt: tick(1, '10:15').toISOString(),
      },
    }),
  ];

  // History: most of today's patients are regulars on a monthly repeat, so each has the
  // orders that came before, about a month apart. Sage, Drew, Jamie and Casey are new this
  // month. Jordan has not paid in months, so they show as inactive. All collected, so they
  // sit in patient records and Financials, not on today's board.
  const regulars: Array<[PatientSlug, DemoLine[], string, number[]]> = [
    ['morgan', [['flower', 2]], '11:05', [44, 74, 104, 134]],
    ['taylor', [['vape', 2]], '09:55', [36, 66, 96]],
    ['rowan', [['oil']], '15:20', [46, 76]],
    ['quinn', [['flower']], '13:45', [32, 62]],
    ['blair', [['flower', 2]], '10:35', [34, 64, 94]],
    ['avery', [['flower'], ['vape']], '10:15', [35]],
    ['harper', [['flower']], '12:25', [33, 63]],
    ['ellis', [['flower'], ['oil']], '09:25', [31]],
    ['riley', [['oil']], '11:10', [32, 62, 92]],
    ['jordan', [['flower']], '14:30', [155, 185]],
  ];
  let nextId = 115;
  const history = regulars.flatMap(([slug, lines, time, days]) => days.map((day, index) => (
    collectedOrder(ctx, nextId++, slug, day, time, lines, index % 3 === 2 ? 'cash' : 'epos-card')
  )));

  return [...current, ...history];
}

export function sandboxPortalPack(organisationId: string, now = new Date()) {
  const orders = sandboxOrders(organisationId, now);
  return {
    enquiry: sandboxEnquiry(organisationId, now),
    patients: sandboxPatients(organisationId, orders, now),
    orders,
  };
}

/** The demo Overview for the starting demo data. Pages work it out from the live demo state. */
export function sandboxOverviewSnapshot(organisationId: string, now = new Date(), name = 'Primary Branch'): PharmacyOverview {
  return sandboxOverviewForOrganisation({ id: organisationId, name, status: 'onboarding' }, now);
}

export function hydrateSandboxWorkspace(organisationId: string, now = new Date()): {
  crm: CRMPatient[];
  enquiries: ReturnType<typeof mapPortalEnquiryRecord>[];
  orders: PatientOrder[];
  overview: PharmacyOverview;
  nextIds: { patient: number; rx: number; order: number; submission: number; invoice: number };
} {
  const pack = sandboxPortalPack(organisationId, now);
  const crm = pack.patients.map(mapPortalPatientRecord);
  const enquiries = [mapPortalEnquiryRecord(organisationId, pack.enquiry)];
  return {
    crm,
    enquiries,
    orders: pack.orders,
    overview: sandboxOverview({ organisation: { id: organisationId, name: 'Primary Branch', status: 'onboarding' }, patients: crm, orders: pack.orders, enquiries, now }),
    nextIds: { patient: 2000, rx: 12000, order: 200, submission: 5, invoice: 4072 },
  };
}

export function sandboxOverviewForOrganisation(organisation: Pick<PharmacyTenant, 'id' | 'name' | 'status'>, now = new Date()): PharmacyOverview {
  const pack = hydrateSandboxWorkspace(organisation.id, now);
  return sandboxOverview({ organisation, patients: pack.crm, orders: pack.orders, enquiries: pack.enquiries, now });
}
