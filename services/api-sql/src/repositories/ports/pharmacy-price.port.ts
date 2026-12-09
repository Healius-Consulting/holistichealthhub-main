/** A branch's current patient price for one Curaleaf pack. */
export interface PharmacyPriceRecord {
  packId: string;
  formulaId: string | null;
  patientPricePence: number;
  setAt: string;
}

export interface PharmacyPriceInput {
  packId: string;
  formulaId?: string | null;
  patientPricePence: number;
}

export interface PharmacyPriceRepositoryPort {
  /** The branch's prices. Always scoped to one branch: there is no cross-branch read. */
  listForBranch(organisationId: string): Promise<PharmacyPriceRecord[]>;
  /** Saves each priced line as the branch's price for its pack, newest wins. Zero prices are skipped. */
  upsertMany(organisationId: string, lines: readonly PharmacyPriceInput[], setAt: string): Promise<number>;
}
