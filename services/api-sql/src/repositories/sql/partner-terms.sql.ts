import { dataConnect } from '../../bootstrap/firebase.js';
import { asUuid } from '../../domain/common/uuid.js';
import {
  partnerTermsGateId,
  type PartnerTermsDocumentKind,
  type PartnerTermsDocumentOpenRecord,
  type PartnerTermsDocumentRecord,
  type PartnerTermsGateRecord,
} from '../../domain/pharmacy-onboarding/partner-terms.js';
import type { PartnerTermsRepository } from '../ports/partner-terms.port.js';

const DOCUMENT_FIELDS = `
  id
  kind
  version
  storagePath
  filename
  sizeBytes
  uploadedAt
  uploadedByUid
  publishedAt
  publishedByUid
  withdrawnAt
  withdrawnByUid
`;

const GATE_FIELDS = `
  id
  organisationId
  termsDocumentId
  privacyDocumentId
  firstViewedAt
  firstViewedByUid
  firstViewedByEmail
  lastViewedAt
  viewCount
  reminderSentAt
  signedAt
  holderUid
  holderName
  holderSessionHash
  holderSeenAt
`;

const OPEN_FIELDS = `
  id
  documentId
  kind
  organisationId
  onboardingRequestId
  uid
  email
  openedAt
`;

const INSERT_DOCUMENT_GQL = `
  mutation CreatePartnerTermsDocument(
    $id: UUID!
    $kind: String!
    $version: String!
    $storagePath: String!
    $filename: String!
    $sizeBytes: Int!
    $uploadedAt: Timestamp!
    $uploadedByUid: String
  ) {
    partnerTermsDocument_insert(data: {
      id: $id
      kind: $kind
      version: $version
      storagePath: $storagePath
      filename: $filename
      sizeBytes: $sizeBytes
      uploadedAt: $uploadedAt
      uploadedByUid: $uploadedByUid
    })
  }
`;

const LIST_DOCUMENTS_GQL = `
  query ListPartnerTermsDocuments {
    partnerTermsDocuments(orderBy: [{ uploadedAt: DESC }], limit: 200) {
      ${DOCUMENT_FIELDS}
    }
  }
`;

const FIND_DOCUMENT_GQL = `
  query FindPartnerTermsDocument($id: UUID!) {
    partnerTermsDocument(key: { id: $id }) {
      ${DOCUMENT_FIELDS}
    }
  }
`;

const PUBLISH_DOCUMENT_GQL = `
  mutation PublishPartnerTermsDocument($id: UUID!, $at: Timestamp!, $byUid: String) {
    partnerTermsDocument_update(key: { id: $id }, data: { publishedAt: $at, publishedByUid: $byUid })
  }
`;

const WITHDRAW_DOCUMENT_GQL = `
  mutation WithdrawPartnerTermsDocument($id: UUID!, $at: Timestamp!, $byUid: String) {
    partnerTermsDocument_update(key: { id: $id }, data: { withdrawnAt: $at, withdrawnByUid: $byUid })
  }
`;

const ACCEPTANCES_FOR_DOCUMENT_GQL = `
  query PartnerTermsAcceptedForDocument($documentId: UUID!) {
    partnerTermsAcceptances(where: { _or: [{ documentId: { eq: $documentId } }, { privacyDocumentId: { eq: $documentId } }] }, limit: 1) {
      id
    }
  }
`;

const FIND_GATE_GQL = `
  query FindPartnerTermsGate($id: UUID!) {
    partnerTermsGate(key: { id: $id }) {
      ${GATE_FIELDS}
    }
  }
`;

/** One row per branch and pair (unique on all three); the upsert matches on the row's fixed id. */
const SAVE_GATE_GQL = `
  mutation SavePartnerTermsGate(
    $id: UUID!
    $organisationId: UUID!
    $termsDocumentId: UUID!
    $privacyDocumentId: UUID!
    $firstViewedAt: Timestamp
    $firstViewedByUid: String
    $firstViewedByEmail: String
    $lastViewedAt: Timestamp
    $viewCount: Int!
    $reminderSentAt: Timestamp
    $signedAt: Timestamp
    $holderUid: String
    $holderName: String
    $holderSessionHash: String
    $holderSeenAt: Timestamp
  ) {
    partnerTermsGate_upsert(data: {
      id: $id
      organisationId: $organisationId
      termsDocumentId: $termsDocumentId
      privacyDocumentId: $privacyDocumentId
      firstViewedAt: $firstViewedAt
      firstViewedByUid: $firstViewedByUid
      firstViewedByEmail: $firstViewedByEmail
      lastViewedAt: $lastViewedAt
      viewCount: $viewCount
      reminderSentAt: $reminderSentAt
      signedAt: $signedAt
      holderUid: $holderUid
      holderName: $holderName
      holderSessionHash: $holderSessionHash
      holderSeenAt: $holderSeenAt
    })
  }
`;

