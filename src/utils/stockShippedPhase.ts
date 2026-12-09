import type { Prescription } from '../context/AppContext';
import { prescriptionIsCancelled } from './orderStage';

export type StockShippedArrivingLine = { productId: string; packs: number };

export type StockShippedPhase = {
  /** The consignment to check in next, when Curaleaf has given it an id. */
  shipmentId?: string;
  /** Medicines in the parcel, with the packs of each, for the goods-in check. */
  arriving: StockShippedArrivingLine[];
  arrivingPacks: number;
  totalPacks: number;
  /** Packs already checked in from an earlier parcel. */
  receivedPacks: number;
  /** Packs Curaleaf has not shipped yet (split delivery). */
  stillWithCuraleafPacks: number;
  /** Packs on their way in another parcel, after this one. */
  otherParcelPacks: number;
  /** Per medicine, the packs that are not in this parcel and not checked in yet. */
  stillToCome: StockShippedArrivingLine[];
};

const CHECKED_IN_STATES = ['received', 'partially_received', 'ready_for_collection', 'collected'];

/** Packs the pharmacy should end up with for one medicine: the order less anything Curaleaf cancelled. */
export function expectedPacks(prescription: Prescription, productId: string, qty: number) {
  const line = prescription.fulfilmentLines?.find(candidate => candidate.productId === productId);
  const ordered = line?.requested || line?.ordered || qty;
  return Math.max(0, ordered - (line?.cancelledRemainder ?? 0));
}

/**
 * A parcel to check in: packs are with the courier and goods-in has not recorded them.
 * With more than one consignment on its way, this is the first one not checked in.
 * Returns null when nothing is in transit.
 */
export function stockShippedPhase(prescription: Prescription): StockShippedPhase | null {
  if (!prescription.purchaseOrderId || prescriptionIsCancelled(prescription)) return null;
  const lines = prescription.fulfilmentLines ?? [];
  const shipmentIds = prescription.shipmentIds?.length
    ? prescription.shipmentIds
    : prescription.shipmentId ? [prescription.shipmentId] : [];

  // Packs shipped but not checked in, per medicine. Older records have no pack lines:
  // a dispatched status then means the whole order is on its way.
  const inTransitFor = (productId: string, qty: number) => {
    if (!lines.length) {
      if (prescription.status !== 'dispatched') return 0;
      const received = prescription.receivedItems?.find(item => item.productId === productId)?.quantityReceived ?? 0;
      return Math.max(0, qty - received);
    }
    const line = lines.find(candidate => candidate.productId === productId);
    return Math.max(0, (line?.shipped ?? 0) - (line?.received ?? 0));
  };
  const receivedFor = (productId: string) => {
    if (!lines.length) return prescription.receivedItems?.find(item => item.productId === productId)?.quantityReceived ?? 0;
    return lines.find(candidate => candidate.productId === productId)?.received ?? 0;
  };
  const inTransitPacks = prescription.items.reduce((sum, item) => sum + inTransitFor(item.productId, item.qty), 0);
  if (inTransitPacks < 1) return null;

  const openShipmentId = shipmentIds.find(id => !CHECKED_IN_STATES.includes(prescription.shipmentStates?.[id] ?? ''));
  const shipment = openShipmentId
    ? prescription.shipments?.find(candidate => candidate.id === openShipmentId)
    : shipmentIds.length ? undefined : prescription.shipments?.[0];
  const arriving = prescription.items.map(item => {
    const fromManifest = shipment?.items
      ?.filter(shipped => shipped.productId === item.productId)
      .reduce((sum, shipped) => sum + Number(shipped.packCount || 0), 0) ?? 0;
    return { productId: item.productId, packs: fromManifest > 0 ? fromManifest : inTransitFor(item.productId, item.qty) };
  }).filter(line => line.packs > 0);
  const arrivingPacks = arriving.reduce((sum, line) => sum + line.packs, 0);
  if (arrivingPacks < 1) return null;

  const totalPacks = prescription.items.reduce((sum, item) => sum + expectedPacks(prescription, item.productId, item.qty), 0);
  const receivedPacks = prescription.items.reduce((sum, item) => sum + receivedFor(item.productId), 0);
  const stillToCome = prescription.items.map(item => ({
    productId: item.productId,
    packs: Math.max(0, expectedPacks(prescription, item.productId, item.qty)
      - receivedFor(item.productId)
      - (arriving.find(line => line.productId === item.productId)?.packs ?? 0)),
  })).filter(line => line.packs > 0);
  const shippedPacks = receivedPacks + inTransitPacks;

  return {
    shipmentId: openShipmentId,
    arriving,
    arrivingPacks,
    totalPacks: Math.max(totalPacks, receivedPacks + arrivingPacks),
    receivedPacks,
    stillWithCuraleafPacks: Math.max(0, totalPacks - shippedPacks),
    otherParcelPacks: Math.max(0, inTransitPacks - arrivingPacks),
    stillToCome,
  };
}

/** One medicine in the goods-in check: its packs in this parcel and those still to follow. */
export type ParcelCheckRow = { productId: string; inParcel: number; toFollow: number };

/**
 * The goods-in check lists each medicine once. A split delivery puts the same medicine in
 * this parcel and in a later one, so the two lists are merged by medicine: what is in this
 * parcel first, in its order, then anything that comes only later.
 */
export function parcelCheckRows(parcel: Pick<StockShippedPhase, 'arriving' | 'stillToCome'>): ParcelCheckRow[] {
  const rows = new Map<string, ParcelCheckRow>();
  const row = (productId: string) => {
    let found = rows.get(productId);
    if (!found) rows.set(productId, (found = { productId, inParcel: 0, toFollow: 0 }));
    return found;
  };
  for (const line of parcel.arriving) if (line.packs > 0) row(line.productId).inParcel += line.packs;
  for (const line of parcel.stillToCome) if (line.packs > 0) row(line.productId).toFollow += line.packs;
  return [...rows.values()];
}
