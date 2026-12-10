import type { PharmsmartFieldKey } from '../../domain/organisation/pharmsmart-details.js';

export type PharmsmartChangeStatus = 'PENDING' | 'ACCEPTED' | 'REJECTED' | 'SUPERSEDED' | 'REVERSED';

export interface PharmsmartDetailChangeRecord {
  id: string;
  organisationId: string;
  field: PharmsmartFieldKey;
  /** HHH's value when PharmSmart's was last seen. */
  current: unknown;
  /** PharmSmart's value: a string, or the address object. */
  proposed: unknown;
  status: PharmsmartChangeStatus;
  firstSeenAt: string;
  lastSeenAt: string;
  decidedAt: string | null;
  decidedByUid: string | null;
  decidedByRole: 'HHH_ADMIN' | 'PHARMACY_STAFF' | null;
  /** HHH's value just before an accept: what an undo restores. */
  previousValue: unknown;
  reversedAt: string | null;
  reversedByUid: string | null;
}

export interface PharmsmartChangesRepositoryPort {
  findById(id: string): Promise<PharmsmartDetailChangeRecord | null>;
  /** Newest first. */
  listForOrganisation(organisationId: string, options?: { status?: PharmsmartChangeStatus; limit?: number }): Promise<PharmsmartDetailChangeRecord[]>;
  /** The newest change for one field in one status. */
  findLatest(organisationId: string, field: PharmsmartFieldKey, status: PharmsmartChangeStatus): Promise<PharmsmartDetailChangeRecord | null>;
  /** Branch id (no hyphens, lower case) → number of pending changes, for branches that have any. */
  countPendingByOrganisation(): Promise<Map<string, number>>;
  insertPending(input: { organisationId: string; field: PharmsmartFieldKey; current: unknown; proposed: unknown }): Promise<void>;
  /** A later sign-in saw the field again: newest values, seen now. */
  refreshPending(id: string, input: { current: unknown; proposed: unknown }): Promise<void>;
  /** Moves a change from one status to another only if it is still in `from`. True when it moved. */
  transition(id: string, from: PharmsmartChangeStatus, to: {
    status: PharmsmartChangeStatus;
    decidedByUid?: string | null;
    decidedByRole?: 'HHH_ADMIN' | 'PHARMACY_STAFF' | null;
    previousValue?: unknown;
    reversedByUid?: string | null;
  }): Promise<boolean>;
  /** Pending changes for a field HHH now agrees with. Returns how many. */
  supersedePending(organisationId: string, field: PharmsmartFieldKey): Promise<number>;
}
