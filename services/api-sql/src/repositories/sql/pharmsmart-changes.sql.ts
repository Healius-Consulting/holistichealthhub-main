import { dataConnect } from '../../bootstrap/firebase.js';
import { asUuid } from '../../domain/common/uuid.js';
import type { PharmsmartFieldKey } from '../../domain/organisation/pharmsmart-details.js';
import type {
  PharmsmartChangeStatus,
  PharmsmartChangesRepositoryPort,
  PharmsmartDetailChangeRecord,
} from '../ports/pharmsmart-changes.port.js';

const FIELDS = `
      id
      organisationId
      field
      current
      proposed
      status
      firstSeenAt
      lastSeenAt
      decidedAt
      decidedByUid
      decidedByRole
      previousValue
      reversedAt
      reversedByUid
`;

const GET_CHANGE_GQL = `
  query GetPharmsmartDetailChange($id: UUID!) {
    pharmsmartDetailChange(key: { id: $id }) {${FIELDS}    }
  }
`;

const LIST_FOR_ORGANISATION_GQL = `
  query ListPharmsmartDetailChanges($organisationId: UUID!, $limit: Int!) {
    pharmsmartDetailChanges(
      where: { organisationId: { eq: $organisationId } }
      orderBy: { lastSeenAt: DESC }
      limit: $limit
    ) {${FIELDS}    }
  }
`;

const LIST_FOR_ORGANISATION_BY_STATUS_GQL = `
  query ListPharmsmartDetailChangesByStatus($organisationId: UUID!, $status: String!, $limit: Int!) {
    pharmsmartDetailChanges(
      where: { organisationId: { eq: $organisationId }, status: { eq: $status } }
      orderBy: { lastSeenAt: DESC }
      limit: $limit
    ) {${FIELDS}    }
  }
`;

const FIND_LATEST_GQL = `
  query FindLatestPharmsmartDetailChange($organisationId: UUID!, $field: String!, $status: String!) {
    pharmsmartDetailChanges(
      where: { organisationId: { eq: $organisationId }, field: { eq: $field }, status: { eq: $status } }
      orderBy: { lastSeenAt: DESC }
      limit: 1
    ) {${FIELDS}    }
  }
`;

const LIST_PENDING_GQL = `
  query ListPendingPharmsmartDetailChanges {
    pharmsmartDetailChanges(where: { status: { eq: "PENDING" } }, limit: 5000) {
      organisationId
    }
  }
`;

const INSERT_PENDING_GQL = `
  mutation InsertPharmsmartDetailChange($organisationId: UUID!, $field: String!, $current: Any, $proposed: Any!) {
    pharmsmartDetailChange_insert(data: {
      organisationId: $organisationId
      field: $field
      current: $current
      proposed: $proposed
      status: "PENDING"
    })
  }
`;

const REFRESH_PENDING_GQL = `
  mutation RefreshPharmsmartDetailChange($id: UUID!, $current: Any, $proposed: Any!) {
    refreshed: pharmsmartDetailChange_updateMany(
      where: { id: { eq: $id }, status: { eq: "PENDING" } }
      data: { current: $current, proposed: $proposed, lastSeenAt_expr: "request.time" }
    )
  }
`;

const DECIDE_GQL = `
  mutation DecidePharmsmartDetailChange(
    $id: UUID!
    $from: String!
    $status: String!
    $decidedByUid: String
    $decidedByRole: StaffRole
    $previousValue: Any
  ) {
    moved: pharmsmartDetailChange_updateMany(
      where: { id: { eq: $id }, status: { eq: $from } }
      data: {
        status: $status
        decidedAt_expr: "request.time"
        decidedByUid: $decidedByUid
        decidedByRole: $decidedByRole
        previousValue: $previousValue
      }
    )
  }
`;

const REVERSE_GQL = `
  mutation ReversePharmsmartDetailChange($id: UUID!, $reversedByUid: String!) {
    moved: pharmsmartDetailChange_updateMany(
      where: { id: { eq: $id }, status: { eq: "ACCEPTED" } }
      data: { status: "REVERSED", reversedAt_expr: "request.time", reversedByUid: $reversedByUid }
    )
  }
`;

// Reopening a rejected change makes it pending again; who rejected it stays in the audit log.
const REOPEN_GQL = `
  mutation ReopenPharmsmartDetailChange($id: UUID!) {
    moved: pharmsmartDetailChange_updateMany(
      where: { id: { eq: $id }, status: { eq: "REJECTED" } }
      data: { status: "PENDING", decidedAt: null, decidedByUid: null, decidedByRole: null, lastSeenAt_expr: "request.time" }
    )
  }
`;

const SUPERSEDE_GQL = `
  mutation SupersedePharmsmartDetailChanges($organisationId: UUID!, $field: String!) {
    superseded: pharmsmartDetailChange_updateMany(
      where: { organisationId: { eq: $organisationId }, field: { eq: $field }, status: { eq: "PENDING" } }
      data: { status: "SUPERSEDED", decidedAt_expr: "request.time" }
    )
  }
`;