const LIST_GATES_GQL = `
  query ListPartnerTermsGates($termsDocumentId: UUID!, $privacyDocumentId: UUID!) {
    partnerTermsGates(where: { termsDocumentId: { eq: $termsDocumentId }, privacyDocumentId: { eq: $privacyDocumentId } }, limit: 2000) {
      ${GATE_FIELDS}
    }
  }
`;

const INSERT_OPEN_GQL = `
  mutation CreatePartnerTermsDocumentOpen(
    $id: UUID!
    $documentId: UUID!
    $kind: String!
    $organisationId: UUID
    $onboardingRequestId: UUID
    $uid: String
    $email: String
    $openedAt: Timestamp!
  ) {
    partnerTermsDocumentOpen_insert(data: {
      id: $id
      documentId: $documentId
      kind: $kind
      organisationId: $organisationId
      onboardingRequestId: $onboardingRequestId
      uid: $uid
      email: $email
      openedAt: $openedAt
    })
  }
`;

const LIST_OPENS_BY_UID_GQL = `
  query ListPartnerTermsOpensByUid($documentIds: [UUID!]!, $uid: String!) {
    partnerTermsDocumentOpens(where: { documentId: { in: $documentIds }, uid: { eq: $uid } }, orderBy: [{ openedAt: ASC }], limit: 200) {
      ${OPEN_FIELDS}
    }
  }
`;

const LIST_OPENS_BY_REQUEST_GQL = `
  query ListPartnerTermsOpensByRequest($documentIds: [UUID!]!, $onboardingRequestId: UUID!) {
    partnerTermsDocumentOpens(where: { documentId: { in: $documentIds }, onboardingRequestId: { eq: $onboardingRequestId } }, orderBy: [{ openedAt: ASC }], limit: 200) {
      ${OPEN_FIELDS}
    }
  }
`;

type RawDocument = Omit<PartnerTermsDocumentRecord, 'kind' | 'uploadedByUid' | 'publishedAt' | 'publishedByUid' | 'withdrawnAt' | 'withdrawnByUid'> & Partial<Record<'uploadedByUid' | 'publishedAt' | 'publishedByUid' | 'withdrawnAt' | 'withdrawnByUid', string | null>> & { kind?: string | null };

function toDocument(row: RawDocument): PartnerTermsDocumentRecord {
  return {
    ...row,
    // Rows from before the Privacy Notice was a document kind are Partner Terms.
    kind: (row.kind === 'PRIVACY_NOTICE' ? 'PRIVACY_NOTICE' : 'PARTNER_TERMS') as PartnerTermsDocumentKind,
    sizeBytes: Number(row.sizeBytes ?? 0),
    uploadedByUid: row.uploadedByUid ?? null,
    publishedAt: row.publishedAt ?? null,
    publishedByUid: row.publishedByUid ?? null,
    withdrawnAt: row.withdrawnAt ?? null,
    withdrawnByUid: row.withdrawnByUid ?? null,
  };
}

function toGate(row: Partial<PartnerTermsGateRecord> & Pick<PartnerTermsGateRecord, 'id' | 'organisationId' | 'termsDocumentId' | 'privacyDocumentId'>): PartnerTermsGateRecord {
  return {
    id: row.id,
    organisationId: row.organisationId,
    termsDocumentId: row.termsDocumentId,
    privacyDocumentId: row.privacyDocumentId,
    firstViewedAt: row.firstViewedAt ?? null,
    firstViewedByUid: row.firstViewedByUid ?? null,
    firstViewedByEmail: row.firstViewedByEmail ?? null,
    lastViewedAt: row.lastViewedAt ?? null,
    viewCount: Number(row.viewCount ?? 0),
    reminderSentAt: row.reminderSentAt ?? null,
    signedAt: row.signedAt ?? null,
    holderUid: row.holderUid ?? null,
    holderName: row.holderName ?? null,
    holderSessionHash: row.holderSessionHash ?? null,
    holderSeenAt: row.holderSeenAt ?? null,
  };
}

function toOpen(row: Partial<PartnerTermsDocumentOpenRecord> & Pick<PartnerTermsDocumentOpenRecord, 'id' | 'documentId' | 'openedAt'>): PartnerTermsDocumentOpenRecord {
  return {
    id: row.id,
    documentId: row.documentId,
    kind: row.kind === 'PRIVACY_NOTICE' ? 'PRIVACY_NOTICE' : 'PARTNER_TERMS',
    organisationId: row.organisationId ?? null,
    onboardingRequestId: row.onboardingRequestId ?? null,
    uid: row.uid ?? null,
    email: row.email ?? null,
    openedAt: row.openedAt,
  };
}

export class SqlPartnerTermsRepository implements PartnerTermsRepository {
  async insertDocument(record: PartnerTermsDocumentRecord): Promise<void> {
    await dataConnect.executeGraphql<unknown, Record<string, unknown>>(INSERT_DOCUMENT_GQL, {
      variables: {
        id: asUuid(record.id),
        kind: record.kind,
        version: record.version,
        storagePath: record.storagePath,
        filename: record.filename,
        sizeBytes: record.sizeBytes,
        uploadedAt: record.uploadedAt,
        uploadedByUid: record.uploadedByUid,
      },
    });
  }

