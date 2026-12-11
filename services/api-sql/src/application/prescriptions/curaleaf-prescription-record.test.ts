import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  asCuraleafPrescriptionState,
  livePurchaseOrderId,
  normalizeCuraleafPurchaseOrder,
  prescriptionUpdateFulfilmentStatus,
  stampCuraleafPrescriptionOnSnapshot,
} from './curaleaf-prescription-record.js';

describe('asCuraleafPrescriptionState', () => {
  it('does not invent a REJECTED prescription state', () => {
    assert.equal(asCuraleafPrescriptionState('REJECTED'), null);
    assert.equal(asCuraleafPrescriptionState('CANCELLED'), 'CANCELLED');
  });
});

describe('normalizeCuraleafPurchaseOrder', () => {
  it('fills CREATED, customer reference, and courier when the create response is only an id', () => {
    const normalized = normalizeCuraleafPurchaseOrder(
      { id: '7e1a8210-ba0d-48ae-8749-1f5ac2ec4100' },
      { customerReference: 'ORD-MT54WP94' },
    );
    assert.equal(normalized?.purchaseOrderState, 'CREATED');
    assert.equal(normalized?.state, 'CREATED');
    assert.equal(normalized?.customerReference, 'ORD-MT54WP94');
    assert.equal(normalized?.courier, null);
  });

  it('keeps the live Curaleaf purchase-order fields', () => {
    const normalized = normalizeCuraleafPurchaseOrder({
      id: '7e1a8210-ba0d-48ae-8749-1f5ac2ec4100',
      state: 'CREATED',
      customerReference: 'ORD-MT54WP94',
      courier: 'POLAR_SPEED',
    });
    assert.equal(normalized?.purchaseOrderState, 'CREATED');
    assert.equal(normalized?.customerReference, 'ORD-MT54WP94');
    assert.equal(normalized?.courier, 'POLAR_SPEED');
  });
});

