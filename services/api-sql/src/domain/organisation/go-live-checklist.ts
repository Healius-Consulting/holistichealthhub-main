import { nameBasedUuid, sameUuid, uuidKey } from '../common/uuid.js';

/**
 * The go-live checklist (brief 2.5). One list, on the pharmacy's Onboarding page; it
 * replaced the separate Onboarding queue on 11 Dec 2026.
 *
 * Four groups: Your account (HHH and Curaleaf), Before you take patients (the
 * pharmacy's self-declared Required items), Get to know the platform, and Optional.
 * Nothing on the platform is gated by it: Live is decided only by the Curaleaf
 * connection (2.1). Worldpay is optional at every stage and never becomes Required.
 *
 * The list is fixed here in code. To add an item, add it to GO_LIVE_CHECKLIST.
 */

export type ChecklistSection = 'required' | 'optional';
/** Required: platform_live (Your account), service_live (Before you take patients). Optional: get_to_know, extras. */
export type ChecklistGroup = 'platform_live' | 'service_live' | 'get_to_know' | 'extras';
export type ChecklistOwner = 'Pharmacy' | 'HHH' | 'Curaleaf';
/** auto: ticks itself from what the platform knows. self: the pharmacy ticks it. */
export type ChecklistItemKind = 'auto' | 'self';
/** A button on the item: the Worldpay form, or switching to the demo account. */
export type ChecklistLink = 'worldpay_form' | 'demo' | null;

export interface ChecklistItemDefinition {
  key: string;
  section: ChecklistSection;
  group: ChecklistGroup;
  label: string;
  detail: string | null;
  owners: ChecklistOwner[];
  kind: ChecklistItemKind;
  link: ChecklistLink;
}

/** The record of the first time anyone at the branch opened the demo account (a stored tick). */
export const DEMO_EXPLORED_KEY = 'demo_explored';

/**
 * The Worldpay item's helper line once the pharmacy has started: it sent the form, or
 * said it already takes online payments with Worldpay.
 */
export const WORLDPAY_STARTED_DETAIL = 'If you sent the form, our team passes it to Worldpay, who contact you. Once your Worldpay account is open, connect it using the guide in [Pack 0, Onboarding, in Settings > Assets](pack:0.1). This ticks itself once connected.';

export const GO_LIVE_CHECKLIST = [
  {
    key: 'platform_live',
    section: 'required',
    group: 'platform_live',
    label: 'Curaleaf account open and platform live',
    detail: 'Curaleaf Laboratories open your account, then HHH enters your PHAR code and API key. This ticks itself.',
    owners: ['HHH', 'Curaleaf'],
    kind: 'auto',
    link: null,
  },
  {
    key: 'sops_approved',
    section: 'required',
    group: 'service_live',
    label: 'Superintendent has adopted the HHH governance procedures and risk assessments (or equivalents)',
    detail: 'Find the SOPs in [Pack A, Compliance, in Settings > Assets](pack:A.1).',
    owners: ['Pharmacy'],
    kind: 'self',
    link: null,
  },
  {
    key: 'formulary_uploaded',
    section: 'required',
    group: 'service_live',
    label: 'Formulary uploaded to PMR',
    detail: 'Find the Formulary in [Pack 0, Onboarding, in Settings > Assets](pack:0.2).',
    owners: ['Pharmacy'],
    kind: 'self',
    link: null,
  },
  {
    key: 'demo_explored',
    section: 'optional',
    group: 'get_to_know',
    label: 'Explore the demo account',
    detail: 'Try every screen on example patients and orders. Nothing you do there is real or sent anywhere. This ticks itself the first time anyone at your pharmacy opens it, and you can go back whenever you like. Want a walk-through? [Book a call with our team](training)',
    owners: ['Pharmacy'],
    kind: 'auto',
    link: 'demo',
  },
  {
    key: 'staff_training',
    section: 'optional',
    group: 'get_to_know',
    label: 'Staff training completed',
    detail: 'HHH session attended or materials read. [Book a training session](training)',
    owners: ['Pharmacy'],
    kind: 'self',
    link: null,
  },
  {
    key: 'worldpay_payments',
    section: 'optional',
    group: 'extras',
    label: 'Card payments with Worldpay (optional)',
    detail: 'Lets patients pay by card through a secure link. Without it, patients pay in the pharmacy. Send the form now, later or not at all: nothing else waits on it. Already sent us a Worldpay form by email? You don\'t need to do it again.',
    owners: ['Pharmacy'],
    kind: 'auto',
    link: 'worldpay_form',
  },
  {
    key: 'branding_details',
    section: 'optional',
    group: 'extras',
    label: 'Details, colour scheme and logo added',
    detail: 'Check your pharmacy and contact details, brand colour, website and logo in [Settings > Organisation](settings:organisation).',
    owners: ['Pharmacy'],
    kind: 'self',
    link: null,
  },
  {
    key: 'delivery_enabled',
    section: 'optional',
    group: 'extras',
    label: 'Delivery switched on, or collection only',
    detail: 'Offering delivery? Turn on Offer Pharmacy Delivery in [Settings > Organisation > Pharmacy](settings:organisation#settings-card-pharmacy). Collection only? Just tick this.',
    owners: ['Pharmacy'],
    kind: 'self',
    link: null,
  },
  {
    key: 'website_updated',
    section: 'optional',
    group: 'extras',
    label: 'Website updated with the HHH kit',
    detail: 'Download the Website kit from [Pack C, Marketing, in Settings > Assets](pack:C.1) and send it to your web developer.',
    owners: ['Pharmacy'],
    kind: 'self',
    link: null,
  },
  {
    key: 'posters_leaflets',
    section: 'optional',
    group: 'extras',
    label: 'Posters/leaflets created and printed',
    detail: 'Add your logo in [Settings > Organisation](settings:organisation#settings-card-logo), then download Counter print from [Pack C, Marketing](pack:C.2), and send the print-ready PDFs to your printer.',
    owners: ['Pharmacy'],
    kind: 'self',
    link: null,
  },
  {
    key: 'patientsmart_campaign',
    section: 'optional',
    group: 'extras',
    label: 'PatientSmart campaign set up',
    detail: 'Log in to PatientSmart from your Pharmsmart dashboard and set up your Holistic Health Hub campaign to tell your patients about the service.',
    owners: ['Pharmacy'],
    kind: 'self',
    link: null,
  },
] as const satisfies readonly ChecklistItemDefinition[];

