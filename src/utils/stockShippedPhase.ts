import type { Prescription } from '../context/AppContext';
import { prescriptionIsCancelled } from './orderStage';

export type StockShippedArrivingLine = { productId: string; packs: number };

export type StockShippedPhase = {
  /** The one consignment on its way, when Curaleaf has given it an id. */
  shipmentId?: string;
  /** Medicines in the parcel, with the packs of each, for the goods-in check. */
  arriving: StockShippedArrivingLine[];
  arrivingPacks: number;
  totalPacks: number;
  /** Packs Curaleaf has not shipped yet (split delivery). */
  stillWithCuraleafPacks: number;
  /** Per medicine, the packs that are not in this parcel and will come separately. */
  stillToCome: StockShippedArrivingLine[];
};

/**
 * The Stock Shipped phase of the order dialog: packs are with the courier and none has
 * been checked in yet. Returns null for every other phase, and for orders with more than
 * one consignment or a part check-in, which keep the older layout for now.
 */
export function stockShippedPhase(prescription: Prescription): StockShippedPhase | null {
  if (!prescription.purchaseOrderId || prescriptionIsCancelled(prescription)) return null;
  const shipmentIds = prescription.shipmentIds?.length
    ? prescription.shipmentIds
    : prescription.shipmentId ? [prescription.shipmentId] : [];
  if (shipmentIds.length > 1) return null;

  const lines = prescription.fulfilmentLines ?? [];
  const received = lines.reduce((sum, line) => sum + (line.received ?? 0), 0)
    + (prescription.receivedItems ?? []).reduce((sum, item) => sum + (item.quantityReceived ?? 0), 0);
  if (received > 0) return null;

  const shipment = shipmentIds[0]
    ? prescription.shipments?.find(candidate => candidate.id === shipmentIds[0])
    : prescription.shipments?.[0];
  const arriving = prescription.items.map(item => {
    const fromShipment = shipment?.items
      ?.filter(shipped => shipped.productId === item.productId)
      .reduce((sum, shipped) => sum + Number(shipped.packCount || 0), 0) ?? 0;
    const line = lines.find(candidate => candidate.productId === item.productId);
    return { productId: item.productId, packs: fromShipment > 0 ? fromShipment : (line?.shipped ?? 0) };
  }).filter(line => line.packs > 0);
  const arrivingPacks = arriving.reduce((sum, line) => sum + line.packs, 0);
  if (arrivingPacks < 1) return null;

  const expectedFor = (productId: string, qty: number) => {
    const line = lines.find(candidate => candidate.productId === productId);
    const ordered = line?.requested || line?.ordered || qty;
    return Math.max(0, ordered - (line?.cancelledRemainder ?? 0));
  };
  const totalPacks = prescription.items.reduce((sum, item) => sum + expectedFor(item.productId, item.qty), 0);
  const stillToCome = prescription.items.map(item => ({
    productId: item.productId,
    packs: Math.max(0, expectedFor(item.productId, item.qty) - (arriving.find(line => line.productId === item.productId)?.packs ?? 0)),
  })).filter(line => line.packs > 0);

  return {
    shipmentId: shipmentIds[0],
    arriving,
    arrivingPacks,
    totalPacks: Math.max(totalPacks, arrivingPacks),
    stillWithCuraleafPacks: Math.max(0, totalPacks - arrivingPacks),
    stillToCome,
  };
}
