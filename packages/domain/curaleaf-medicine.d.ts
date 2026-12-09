export interface CuraleafPackInput {
  packSize?: number | null;
  unit?: string | null;
  /** Curaleaf formulaForm, e.g. FLOS, OIL, VAPE_CARTRIDGE, CAPSULE. */
  form?: string | null;
}

export interface DescribedMedicine {
  /** Curaleaf's name with the strength and pack amount taken out. */
  name: string;
  /** "THC 27% · CBD <1%", or null when the name has no strength to read. */
  strength: string | null;
  /** "10 g", "30 ml", "1 cartridge · 1.2 g", or null when no pack size is known. */
  pack: string | null;
  /** The name exactly as Curaleaf wrote it. */
  curaleafName: string;
}

export function readCuraleafStrength(name: string): { strength: string | null; spans: Array<[number, number]> };
export function formatPackSize(packSize: number | null | undefined, unit?: string | null, form?: string | null): string | null;
export function describeMedicine(curaleafName: string, pack?: CuraleafPackInput): DescribedMedicine;
export function medicineDetailLine(described: Pick<DescribedMedicine, 'strength' | 'pack'>): string;
export function curaleafMedicineKey(name: string, packSize?: number | null): string;

export interface CuraleafListedMedicine {
  key: string;
  name: string;
  packSize: number;
  unit: string;
  form: string;
  skus: string[];
}

export function groupCuraleafProducts(
  products: ReadonlyArray<{ sku: string; name: string; packSize: number; unit: string; form: string }>,
): CuraleafListedMedicine[];