export type ChecklistItemKey = typeof GO_LIVE_CHECKLIST[number]['key'];

export function checklistDefinition(key: string): ChecklistItemDefinition | null {
  return (GO_LIVE_CHECKLIST as readonly ChecklistItemDefinition[]).find(item => item.key === key) ?? null;
}

/**
 * The row id for a branch's checklist item, the same every time. Data Connect's upsert
 * matches on the table key (`id`), so a tick must name it: a random id would add a row
 * that the unique (branch, item) index then refuses. A name-based UUID from the branch
 * and item key gives that one row a fixed id.
 */
export function checklistItemId(organisationId: string, itemKey: string): string {
  return nameBasedUuid('go-live-checklist', uuidKey(organisationId), itemKey);
}

/**
 * A stored tick. Self-declared items are stored, and so is the first opening of the demo
 * account (DEMO_EXPLORED_KEY); every other auto item is worked out each time.
 */
export interface ChecklistTickRecord {
  organisationId: string;
  itemKey: string;
  status: 'DONE' | 'OPEN';
  /** Who last ticked or unticked it, and when. */
  tickedByUid: string | null;
  tickedAt: string | null;
}

/** What the platform already knows about the branch, for the items that tick themselves. */
export interface ChecklistSignals {
  organisationStatus: string;
  /** When the branch last sent the Worldpay form, or null. */
  worldpayFormSubmittedAt: string | null;
  /** When live Worldpay credentials last passed validation, or null. */
  worldpayValidatedAt: string | null;
}

export interface ChecklistItemView {
  key: string;
  section: ChecklistSection;
  group: ChecklistGroup;
  label: string;
  detail: string | null;
  owners: ChecklistOwner[];
  kind: ChecklistItemKind;
  link: ChecklistLink;
  done: boolean;
  /** Where a not-done item stands while it waits on someone else ("Under process", "In progress"), or null. */
  status: string | null;
  /** When that status began, where known (when the pharmacy started with Worldpay). */
  statusAt: string | null;
  /** When it was ticked (or, for auto items, when the platform saw it happen, where known). */
  doneAt: string | null;
  /** Who ticked or last unticked a self-declared item, or first opened the demo. Null for other auto items. */
  tickedByUid: string | null;
  tickedAt: string | null;
}

export interface ChecklistSectionSummary {
  section: ChecklistSection;
  done: number;
  total: number;
  percent: number;
}

