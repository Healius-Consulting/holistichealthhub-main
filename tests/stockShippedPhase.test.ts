import assert from 'node:assert/strict';
import test from 'node:test';
import { parcelCheckRows, stockShippedPhase } from '../src/utils/stockShippedPhase.ts';
import type { Prescription } from '../src/context/AppContext.tsx';

function rx(overrides: { ordered?: number; shipped?: number; received?: number } & Partial<Prescription> = {}): Prescription {
  const { ordered = 1, shipped = 1, received = 0, ...rest } = overrides;
  return {
    id: 1,
    items: [{ productId: 'p1', name: 'Curaleaf flower 10g', qty: ordered, retail: 85, cost: 42 }],
    placed: true,
    purchaseOrderId: 'PO-1',
    status: 'dispatched',
    fulfilmentLines: [{ productId: 'p1', ordered, requested: ordered, allocated: ordered, shipped, received, collected: 0, remaining: 0 }],
    ...rest,
  } as unknown as Prescription;
}

test('every pack on its way: the whole order is arriving', () => {
  const phase = stockShippedPhase(rx());
  assert.deepEqual(phase && { arriving: phase.arrivingPacks, total: phase.totalPacks, left: phase.stillWithCuraleafPacks }, { arriving: 1, total: 1, left: 0 });
});

test('split delivery: one pack arriving, one still with Curaleaf', () => {
  const phase = stockShippedPhase(rx({ ordered: 2, shipped: 1 }));
  assert.equal(phase?.arrivingPacks, 1);
  assert.equal(phase?.stillWithCuraleafPacks, 1);
  assert.deepEqual(phase?.stillToCome, [{ productId: 'p1', packs: 1 }]);
});

test('the consignment manifest wins over the fulfilment line', () => {
  const phase = stockShippedPhase(rx({ ordered: 3, shipped: 3, shipmentId: 's1', shipments: [{ id: 's1', items: [{ productId: 'p1', packCount: 2 }] }] } as Partial<Prescription>));
  assert.equal(phase?.arrivingPacks, 2);
  assert.equal(phase?.shipmentId, 's1');
});

test('no parcel when nothing is in transit', () => {
  assert.equal(stockShippedPhase(rx({ shipped: 0 })), null, 'nothing shipped yet');
  assert.equal(stockShippedPhase(rx({ received: 1 })), null, 'already checked in');
  assert.equal(stockShippedPhase(rx({ purchaseOrderId: null })), null, 'no Curaleaf PO');
  assert.equal(stockShippedPhase(rx({ status: 'cancelled' })), null, 'cancelled');
});

test('second parcel after a part check-in: only the open consignment is arriving', () => {
  const phase = stockShippedPhase(rx({
    ordered: 3,
    shipped: 3,
    received: 1,
    shipmentIds: ['s1', 's2'],
    shipmentStates: { s1: 'ready_for_collection', s2: 'dispatched_to_pharmacy' },
    shipments: [{ id: 's1', items: [{ productId: 'p1', packCount: 1 }] }, { id: 's2', items: [{ productId: 'p1', packCount: 2 }] }],
  } as Partial<Prescription>));
  assert.equal(phase?.shipmentId, 's2');
  assert.equal(phase?.arrivingPacks, 2);
  assert.equal(phase?.receivedPacks, 1);
  assert.equal(phase?.stillWithCuraleafPacks, 0);
  assert.deepEqual(phase?.stillToCome, []);
});

test('older records without pack lines: a dispatched order is all arriving', () => {
  const phase = stockShippedPhase(rx({ fulfilmentLines: [] } as Partial<Prescription>));
  assert.equal(phase?.arrivingPacks, 1);
});

test('the parcel check lists a medicine once, with what is in this parcel and what follows', () => {
  assert.deepEqual(
    parcelCheckRows({ arriving: [{ productId: 'flower', packs: 1 }], stillToCome: [{ productId: 'flower', packs: 1 }] }),
    [{ productId: 'flower', inParcel: 1, toFollow: 1 }],
  );
});

test('a medicine that comes only later is listed after those in this parcel', () => {
  assert.deepEqual(
    parcelCheckRows({
      arriving: [{ productId: 'oil', packs: 2 }],
      stillToCome: [{ productId: 'flower', packs: 1 }, { productId: 'oil', packs: 0 }],
    }),
    [{ productId: 'oil', inParcel: 2, toFollow: 0 }, { productId: 'flower', inParcel: 0, toFollow: 1 }],
  );
});