describe('stampCuraleafPrescriptionOnSnapshot', () => {
  it('stores PO state, customer reference, and courier on the SQL snapshot', () => {
    const next = stampCuraleafPrescriptionOnSnapshot({
      curaleaf: {
        prescriptionId: 'b3b183b4-666d-4025-80c9-321a72789963',
        prescriberId: '1c2ccf78-1307-4233-b420-2348fd04065c',
        prescriptionState: 'ACTIVE',
      },
    }, {
      prescriptionId: 'b3b183b4-666d-4025-80c9-321a72789963',
      purchaseOrder: { id: '7e1a8210-ba0d-48ae-8749-1f5ac2ec4100' },
      customerReferenceFallback: 'ORD-MT54WP94',
    });
    const curaleaf = next.curaleaf as Record<string, unknown>;
    assert.equal(curaleaf.purchaseOrderId, '7e1a8210-ba0d-48ae-8749-1f5ac2ec4100');
    assert.equal(curaleaf.purchaseOrderState, 'CREATED');
    assert.equal(curaleaf.customerReference, 'ORD-MT54WP94');
    assert.equal(curaleaf.status, 'purchase_order_submitted');
  });

  it('keeps a live courier on the snapshot', () => {
    const next = stampCuraleafPrescriptionOnSnapshot({}, {
      purchaseOrder: {
        id: 'po-1',
        state: 'PROCESSING',
        customerReference: 'ORD-1',
        courier: 'POLAR_SPEED',
      },
    });
    const curaleaf = next.curaleaf as Record<string, unknown>;
    assert.equal(curaleaf.purchaseOrderState, 'PROCESSING');
    assert.equal(curaleaf.courier, 'POLAR_SPEED');
    assert.equal(curaleaf.customerReference, 'ORD-1');
  });

  it('stamps Curaleaf identity onto one prescription without cloning it onto the other', () => {
    const next = stampCuraleafPrescriptionOnSnapshot({
      prescriptions: [
        { id: '1', serialNumber: 'S1' },
        { id: '2', serialNumber: 'S2' },
      ],
    }, {
      prescriptionId: 'curaleaf-rx-2',
      purchaseOrder: { id: 'po-2' },
      rxKey: '2',
      customerReferenceFallback: 'ORD-1-r1',
    }) as Record<string, unknown>;
    const prescriptions = next.prescriptions as Array<Record<string, unknown>>;
    assert.equal(prescriptions[0]?.curaleafPrescriptionId, undefined);
    assert.equal(prescriptions[1]?.curaleafPrescriptionId, 'curaleaf-rx-2');
    const subOrders = next.curaleafSubOrders as Record<string, Record<string, unknown>>;
    assert.equal(subOrders['2']?.purchaseOrderId, 'po-2');
    assert.equal(subOrders['1'], undefined);
  });

  it('preserves three separately placed prescriptions and purchase orders', () => {
    let snapshot: unknown = {
      prescriptions: [
        { id: '1', serialNumber: 'MultiTest1' },
        { id: '2', serialNumber: 'MultiTest2' },
        { id: '3', serialNumber: 'MultiTest3' },
      ],
    };
    for (const [index, key] of ['1', '2', '3'].entries()) {
      snapshot = stampCuraleafPrescriptionOnSnapshot(snapshot, {
        rxKey: key,
        prescriptionId: `curaleaf-rx-${key}`,
        purchaseOrder: { id: `po-${key}` },
        customerReferenceFallback: index === 0 ? 'ORD-MTDQOYO5-204A222B97' : `ORD-MTDQOYO5-204A222B97-r${index}`,
      });
    }

    const subOrders = (snapshot as Record<string, unknown>).curaleafSubOrders as Record<string, Record<string, unknown>>;
    assert.deepEqual(Object.fromEntries(Object.entries(subOrders).map(([key, value]) => [key, {
      prescriptionId: value.prescriptionId,
      purchaseOrderId: value.purchaseOrderId,
      customerReference: value.customerReference,
    }])), {
      1: { prescriptionId: 'curaleaf-rx-1', purchaseOrderId: 'po-1', customerReference: 'ORD-MTDQOYO5-204A222B97' },
      2: { prescriptionId: 'curaleaf-rx-2', purchaseOrderId: 'po-2', customerReference: 'ORD-MTDQOYO5-204A222B97-r1' },
      3: { prescriptionId: 'curaleaf-rx-3', purchaseOrderId: 'po-3', customerReference: 'ORD-MTDQOYO5-204A222B97-r2' },
    });
  });

  it('refuses to guess Prescription 1 when a multi-prescription update has no key', () => {
    assert.throws(() => stampCuraleafPrescriptionOnSnapshot({
      prescriptions: [
        { id: '1', serialNumber: 'PT1', items: [{ productId: 'same-pack' }] },
        { id: '2', serialNumber: 'PT2', items: [{ productId: 'different-pack' }] },
        { id: '3', serialNumber: 'PT3', items: [{ productId: 'same-pack' }] },
      ],
    }, {
      prescriptionId: 'curaleaf-rx-3',
      purchaseOrder: { id: 'po-3' },
    }), /explicit prescription key/i);
  });
});

