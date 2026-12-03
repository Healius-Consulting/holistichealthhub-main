/**
 * Curaleaf's Customer CBPM Order Declaration (document ROK0337, revision 2), made with the
 * Curaleaf account form from December 2026 (client brief 2.6). The wording is the
 * template's own, word for word, including its curly apostrophes and the title's mixed
 * quote marks. The form reads it from GET /v1/public/pharmacy-onboarding/cbpm-declaration,
 * so the browser never holds a copy of its own; the signed PDF is drawn onto
 * `assets/onboarding/curaleaf-cbpm-declaration-rok0337-r2.pdf` (fill-cbpm-declaration.ts).
 *
 * A new revision from Curaleaf means a new template, new wording here and a new revision
 * string: requests keep the revision they declared (cbpmDeclarationRevision).
 */
export const CBPM_DECLARATION = {
  revision: 'ROK0337 rev 2',
  title: 'Customer Declaration for Unlicensed Cannabis-Based Products for Medicinal Use (CBPMs) - \'Specials’',
  intro: 'In accordance with MHRA Guidance Note 14 and the applicable provisions of The Human Medicines Regulations 2012, the supply of unlicensed Cannabis-Based Products for Medicinal Use (CBPMs) must comply with the following principles:',
  principles: [
    'Licensed medicinal products must always be considered and prioritised wherever clinically appropriate.',
    'Unlicensed CBPMs may only be supplied where there is clear, documented evidence that no licensed product can meet the patient’s specific clinical needs.',
    'Full compliance with all legal and regulatory obligations is required, including validation of the appropriate documentation provided by the prescribing healthcare professional.',
  ],
  declarationsHeading: 'Declaration by customer',
  /**
   * "I, [signer], acting on behalf of [registered company name], hereby declare the following:",
   * in the pieces around the two names so the form can set the names apart.
   */
  opening: {
    beforeName: 'I, ',
    beforeCompany: ', acting on behalf of ',
    afterCompany: ', hereby declare the following:',
  },
  declarations: [
    'All required documentation has been reviewed to ensure compliance with MHRA Guidance Note 14 and The Human Medicines Regulations 2012.',
    'Medicinal products are ordered in accordance with the specifications of a person who is a GMC registered specialist prescriber or an individual in a shared care agreement with a prescriber who meets the criteria.',
    'The product is being supplied under the ‘specials’ exemption, and only where no licensed alternative is suitable for the patient’s condition.',
    'Adequate records are maintained to ensure traceability and ongoing regulatory compliance.',
  ],
  acknowledgmentHeading: 'Acknowledgment',
  acknowledgment: 'By signing below, I confirm that the information provided is accurate and complete, and that all necessary checks and due diligence processes have been performed in accordance with MHRA and GPhC regulations.',
} as const;

export type CbpmDeclarationText = typeof CBPM_DECLARATION;

