import assert from 'node:assert/strict';
import test from 'node:test';
import { latestBranchPrices, type BackfillLine } from './backfill-pharmacy-prices.js';

const line = (packId: string, pence: number, order: Partial<BackfillLine['order']>): BackfillLine => ({
  packId,
  formulaId: `f-${packId}`,
  fixedPatientPricePence: String(pence),
  order: { id: 'o', organisationId: 'branch-a', status: 'SUBMITTED', paymentStatus: 'PAID', createdAt: '2026-11-01T10:00:00Z', submittedAt: null, quoteSnapshot: null, ...order },
});

test('each branch keeps its newest price per pack from orders that went for payment', () => {
  const branches = latestBranchPrices([
    line('p1', 9000, { createdAt: '2026-11-01T10:00:00Z' }),
    line('p1', 9500, { createdAt: '2026-11-20T10:00:00Z', paymentStatus: 'PENDING' }),
    line('p1', 8000, { createdAt: '2026-11-05T10:00:00Z' }),
    line('p1', 7000, { organisationId: 'branch-b' }),
  ]);
  assert.equal(branches.get('branch-a')?.get('p1')?.patientPricePence, 9500);
  assert.equal(branches.get('branch-a')?.get('p1')?.setAt, '2026-11-20T10:00:00Z');
  assert.equal(branches.get('branch-b')?.get('p1')?.patientPricePence, 7000);
});

test('drafts, cancelled orders, paid replacements and zero prices are left out', () => {
  const branches = latestBranchPrices([
    line('p1', 9000, {}),
    line('p1', 1, { createdAt: '2026-12-01T00:00:00Z', status: 'CANCELLED' }),
    line('p1', 2, { createdAt: '2026-12-01T00:00:00Z', paymentStatus: 'NONE' }),
    line('p1', 3, { createdAt: '2026-12-01T00:00:00Z', paymentStatus: 'CANCELLED' }),
    line('p1', 4, { createdAt: '2026-12-01T00:00:00Z', quoteSnapshot: { redoContext: { isPaidRedo: true } } }),
    line('p1', 0, { createdAt: '2026-12-02T00:00:00Z' }),
  ]);
  assert.equal(branches.get('branch-a')?.get('p1')?.patientPricePence, 9000);
});

test('running it twice gives the same prices', () => {
  const input = [line('p1', 9000, {}), line('p2', 4500, { submittedAt: '2026-11-02T00:00:00Z' })];
  assert.deepEqual([...latestBranchPrices(input).get('branch-a')!.values()], [...latestBranchPrices(input).get('branch-a')!.values()]);
});
