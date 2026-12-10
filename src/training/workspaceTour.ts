import type { Screen } from '../context/AppContext';

export interface WorkspaceTourStep {
  id: string;
  screen: Screen;
  /** First matching `[data-tour="…"]` is highlighted. Missing targets still show the card. */
  targets: string[];
  title: string;
  body: string;
}

export const WORKSPACE_TOUR_STEPS: WorkspaceTourStep[] = [
  {
    id: 'overview-identity',
    screen: 'home',
    targets: ['overview-identity'],
    title: 'This is Your Pharmacy Workspace',
    body: 'The name at the top is the pharmacy you are signed into. Live, Training, or Paused is written in words as well as colour. Overview is a summary only — open a record to act.',
  },
  {
    id: 'overview-enquiry',
    screen: 'home',
    targets: ['overview-enquiry'],
    title: 'New Eligibility Enquiries',
    body: 'This banner is a count, not a patient list. The application is yours from the moment the patient applies, and the HHH team reviews it on your behalf before it is referred. Open Patients to see who is assigned to you. Do not treat Overview as the place to accept or decline.',
  },
  {
    id: 'overview-daily',
    screen: 'home',
    targets: ['overview-daily'],
    title: 'Work That Needs You Today',
    body: 'Every order where the next move is yours: refunds, cancellations, price reviews, prescription problems, late parcels, overdue payments and uncollected orders. It follows the same rules as the Orders board, so anything in its Needs Action lane is here too. Opening a row takes you to the order; you cannot take payment or refund from this screen.',
  },
  {
    id: 'overview-pipeline',
    screen: 'home',
    targets: ['overview-pipeline'],
    title: 'Orders in Progress',
    body: 'Inside This Month at a Glance: every open order, whatever month it started, split into awaiting payment, with Curaleaf and ready to collect. The bar shows where the queue is sitting; each count opens that group on Orders.',
  },
  {
    id: 'overview-integrations',
    screen: 'home',
    targets: ['overview-integrations'],
    title: 'Supplier and Payment Health',
    body: 'The Integrations button beside Refresh shows Curaleaf and Worldpay. Its dot gives the overall state; open it to see each one in words: connected, needs a check, unavailable, or not set up. Repair happens in Settings → Integrations, not here.',
  },
  {
    id: 'patients-enquiries',
    screen: 'patients',
    targets: ['patients-enquiry-record', 'patients-enquiries'],
    title: 'New Enquiries',
    body: 'People who chose this pharmacy on the website or used your QR code appear here at once. HHH may still move them. Referral is what marks them Referred. Orders stay locked until the workspace is live.',
  },
  {
    id: 'patients-referred',
    screen: 'patients',
    targets: ['patients-referred-record', 'patients-referred'],
    title: 'Referred Until First Collection',
    body: 'HHH referral creates Referred. That tag stays until the first collected dispense, even if an order is already open. You can link Referred patients on a draft; you cannot collect from Overview.',
  },
  {
    id: 'patients-active',
    screen: 'patients',
    targets: ['patients-active-record', 'patients-active'],
    title: 'Active After First Collection',
    body: 'The first collected dispense makes the patient Active, accrues the £50 referral fee, and starts the anniversary year for the later fee. Collection on the order record is what changes this — not opening this list.',
  },
  {
    id: 'orders-board',
    screen: 'orders',
    targets: ['orders-lanes', 'orders-board'],
    title: 'Live Order Lanes',
    body: 'Needs action, awaiting payment, with Curaleaf, split delivery, and ready to collect. Empty drafts with nothing to send are not work. Open a card to place, check in, or hand over.',
  },
  {
    id: 'create-order',
    screen: 'create',
    targets: ['create-order-steps', 'create-order'],
    title: 'Create an Order',
    body: 'Link a Referred or Active patient, then add a prescription from the Curaleaf test catalogue. Payment is shown as a preview. Worldpay, ePOS and Curaleaf placement stay locked until Curaleaf is live.',
  },
  {
    id: 'catalogue',
    screen: 'formulary',
    targets: ['catalogue-table', 'catalogue'],
    title: 'Curaleaf Catalogue',
    body: 'Suggested prices and stock come from Curaleaf. Staff do not edit the list here. Confirm exact pack prices when you quote an order.',
  },
  {
    id: 'finance',
    screen: 'finance',
    targets: ['finance-summary', 'finance'],
    title: 'Finance After Collection',
    body: 'The Finance page is the collected-order ledger. Overview shows settled cash this month, which is a different question. Neither page adds totals up from the patient or order lists.',
  },
  {
    id: 'settings',
    screen: 'settings',
    targets: ['settings-tour-replay', 'settings'],
    title: 'Settings and Replay',
    body: 'Pharmacy details, Curaleaf customer ID, payment route, and eligibility assets live here. Replay this tour from this page whenever you need the walk-through again.',
  },
];
