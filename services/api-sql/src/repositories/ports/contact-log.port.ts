import type { PatientContactRecord, ScrAccessRecord } from '../../domain/patient-contact/contact-log.js';

/** The SCR access log and the patient-contact log (Partner Terms 2.3 and 5.3). Append-only. */
export interface ContactLogRepository {
  insertScrAccess(record: ScrAccessRecord): Promise<void>;
  listScrAccessForSubmission(eligibilitySubmissionId: string): Promise<ScrAccessRecord[]>;
  listScrAccessForOrganisation(organisationId: string): Promise<ScrAccessRecord[]>;
  insertContact(record: PatientContactRecord): Promise<void>;
  listContactsForSubmission(eligibilitySubmissionId: string): Promise<PatientContactRecord[]>;
  listContactsForOrganisation(organisationId: string): Promise<PatientContactRecord[]>;
}