describe('a placed purchase order outlives its prescription', () => {
  // The 12 Nov 2026 UAT orders: placed at Curaleaf on 19 Nov, prescriptions expired on
  // 10 Dec (28 days), and every order dropped into Needs Action while Curaleaf still held
  // the purchase order.
  const placed = {
    prescriptions: [{ id: 'rx-a', serialNumber: 'PBUAT26111201', issueDate: '2026-11-12' }],
    curaleaf: {
      purchaseOrderId: 'po-1', id: 'po-1', state: 'CREATED', purchaseOrderState: 'CREATED',
      status: 'purchase_order_submitted', prescriptionId: 'cl-rx-1', prescriptionState: 'ACTIVE',
    },
    curaleafSubOrders: {
      'rx-a': {
        purchaseOrderId: 'po-1', id: 'po-1', state: 'CREATED', purchaseOrderState: 'CREATED',
        status: 'purchase_order_submitted', prescriptionId: 'cl-rx-1', prescriptionState: 'ACTIVE',
      },
    },
  };

  it('records EXPIRED but keeps the order submitted with its purchase order', () => {
    const next = stampCuraleafPrescriptionOnSnapshot(placed, {
      prescriptionId: 'cl-rx-1', prescriptionState: 'EXPIRED', purchaseOrder: null, rxKey: 'rx-a',
    }) as Record<string, any>;
    assert.equal(next.curaleaf.status, 'purchase_order_submitted');
    assert.equal(next.curaleaf.prescriptionState, 'EXPIRED');
    assert.equal(next.curaleaf.purchaseOrderId, 'po-1');
    assert.equal(next.curaleafSubOrders['rx-a'].purchaseOrderId, 'po-1');
  });

  it('leaves fulfilment alone while Curaleaf holds a live purchase order', () => {
    for (const state of ['EXPIRED', 'FULFILLED', 'ACTIVE', 'PENDING']) {
      assert.equal(prescriptionUpdateFulfilmentStatus(placed, 'rx-a', state), undefined, state);
    }
    assert.equal(livePurchaseOrderId(placed, 'rx-a'), 'po-1');
  });

  it('still closes an expired prescription that was never placed', () => {
    const unplaced = { prescriptions: [{ id: 'rx-a', serialNumber: 'S1' }], curaleaf: { prescriptionId: 'cl-rx-1' } };
    assert.equal(livePurchaseOrderId(unplaced, 'rx-a'), null);
    assert.equal(prescriptionUpdateFulfilmentStatus(unplaced, 'rx-a', 'EXPIRED'), 'EXCEPTION');
    assert.equal(prescriptionUpdateFulfilmentStatus(unplaced, 'rx-a', 'ACTIVE'), 'SUPPLIER_PENDING');
    const next = stampCuraleafPrescriptionOnSnapshot(unplaced, {
      prescriptionId: 'cl-rx-1', prescriptionState: 'EXPIRED', rxKey: 'rx-a',
    }) as Record<string, any>;
    assert.equal(next.curaleaf.status, 'prescription_closed');
  });

  it('treats a cancelled purchase order as gone', () => {
    const cancelled = {
      ...placed,
      curaleafSubOrders: { 'rx-a': { ...placed.curaleafSubOrders['rx-a'], state: 'CANCELLED', purchaseOrderState: 'CANCELLED' } },
    };
    assert.equal(livePurchaseOrderId(cancelled, 'rx-a'), null);
    assert.equal(prescriptionUpdateFulfilmentStatus(cancelled, 'rx-a', 'EXPIRED'), 'EXCEPTION');
  });

  it('judges each prescription on its own purchase order', () => {
    const multi = {
      prescriptions: [{ id: '1', serialNumber: 'S1' }, { id: '2', serialNumber: 'S2' }],
      curaleaf: { purchaseOrderId: 'po-1', purchaseOrderState: 'CREATED' },
      curaleafSubOrders: { 1: { purchaseOrderId: 'po-1', purchaseOrderState: 'CREATED' } },
    };
    assert.equal(livePurchaseOrderId(multi, '1'), 'po-1');
    assert.equal(livePurchaseOrderId(multi, '2'), null);
    assert.equal(prescriptionUpdateFulfilmentStatus(multi, '2', 'EXPIRED'), 'EXCEPTION');
  });

  it('reads older single-prescription orders that only kept the root record', () => {
    const legacy = { prescriptions: [{ serialNumber: 'S1' }], curaleaf: { purchaseOrderId: 'po-9', purchaseOrderState: 'CREATED' } };
    assert.equal(livePurchaseOrderId(legacy), 'po-9');
  });
});
