import type {
  PartnerTermsDocumentOpenRecord,
  PartnerTermsDocumentRecord,
  PartnerTermsGateRecord,
} from '../../domain/pharmacy-onboarding/partner-terms.js';

export interface PartnerTermsRepository {
  insertDocument(record: PartnerTermsDocumentRecord): Promise<void>;
  listDocuments(): Promise<PartnerTermsDocumentRecord[]>;
  findDocument(id: string): Promise<PartnerTermsDocumentRecord | null>;
  publishDocument(id: string, at: string, byUid: string | null): Promise<void>;
  withdrawDocument(id: string, at: string, byUid: string | null): Promise<void>;
  /** Whether any pharmacy has signed this version, as Terms or as Privacy Notice (withdrawal is refused once one has). */
  hasAcceptances(documentId: string): Promise<boolean>;
  findGate(organisationId: string, termsDocumentId: string, privacyDocumentId: string): Promise<PartnerTermsGateRecord | null>;
  saveGate(record: PartnerTermsGateRecord): Promise<void>;
  listGates(termsDocumentId: string, privacyDocumentId: string): Promise<PartnerTermsGateRecord[]>;
  insertOpen(record: PartnerTermsDocumentOpenRecord): Promise<void>;
  /** Opens of these documents by one signed-in user, or against one onboarding request. */
  listOpens(documentIds: string[], by: { uid: string } | { onboardingRequestId: string }): Promise<PartnerTermsDocumentOpenRecord[]>;
}
