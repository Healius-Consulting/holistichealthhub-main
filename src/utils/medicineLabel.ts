import { describeMedicine, medicineDetailLine, type DescribedMedicine } from '@hhh/domain/curaleaf-medicine';
import type { CatalogueItem } from '../context/AppContext';

export type { DescribedMedicine };

type PackSource = Pick<CatalogueItem, 'packSize' | 'unit' | 'form' | 'type'> | null | undefined;

/** Curaleaf's form for a catalogue entry: the raw formulaForm, else one read from its type. */
function formFor(entry: PackSource): string | undefined {
  if (!entry) return undefined;
  if (entry.form) return entry.form;
  return entry.type === 'vape' ? 'VAPE_CARTRIDGE' : entry.type === 'capsule' ? 'CAPSULE' : entry.type === 'lozenge' ? 'PASTILLE' : undefined;
}

/** Name, strength and pack size for a medicine, with its pack from the catalogue when known. */
export function describeCatalogueMedicine(name: string, entry?: PackSource): DescribedMedicine {
  return describeMedicine(name, entry ? { packSize: entry.packSize, unit: entry.unit, form: formFor(entry) } : {});
}

export { medicineDetailLine };