type Row = Omit<PharmsmartDetailChangeRecord, 'field' | 'status'> & { field: string; status: string };

function toRecord(row: Row): PharmsmartDetailChangeRecord {
  return {
    ...row,
    field: row.field as PharmsmartFieldKey,
    status: row.status as PharmsmartChangeStatus,
    current: row.current ?? null,
    previousValue: row.previousValue ?? null,
    decidedAt: row.decidedAt ?? null,
    decidedByUid: row.decidedByUid ?? null,
    decidedByRole: row.decidedByRole ?? null,
    reversedAt: row.reversedAt ?? null,
    reversedByUid: row.reversedByUid ?? null,
  };
}

export class SqlPharmsmartChangesRepository implements PharmsmartChangesRepositoryPort {
  async findById(id: string) {
    const result = await dataConnect.executeGraphql<{ pharmsmartDetailChange: Row | null }, any>(GET_CHANGE_GQL, {
      variables: { id: asUuid(id) },
    });
    const row = result.data.pharmsmartDetailChange;
    return row ? toRecord(row) : null;
  }

  async listForOrganisation(organisationId: string, options: { status?: PharmsmartChangeStatus; limit?: number } = {}) {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const result = options.status
      ? await dataConnect.executeGraphql<{ pharmsmartDetailChanges: Row[] }, any>(LIST_FOR_ORGANISATION_BY_STATUS_GQL, {
        variables: { organisationId: asUuid(organisationId), status: options.status, limit },
      })
      : await dataConnect.executeGraphql<{ pharmsmartDetailChanges: Row[] }, any>(LIST_FOR_ORGANISATION_GQL, {
        variables: { organisationId: asUuid(organisationId), limit },
      });
    return (result.data.pharmsmartDetailChanges ?? []).map(toRecord);
  }

  async findLatest(organisationId: string, field: PharmsmartFieldKey, status: PharmsmartChangeStatus) {
    const result = await dataConnect.executeGraphql<{ pharmsmartDetailChanges: Row[] }, any>(FIND_LATEST_GQL, {
      variables: { organisationId: asUuid(organisationId), field, status },
    });
    const row = result.data.pharmsmartDetailChanges?.[0];
    return row ? toRecord(row) : null;
  }

  async countPendingByOrganisation() {
    const result = await dataConnect.executeGraphql<{ pharmsmartDetailChanges: Array<{ organisationId: string }> }, any>(LIST_PENDING_GQL);
    const counts = new Map<string, number>();
    for (const row of result.data.pharmsmartDetailChanges ?? []) {
      // Keyed without hyphens, lower case: Data Connect returns ids either way.
      const key = row.organisationId.replaceAll('-', '').toLowerCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }

  async insertPending(input: { organisationId: string; field: PharmsmartFieldKey; current: unknown; proposed: unknown }) {
    await dataConnect.executeGraphql<any, any>(INSERT_PENDING_GQL, {
      variables: { organisationId: asUuid(input.organisationId), field: input.field, current: input.current ?? null, proposed: input.proposed },
    });
  }

  async refreshPending(id: string, input: { current: unknown; proposed: unknown }) {
    await dataConnect.executeGraphql<any, any>(REFRESH_PENDING_GQL, {
      variables: { id: asUuid(id), current: input.current ?? null, proposed: input.proposed },
    });
  }

  async transition(id: string, from: PharmsmartChangeStatus, to: {
    status: PharmsmartChangeStatus;
    decidedByUid?: string | null;
    decidedByRole?: 'HHH_ADMIN' | 'PHARMACY_STAFF' | null;
    previousValue?: unknown;
    reversedByUid?: string | null;
  }) {
    let operation = DECIDE_GQL;
    let variables: Record<string, unknown> = {
      id: asUuid(id),
      from,
      status: to.status,
      decidedByUid: to.decidedByUid ?? null,
      decidedByRole: to.decidedByRole ?? null,
      previousValue: to.previousValue ?? null,
    };
    if (from === 'ACCEPTED' && to.status === 'REVERSED') {
      operation = REVERSE_GQL;
      variables = { id: asUuid(id), reversedByUid: to.reversedByUid ?? '' };
    } else if (from === 'REJECTED' && to.status === 'PENDING') {
      operation = REOPEN_GQL;
      variables = { id: asUuid(id) };
    } else if (from !== 'PENDING') {
      throw new Error(`A PharmSmart change cannot move from ${from} to ${to.status}.`);
    }
    const result = await dataConnect.executeGraphql<{ moved: number }, any>(operation, { variables });
    return (result.data.moved ?? 0) > 0;
  }

  async supersedePending(organisationId: string, field: PharmsmartFieldKey) {
    const result = await dataConnect.executeGraphql<{ superseded: number }, any>(SUPERSEDE_GQL, {
      variables: { organisationId: asUuid(organisationId), field },
    });
    return result.data.superseded ?? 0;
  }
}
