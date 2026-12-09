/**
 * One-off: fills PharmacyPrice from the orders each branch has already sent for payment,
 * so "Your Price" and new orders start from the branch's latest price straight away.
 *
 *   npx tsx src/migration/backfill-pharmacy-prices.ts           # dry run: counts only
 *   npx tsx src/migration/backfill-pharmacy-prices.ts --apply   # writes
 *
 * Reads order lines with their order's branch, status, date and replacement marker. No
 * patient fields. Safe to re-run: each branch and pack gets its newest eligible price.
 */
import { dataConnect } from '../bootstrap/firebase.js';
import { SqlPharmacyPriceRepository } from '../repositories/sql/pharmacy-price.sql.js';

const PAGE = 1000;

const LINES_GQL = `
  query BackfillPharmacyPriceLines($limit: Int!, $offset: Int!) {
    orderLines(orderBy: [{ createdAt: ASC }, { id: ASC }], limit: $limit, offset: $offset) {
      packId formulaId fixedPatientPricePence
      order { id organisationId status paymentStatus createdAt submittedAt quoteSnapshot }
    }
  }
`;

export type BackfillLine = {
  packId: string;
  formulaId: string | null;
  fixedPatientPricePence: number | string;
  order: {
    id: string;
    organisationId: string;
    status: string;
    paymentStatus: string;
    createdAt: string;
    submittedAt: string | null;
    quoteSnapshot: unknown;
  };
};

export type BranchPrice = { packId: string; formulaId: string | null; patientPricePence: number; setAt: string };

function isPaidReplacement(snapshot: unknown): boolean {
  const redo = snapshot && typeof snapshot === 'object' ? (snapshot as { redoContext?: { isPaidRedo?: unknown } }).redoContext : undefined;
  return redo?.isPaidRedo === true;
}

/**
 * The newest eligible price per branch and pack: orders that went for payment (sent or
 * paid), not drafts, not cancelled, not paid replacements, and never a zero price.
 */
export function latestBranchPrices(lines: readonly BackfillLine[]): Map<string, Map<string, BranchPrice>> {
  const branches = new Map<string, Map<string, BranchPrice>>();
  for (const line of lines) {
    const order = line.order;
    if (!order || !line.packId) continue;
    if (order.status === 'DRAFT' || order.status === 'CANCELLED') continue;
    if (order.paymentStatus === 'NONE' || order.paymentStatus === 'CANCELLED') continue;
    if (isPaidReplacement(order.quoteSnapshot)) continue;
    const pence = Math.round(Number(line.fixedPatientPricePence));
    if (!Number.isFinite(pence) || pence <= 0) continue;
    const setAt = order.submittedAt || order.createdAt;
    const prices = branches.get(order.organisationId) ?? new Map<string, BranchPrice>();
    const current = prices.get(line.packId);
    if (!current || setAt >= current.setAt) {
      prices.set(line.packId, { packId: line.packId, formulaId: line.formulaId ?? null, patientPricePence: pence, setAt });
    }
    branches.set(order.organisationId, prices);
  }
  return branches;
}

async function main() {
  const apply = process.argv.includes('--apply');
  const lines: BackfillLine[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const result = await dataConnect.executeGraphql<{ orderLines: BackfillLine[] }, any>(LINES_GQL, { variables: { limit: PAGE, offset } });
    const page = result.data.orderLines ?? [];
    lines.push(...page);
    if (page.length < PAGE) break;
  }
  const branches = latestBranchPrices(lines);
  const repo = new SqlPharmacyPriceRepository();
  let written = 0;
  for (const [organisationId, prices] of branches) {
    console.log(`${organisationId}: ${prices.size} pack prices`);
    if (!apply) continue;
    // One upsert per distinct setAt keeps each price's own date.
    for (const price of prices.values()) {
      written += await repo.upsertMany(organisationId, [price], price.setAt);
    }
  }
  console.log(JSON.stringify({ orderLinesRead: lines.length, branches: branches.size, mode: apply ? 'applied' : 'dry run', written }));
}

if (process.argv[1]?.endsWith('backfill-pharmacy-prices.ts')) {
  main().catch(error => {
    console.error(error);
    process.exitCode = 1;
  });
}
