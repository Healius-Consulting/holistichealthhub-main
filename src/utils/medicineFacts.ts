import type { CatalogueItem, LineItem } from '../context/AppContext';
import { TRAINING_CATALOGUE } from '../training/sandboxPack';
import { formatPounds } from './pricing';
import { describeCatalogueMedicine } from './medicineLabel';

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
 * The catalogue entry for an order line, matched on pack id or formula. Demo medicines are
 * never in the Curaleaf catalogue, so they bring their own entry.
 */
export function catalogueEntryFor(
  item: Pick<LineItem, 'productId' | 'formulaId'> | undefined,
  catalogue: readonly CatalogueItem[],
): CatalogueItem | undefined {
  if (!item) return undefined;
  const matches = (entry: CatalogueItem) => entry.id === item.productId || Boolean(item.formulaId && entry.formulaId === item.formulaId);
  return catalogue.find(matches) ?? TRAINING_CATALOGUE.find(matches);
}

/**
 * What the hover card on an ordered medicine says: what it is, then its price. Only facts
 * the order line or the Curaleaf catalogue actually hold; nothing is guessed, so a field
 * the catalogue has not supplied is left out rather than shown blank.
 */
export function medicineFacts(
  item: LineItem | undefined,
  catalogue: readonly CatalogueItem[],
  /** Every SKU Curaleaf lists this medicine under, from its product list. */
  listedSkus: readonly string[] = [],
): Array<[string, string]> {
  if (!item) return [];
  const product = catalogueEntryFor(item, catalogue);
  const described = describeCatalogueMedicine(product?.name || item.name, product);
  const facts: Array<[string, string]> = [];
  const form = product ? PRODUCT_FORMS[product.type] : '';
  if (form) facts.push(['Form', form]);
  if (described.strength) facts.push(['Strength', described.strength]);
  if (product?.packSize && described.pack) facts.push(['Pack size', described.pack]);
  if (item.retail > 0) {
    facts.push(['Price per pack', formatPounds(item.retail)]);
    if (item.qty > 1) facts.push(['Line total', `${formatPounds(item.retail * item.qty)} for ${packs(item.qty)}`]);
  }
  if (item.cost != null) facts.push(['Wholesale cost', `${formatPounds(item.cost)} a pack, ex VAT`]);
  const skus = product?.sku ? [product.sku] : [...listedSkus];
  if (skus.length) facts.push([skus.length === 1 ? 'SKU' : 'SKUs', skus.join(', ')]);
  // The name above is shortened; the hover keeps Curaleaf's own wording for checking a script.
  if (described.curaleafName && described.curaleafName !== described.name) facts.push(['Curaleaf name', described.curaleafName]);
  return facts;
}
