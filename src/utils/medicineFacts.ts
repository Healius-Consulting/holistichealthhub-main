import type { CatalogueItem, LineItem } from '../context/AppContext';
import { TRAINING_CATALOGUE } from '../training/sandboxPack';
import { formatPounds } from './pricing';

const PRODUCT_FORMS: Record<CatalogueItem['type'], string> = {
  flos: 'Flower',
  oil: 'Oil',
  vape: 'Vape cartridge',
  capsule: 'Capsules',
  lozenge: 'Lozenges',
  other: '',
};

const packs = (count: number) => `${count} pack${count === 1 ? '' : 's'}`;

/**
 * What the hover card on an ordered medicine says: what it is, then its price. Only facts
 * the order line or the Curaleaf catalogue actually hold; nothing is guessed, so a field
 * the catalogue has not supplied is left out rather than shown blank.
 */
export function medicineFacts(item: LineItem | undefined, catalogue: readonly CatalogueItem[]): Array<[string, string]> {
  if (!item) return [];
  const matches = (entry: CatalogueItem) => entry.id === item.productId || Boolean(item.formulaId && entry.formulaId === item.formulaId);
  // Demo medicines are never in the Curaleaf catalogue, so they bring their own entry.
  const product = catalogue.find(matches) ?? TRAINING_CATALOGUE.find(matches);
  const facts: Array<[string, string]> = [];
  const form = product ? PRODUCT_FORMS[product.type] : '';
  if (form) facts.push(['Form', form]);
  if (product?.packSize && product.unit) facts.push(['Pack size', `${product.packSize} ${product.unit}`]);
  if (item.retail > 0) {
    facts.push(['Price per pack', formatPounds(item.retail)]);
    if (item.qty > 1) facts.push(['Line total', `${formatPounds(item.retail * item.qty)} for ${packs(item.qty)}`]);
  }
  if (item.cost != null) facts.push(['Wholesale cost', `${formatPounds(item.cost)} a pack, ex VAT`]);
  if (product?.sku) facts.push(['SKU', product.sku]);
  return facts;
}
