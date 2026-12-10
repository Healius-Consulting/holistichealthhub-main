import type { PharmsmartUnmatchedEntry } from '../../shared/api';

export function pharmsmartWhy(why: 'ods' | 'name_and_postcode' | 'name') {
  if (why === 'ods') return 'same ODS code';
  if (why === 'name_and_postcode') return 'same name and postcode';
  return 'same pharmacy name';
}

/** Local preview only: one waiting entry shaped like Day Night's (10 Dec 2026). */
export function pharmsmartUnmatchedPreview(organisations: Array<{ id: string; name: string }>): PharmsmartUnmatchedEntry[] {
  const first = organisations[0];
  return [{
    pharmacyKey: 'preview-key',
    firstSeenAt: '2026-12-10T15:43:52Z',
    lastSeenAt: '2026-12-10T15:47:29Z',
    attempts: 3,
    people: 2,
    gphcNumber: '1038501old',
    odsCode: null,
    pharmacyName: first?.name ?? 'Day Night Pharmacy',
    postcode: null,
    suggestion: first ? { organisationId: first.id, name: first.name, why: 'name' } : null,
  }];
}
