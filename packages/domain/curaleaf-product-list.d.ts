export interface CuraleafListedProduct {
  sku: string;
  /** The product name exactly as Curaleaf's list writes it. */
  name: string;
  packSize: number;
  /** "g", "ml" or "count". */
  unit: string;
  /** Curaleaf formulaForm, read from the pack size and name: FLOS, OIL, VAPE_CARTRIDGE… */
  form: string;
  status: string;
}

export const CURALEAF_PRODUCT_LIST: {
  receivedAt: string;
  products: CuraleafListedProduct[];
};
