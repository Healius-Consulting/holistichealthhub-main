import { useEffect, useState } from 'react';
import { curaleafMedicineKey, groupCuraleafProducts, type CuraleafListedMedicine } from '@hhh/domain/curaleaf-medicine';
import type { CatalogueItem } from '../context/AppContext';
import { catalogueType } from './mapCuraleafCatalogue';

export interface CuraleafProductList {
  receivedAt: string;
  /** One entry per medicine; `skus` holds every SKU Curaleaf lists it under. */
  medicines: CuraleafListedMedicine[];
  skusByKey: Map<string, string[]>;
}

let loading: Promise<CuraleafProductList> | null = null;

/**
 * Curaleaf's product list (877 SKUs, about 120 KB) is only needed by the Catalogue and the
 * medicine hover card, so it loads on first use rather than with every page.
 */
export function loadCuraleafProductList(): Promise<CuraleafProductList> {
  loading ??= import('@hhh/domain/curaleaf-product-list').then(({ CURALEAF_PRODUCT_LIST }) => {
    const medicines = groupCuraleafProducts(CURALEAF_PRODUCT_LIST.products);
    return {
      receivedAt: CURALEAF_PRODUCT_LIST.receivedAt,
      medicines,
      skusByKey: new Map(medicines.map(medicine => [medicine.key, medicine.skus])),
    };
  }).catch(error => {
    loading = null;
    throw error;
  });
  return loading;
}

export function useCuraleafProductList(enabled = true): CuraleafProductList | null {
  const [list, setList] = useState<CuraleafProductList | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    loadCuraleafProductList()
      .then(loaded => { if (!cancelled) setList(loaded); })
      .catch(error => console.warn('Curaleaf product list did not load:', error));
    return () => { cancelled = true; };
  }, [enabled]);
  return list;
}

/** Every SKU Curaleaf lists a catalogue medicine under: its own, else a match on name and pack. */
export function skusForCatalogueItem(item: Pick<CatalogueItem, 'name' | 'packSize' | 'sku'>, list: CuraleafProductList | null): string[] {
  const own = item.sku?.trim();
  if (own) return [own];
  return list?.skusByKey.get(curaleafMedicineKey(item.name, item.packSize)) ?? [];
}

/** A listed medicine as a catalogue row: no id to order with, and no prices until live. */
export function listedMedicineAsCatalogueItem(medicine: CuraleafListedMedicine): CatalogueItem {
  return {
    id: `listed:${medicine.key}`,
    name: medicine.name,
    cost: null,
    retail: 0,
    availability: 'unknown',
    type: catalogueType(medicine.form),
    form: medicine.form,
    unit: medicine.unit,
    packSize: medicine.packSize,
    supplierState: 'LISTED',
    sku: medicine.skus[0] ?? null,
  };
}
