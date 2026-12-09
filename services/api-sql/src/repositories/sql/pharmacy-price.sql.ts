import { dataConnect } from '../../bootstrap/firebase.js';
import type { PharmacyPriceInput, PharmacyPriceRecord, PharmacyPriceRepositoryPort } from '../ports/pharmacy-price.port.js';

const LIST_GQL = `
  query ListPharmacyPrices($organisationId: UUID!) {
    pharmacyPrices(where: { organisationId: { eq: $organisationId } }, limit: 5000) {
      packId formulaId patientPricePence setAt
    }
  }
`;

const UPSERT_GQL = `
  mutation UpsertPharmacyPrice(
    $organisationId: UUID!
    $packId: String!
    $formulaId: String
    $patientPricePence: Int64!
    $setAt: Timestamp!
  ) {
    pharmacyPrice_upsert(data: {
      organisationId: $organisationId
      packId: $packId
      formulaId: $formulaId
      patientPricePence: $patientPricePence
      setAt: $setAt
    })
  }
`;

/** One price per pack: the last line given for a pack wins, and lines without a price are left out. */
export function pricesToSave(lines: readonly PharmacyPriceInput[]): PharmacyPriceInput[] {
  const byPack = new Map<string, PharmacyPriceInput>();
  for (const line of lines) {
    const packId = String(line.packId ?? '').trim();
    const pence = Math.round(Number(line.patientPricePence));
    if (!packId || !Number.isFinite(pence) || pence <= 0) continue;
    byPack.set(packId, { packId, formulaId: line.formulaId ?? null, patientPricePence: pence });
  }
  return [...byPack.values()];
}

export class SqlPharmacyPriceRepository implements PharmacyPriceRepositoryPort {
  async listForBranch(organisationId: string): Promise<PharmacyPriceRecord[]> {
    const result = await dataConnect.executeGraphql<{ pharmacyPrices: Array<PharmacyPriceRecord & { patientPricePence: number | string }> }, any>(
      LIST_GQL,
      { variables: { organisationId } },
    );
    return (result.data.pharmacyPrices ?? []).map(row => ({ ...row, patientPricePence: Number(row.patientPricePence) }));
  }

  async upsertMany(organisationId: string, lines: readonly PharmacyPriceInput[], setAt: string): Promise<number> {
    const prices = pricesToSave(lines);
    for (const price of prices) {
      await dataConnect.executeGraphql(UPSERT_GQL, {
        variables: { organisationId, packId: price.packId, formulaId: price.formulaId ?? null, patientPricePence: price.patientPricePence, setAt },
      });
    }
    return prices.length;
  }
}
