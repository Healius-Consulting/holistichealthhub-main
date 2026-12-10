import type { AdminPharmsmartChanges, PharmsmartChange } from '../shared/contracts';

/**
 * Local preview only (`?devPortal=admin` or `?devPortal=pharmacy` on localhost): PharmSmart
 * detail changes held in memory, so the review card can be tried without the API. Nothing
 * here reaches the server, and a reload starts again.
 */

const seen = '2026-12-08T09:12:00.000Z';

function seed(): PharmsmartChange[] {
  const base = { firstSeenAt: seen, lastSeenAt: seen, decidedAt: null, decidedBy: null, reversedAt: null } as const;
  return [
    { ...base, id: 'local-ps-address', field: 'address', label: 'Address', current: '1 High Street, Bath, BA2 5EP', proposed: '2 Church Road, Combe Down, Bath, BA2 5EQ', status: 'PENDING', pharmacyMayDecide: true },
    { ...base, id: 'local-ps-name', field: 'pharmacyName', label: 'Pharmacy name', current: 'Combe Down Pharmacy', proposed: 'Combe Down Chemist', status: 'PENDING', pharmacyMayDecide: true },
    { ...base, id: 'local-ps-gphc', field: 'gphcNumber', label: 'GPhC premises number', current: '1028845', proposed: '1099991', status: 'PENDING', pharmacyMayDecide: false },
    {
      ...base,
      id: 'local-ps-ods',
      field: 'odsCode',
      label: 'ODS code',
      current: 'FA123',
      proposed: 'FA124',
      status: 'REJECTED',
      pharmacyMayDecide: true,
      decidedAt: '2026-12-07T15:40:00.000Z',
      decidedBy: 'pharmacy',
    },
  ];
}

let changes = seed();
const now = () => new Date().toISOString();

function view(): AdminPharmsmartChanges {
  return {
    pending: changes.filter(change => change.status === 'PENDING'),
    decided: changes.filter(change => change.status === 'ACCEPTED' || change.status === 'REJECTED' || change.status === 'REVERSED'),
  };
}

function update(id: string, patch: Partial<PharmsmartChange>) {
  changes = changes.map(change => (change.id === id ? { ...change, ...patch } : change));
  return changes.find(change => change.id === id)!;
}

export const localPharmsmartChanges = {
  list: () => view(),
  decide(id: string, decision: 'accept' | 'reject' | 'reverse', by: 'pharmacy' | 'hhh') {
    const change = changes.find(candidate => candidate.id === id);
    if (!change) throw new Error('This PharmSmart change was not found.');
    if (decision === 'reverse') {
      return change.status === 'ACCEPTED'
        ? update(id, { status: 'REVERSED', reversedAt: now() })
        : update(id, { status: 'PENDING', decidedAt: null, decidedBy: null });
    }
    return update(id, { status: decision === 'accept' ? 'ACCEPTED' : 'REJECTED', decidedAt: now(), decidedBy: by });
  },
  acceptAll(by: 'pharmacy' | 'hhh') {
    for (const change of view().pending) {
      if (by === 'hhh' || change.pharmacyMayDecide) localPharmsmartChanges.decide(change.id, 'accept', by);
    }
    return view();
  },
};