export interface GoLiveChecklistView {
  organisationId: string;
  items: ChecklistItemView[];
  sections: ChecklistSectionSummary[];
  /** Over every item shown, both sections. Sent to ClickUp. */
  percent: number;
  /** Every Required item is done. The login prompt (live branches only) stops once this is true. */
  requiredComplete: boolean;
  /** Every item shown is done. */
  complete: boolean;
}

/**
 * When live Worldpay credentials last passed validation. Saving credentials in Settings
 * only succeeds after Worldpay accepts them on the live service (a Payment Queries call),
 * and stamps lastSuccessfulAt; later probes refresh it. There is no separate stored
 * test-transaction result, so a live, ACTIVE connection that Worldpay has answered is
 * the validation signal.
 */
export function worldpayValidatedAt(connection: {
  status: string;
  environment: string;
  secretResourceName: string | null;
  lastSuccessfulAt: string | null;
  validatedAt: string | null;
} | null | undefined): string | null {
  if (!connection || connection.status !== 'ACTIVE' || connection.environment !== 'PRODUCTION' || !connection.secretResourceName) return null;
  return connection.lastSuccessfulAt ?? connection.validatedAt ?? null;
}

type ItemState = { done: boolean; doneAt: string | null; status: string | null; statusAt: string | null; detail: string | null };

function autoState(definition: ChecklistItemDefinition, signals: ChecklistSignals, record: ChecklistTickRecord | null): ItemState {
  const plain = { status: null, statusAt: null, detail: definition.detail };
  if (definition.key === 'platform_live') {
    const live = signals.organisationStatus === 'LIVE';
    return { ...plain, done: live, doneAt: null, status: live ? null : 'Under process' };
  }
  if (definition.key === DEMO_EXPLORED_KEY) {
    const opened = record?.status === 'DONE';
    return { ...plain, done: opened, doneAt: opened ? record!.tickedAt : null };
  }
  if (definition.key === 'worldpay_payments') {
    if (signals.worldpayValidatedAt) return { ...plain, done: true, doneAt: signals.worldpayValidatedAt };
    if (signals.worldpayFormSubmittedAt) {
      return { done: false, doneAt: null, status: 'In progress', statusAt: signals.worldpayFormSubmittedAt, detail: WORLDPAY_STARTED_DETAIL };
    }
  }
  return { ...plain, done: false, doneAt: null };
}

export function percentOf(done: number, total: number) {
  return total === 0 ? 100 : Math.round((done / total) * 100);
}

export function buildGoLiveChecklist(organisationId: string, signals: ChecklistSignals, ticks: ChecklistTickRecord[]): GoLiveChecklistView {
  const byKey = new Map(ticks.filter(tick => sameUuid(tick.organisationId, organisationId)).map(tick => [tick.itemKey, tick]));
  const items: ChecklistItemView[] = (GO_LIVE_CHECKLIST as readonly ChecklistItemDefinition[]).map(definition => {
    // Self items read their tick; the demo item reads the record of its first opening.
    const tick = definition.kind === 'self' || definition.key === DEMO_EXPLORED_KEY ? byKey.get(definition.key) ?? null : null;
    const state: ItemState = definition.kind === 'auto'
      ? autoState(definition, signals, tick)
      : { done: tick?.status === 'DONE', doneAt: tick?.status === 'DONE' ? tick.tickedAt : null, status: null, statusAt: null, detail: definition.detail };
    return {
      key: definition.key,
      section: definition.section,
      group: definition.group,
      label: definition.label,
      detail: state.detail,
      owners: [...definition.owners],
      kind: definition.kind,
      link: definition.link,
      done: state.done,
      doneAt: state.doneAt,
      status: state.done ? null : state.status,
      statusAt: state.done ? null : state.statusAt,
      tickedByUid: tick?.tickedByUid ?? null,
      tickedAt: tick?.tickedAt ?? null,
    };
  });
  const sections = (['required', 'optional'] as const).map(section => {
    const inSection = items.filter(item => item.section === section);
    const done = inSection.filter(item => item.done).length;
    return { section, done, total: inSection.length, percent: percentOf(done, inSection.length) };
  });
  const done = items.filter(item => item.done).length;
  return {
    organisationId,
    items,
    sections,
    percent: percentOf(done, items.length),
    requiredComplete: items.filter(item => item.section === 'required').every(item => item.done),
    complete: items.every(item => item.done),
  };
}