  async listDocuments(): Promise<PartnerTermsDocumentRecord[]> {
    const result = await dataConnect.executeGraphql<{ partnerTermsDocuments: RawDocument[] }, Record<string, never>>(LIST_DOCUMENTS_GQL, { variables: {} });
    return (result.data.partnerTermsDocuments ?? []).map(toDocument);
  }

  async findDocument(id: string): Promise<PartnerTermsDocumentRecord | null> {
    const result = await dataConnect.executeGraphql<{ partnerTermsDocument: RawDocument | null }, { id: string }>(FIND_DOCUMENT_GQL, { variables: { id: asUuid(id) } });
    return result.data.partnerTermsDocument ? toDocument(result.data.partnerTermsDocument) : null;
  }

  async publishDocument(id: string, at: string, byUid: string | null): Promise<void> {
    await dataConnect.executeGraphql<unknown, { id: string; at: string; byUid: string | null }>(PUBLISH_DOCUMENT_GQL, { variables: { id: asUuid(id), at, byUid } });
  }

  async withdrawDocument(id: string, at: string, byUid: string | null): Promise<void> {
    await dataConnect.executeGraphql<unknown, { id: string; at: string; byUid: string | null }>(WITHDRAW_DOCUMENT_GQL, { variables: { id: asUuid(id), at, byUid } });
  }

  async hasAcceptances(documentId: string): Promise<boolean> {
    const result = await dataConnect.executeGraphql<{ partnerTermsAcceptances: Array<{ id: string }> }, { documentId: string }>(ACCEPTANCES_FOR_DOCUMENT_GQL, {
      variables: { documentId: asUuid(documentId) },
    });
    return (result.data.partnerTermsAcceptances ?? []).length > 0;
  }

  async findGate(organisationId: string, termsDocumentId: string, privacyDocumentId: string): Promise<PartnerTermsGateRecord | null> {
    const result = await dataConnect.executeGraphql<{ partnerTermsGate: PartnerTermsGateRecord | null }, { id: string }>(FIND_GATE_GQL, {
      variables: { id: partnerTermsGateId(organisationId, termsDocumentId, privacyDocumentId) },
    });
    return result.data.partnerTermsGate ? toGate(result.data.partnerTermsGate) : null;
  }

  async saveGate(record: PartnerTermsGateRecord): Promise<void> {
    await dataConnect.executeGraphql<unknown, Record<string, unknown>>(SAVE_GATE_GQL, {
      variables: {
        ...record,
        id: asUuid(record.id),
        organisationId: asUuid(record.organisationId),
        termsDocumentId: asUuid(record.termsDocumentId),
        privacyDocumentId: asUuid(record.privacyDocumentId),
      },
    });
  }

  async listGates(termsDocumentId: string, privacyDocumentId: string): Promise<PartnerTermsGateRecord[]> {
    const result = await dataConnect.executeGraphql<{ partnerTermsGates: PartnerTermsGateRecord[] }, { termsDocumentId: string; privacyDocumentId: string }>(LIST_GATES_GQL, {
      variables: { termsDocumentId: asUuid(termsDocumentId), privacyDocumentId: asUuid(privacyDocumentId) },
    });
    return (result.data.partnerTermsGates ?? []).map(toGate);
  }

  async insertOpen(record: PartnerTermsDocumentOpenRecord): Promise<void> {
    await dataConnect.executeGraphql<unknown, Record<string, unknown>>(INSERT_OPEN_GQL, {
      variables: {
        ...record,
        id: asUuid(record.id),
        documentId: asUuid(record.documentId),
        organisationId: record.organisationId ? asUuid(record.organisationId) : null,
        onboardingRequestId: record.onboardingRequestId ? asUuid(record.onboardingRequestId) : null,
      },
    });
  }

  async listOpens(documentIds: string[], by: { uid: string } | { onboardingRequestId: string }): Promise<PartnerTermsDocumentOpenRecord[]> {
    const ids = documentIds.map(asUuid);
    if ('uid' in by) {
      const result = await dataConnect.executeGraphql<{ partnerTermsDocumentOpens: PartnerTermsDocumentOpenRecord[] }, { documentIds: string[]; uid: string }>(LIST_OPENS_BY_UID_GQL, {
        variables: { documentIds: ids, uid: by.uid },
      });
      return (result.data.partnerTermsDocumentOpens ?? []).map(toOpen);
    }
    const result = await dataConnect.executeGraphql<{ partnerTermsDocumentOpens: PartnerTermsDocumentOpenRecord[] }, { documentIds: string[]; onboardingRequestId: string }>(LIST_OPENS_BY_REQUEST_GQL, {
      variables: { documentIds: ids, onboardingRequestId: asUuid(by.onboardingRequestId) },
    });
    return (result.data.partnerTermsDocumentOpens ?? []).map(toOpen);
  }
}
