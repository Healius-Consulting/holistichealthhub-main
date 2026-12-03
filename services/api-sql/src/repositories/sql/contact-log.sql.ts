import { dataConnect } from '../../bootstrap/firebase.js';
import { asUuid } from '../../domain/common/uuid.js';
import type { PatientContactRecord, ScrAccessRecord } from '../../domain/patient-contact/contact-log.js';
import type { ContactLogRepository } from '../ports/contact-log.port.js';

const SCR_FIELDS = `
  id
  organisationId
  eligibilitySubmissionId
  odsCode
  accessedByUid
  accessedByName
  permissionGivenAt
  accessedAt
  outcome
  createdAt
`;

const CONTACT_FIELDS = `
  id
  organisationId
  eligibilitySubmissionId
  channel
  direction
  outcome
  note
  staffUid
  staffName
  occurredAt
  createdAt
`;

const INSERT_SCR_GQL = `
  mutation CreateScrAccessRecord(
    $id: UUID!
    $organisationId: UUID!
    $eligibilitySubmissionId: UUID!
    $odsCode: String!
    $accessedByUid: String!
    $accessedByName: String!
    $permissionGivenAt: Timestamp
    $accessedAt: Timestamp
    $outcome: String!
  ) {
    scrAccessRecord_insert(data: {
      id: $id
      organisationId: $organisationId
      eligibilitySubmissionId: $eligibilitySubmissionId
      odsCode: $odsCode
      accessedByUid: $accessedByUid
      accessedByName: $accessedByName
      permissionGivenAt: $permissionGivenAt
      accessedAt: $accessedAt
      outcome: $outcome
    })
  }
`;

const LIST_SCR_BY_SUBMISSION_GQL = `
  query ListScrAccessForSubmission($eligibilitySubmissionId: UUID!) {
    scrAccessRecords(where: { eligibilitySubmissionId: { eq: $eligibilitySubmissionId } }, orderBy: [{ createdAt: DESC }], limit: 200) {
      ${SCR_FIELDS}
    }
  }
`;

const LIST_SCR_BY_ORGANISATION_GQL = `
  query ListScrAccessForOrganisation($organisationId: UUID!) {
    scrAccessRecords(where: { organisationId: { eq: $organisationId } }, orderBy: [{ createdAt: DESC }], limit: 5000) {
      ${SCR_FIELDS}
    }
  }
`;

const INSERT_CONTACT_GQL = `
  mutation CreatePatientContactEvent(
    $id: UUID!
    $organisationId: UUID
    $eligibilitySubmissionId: UUID!
    $channel: String!
    $direction: String!
    $outcome: String!
    $note: String
    $staffUid: String!
    $staffName: String!
    $occurredAt: Timestamp!
  ) {
    patientContactEvent_insert(data: {
      id: $id
      organisationId: $organisationId
      eligibilitySubmissionId: $eligibilitySubmissionId
      channel: $channel
      direction: $direction
      outcome: $outcome
      note: $note
      staffUid: $staffUid
      staffName: $staffName
      occurredAt: $occurredAt
    })
  }
`;

const LIST_CONTACTS_BY_SUBMISSION_GQL = `
  query ListPatientContactsForSubmission($eligibilitySubmissionId: UUID!) {
    patientContactEvents(where: { eligibilitySubmissionId: { eq: $eligibilitySubmissionId } }, orderBy: [{ occurredAt: DESC }], limit: 500) {
      ${CONTACT_FIELDS}
    }
  }
`;

const LIST_CONTACTS_BY_ORGANISATION_GQL = `
  query ListPatientContactsForOrganisation($organisationId: UUID!) {
    patientContactEvents(where: { organisationId: { eq: $organisationId } }, orderBy: [{ occurredAt: DESC }], limit: 5000) {
      ${CONTACT_FIELDS}
    }
  }
`;

export class SqlContactLogRepository implements ContactLogRepository {
  async insertScrAccess(record: ScrAccessRecord) {
    const { createdAt: _createdAt, ...data } = record;
    await dataConnect.executeGraphql<unknown, Record<string, unknown>>(INSERT_SCR_GQL, {
      variables: {
        ...data,
        id: asUuid(record.id),
        organisationId: asUuid(record.organisationId),
        eligibilitySubmissionId: asUuid(record.eligibilitySubmissionId),
      },
    });
  }

  async listScrAccessForSubmission(eligibilitySubmissionId: string) {
    const result = await dataConnect.executeGraphql<{ scrAccessRecords: ScrAccessRecord[] }, { eligibilitySubmissionId: string }>(LIST_SCR_BY_SUBMISSION_GQL, {
      variables: { eligibilitySubmissionId: asUuid(eligibilitySubmissionId) },
    });
    return result.data.scrAccessRecords ?? [];
  }

  async listScrAccessForOrganisation(organisationId: string) {
    const result = await dataConnect.executeGraphql<{ scrAccessRecords: ScrAccessRecord[] }, { organisationId: string }>(LIST_SCR_BY_ORGANISATION_GQL, {
      variables: { organisationId: asUuid(organisationId) },
    });
    return result.data.scrAccessRecords ?? [];
  }

  async insertContact(record: PatientContactRecord) {
    const { createdAt: _createdAt, ...data } = record;
    await dataConnect.executeGraphql<unknown, Record<string, unknown>>(INSERT_CONTACT_GQL, {
      variables: {
        ...data,
        id: asUuid(record.id),
        organisationId: record.organisationId ? asUuid(record.organisationId) : null,
        eligibilitySubmissionId: asUuid(record.eligibilitySubmissionId),
        note: record.note || null,
      },
    });
  }

  async listContactsForSubmission(eligibilitySubmissionId: string) {
    const result = await dataConnect.executeGraphql<{ patientContactEvents: PatientContactRecord[] }, { eligibilitySubmissionId: string }>(LIST_CONTACTS_BY_SUBMISSION_GQL, {
      variables: { eligibilitySubmissionId: asUuid(eligibilitySubmissionId) },
    });
    return result.data.patientContactEvents ?? [];
  }

  async listContactsForOrganisation(organisationId: string) {
    const result = await dataConnect.executeGraphql<{ patientContactEvents: PatientContactRecord[] }, { organisationId: string }>(LIST_CONTACTS_BY_ORGANISATION_GQL, {
      variables: { organisationId: asUuid(organisationId) },
    });
    return result.data.patientContactEvents ?? [];
  }
}
