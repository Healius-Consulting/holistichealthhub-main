import type { GoLiveChecklist, GoLiveChecklistItem, GoLiveChecklistSource } from '../shared/goLiveChecklist.ts';

/**
 * The go-live checklist in Demo mode. Ticks go to a local demo store in sessionStorage,
 * never the server: the demo account starts live, with the demo explored (you are in it)
 * and no Worldpay, and nothing self-declared ticked. Return to live, Reset demo and logout
 * clear it (src/training/demoMode.ts).
 *
 * The item list mirrors the server's fixed list (tests/goLiveChecklist.test.ts keeps them in step).
 */

export const DEMO_CHECKLIST_STORAGE_KEY = 'hhh_demo_checklist';

type Definition = Omit<GoLiveChecklistItem, 'done' | 'doneAt' | 'tickedByUid' | 'tickedAt' | 'tickedByName' | 'status' | 'statusAt'>;

export const DEMO_CHECKLIST_ITEMS: Definition[] = [
  { key: 'platform_live', section: 'required', group: 'platform_live', label: 'Curaleaf account open and platform live', detail: 'Curaleaf Laboratories open your account, then HHH enters your PHAR code and API key. This ticks itself.', owners: ['HHH', 'Curaleaf'], kind: 'auto', link: null },
  { key: 'sops_approved', section: 'required', group: 'service_live', label: 'Superintendent has adopted the HHH governance procedures and risk assessments (or equivalents)', detail: 'Find the SOPs in [Pack A, Compliance, in Settings > Assets](pack:A.1).', owners: ['Pharmacy'], kind: 'self', link: null },
  { key: 'formulary_uploaded', section: 'required', group: 'service_live', label: 'Formulary uploaded to PMR', detail: 'Find the Formulary in [Pack 0, Onboarding, in Settings > Assets](pack:0.2).', owners: ['Pharmacy'], kind: 'self', link: null },
  { key: 'demo_explored', section: 'optional', group: 'get_to_know', label: 'Explore the demo account', detail: 'Try every screen on example patients and orders. Nothing you do there is real or sent anywhere. This ticks itself the first time anyone at your pharmacy opens it, and you can go back whenever you like. Want a walk-through? [Book a call with our team](training)', owners: ['Pharmacy'], kind: 'auto', link: 'demo' },
  { key: 'staff_training', section: 'optional', group: 'get_to_know', label: 'Staff training completed', detail: 'HHH session attended or materials read. [Book a training session](training)', owners: ['Pharmacy'], kind: 'self', link: null },
  { key: 'worldpay_payments', section: 'optional', group: 'extras', label: 'Card payments with Worldpay (optional)', detail: 'Lets patients pay by card through a secure link. Without it, patients pay in the pharmacy. Send the form now, later or not at all: nothing else waits on it. Already sent us a Worldpay form by email? You don\'t need to do it again.', owners: ['Pharmacy'], kind: 'auto', link: 'worldpay_form' },
  { key: 'branding_details', section: 'optional', group: 'extras', label: 'Details, colour scheme and logo added', detail: 'Check your pharmacy and contact details, brand colour, website and logo in [Settings > Organisation](settings:organisation).', owners: ['Pharmacy'], kind: 'self', link: null },
  { key: 'delivery_enabled', section: 'optional', group: 'extras', label: 'Delivery switched on, or collection only', detail: 'Offering delivery? Turn on Offer Pharmacy Delivery in [Settings > Organisation > Pharmacy](settings:organisation#settings-card-pharmacy). Collection only? Just tick this.', owners: ['Pharmacy'], kind: 'self', link: null },
  { key: 'website_updated', section: 'optional', group: 'extras', label: 'Website updated with the HHH kit', detail: 'Download the Website kit from [Pack C, Marketing, in Settings > Assets](pack:C.1) and send it to your web developer.', owners: ['Pharmacy'], kind: 'self', link: null },
  { key: 'posters_leaflets', section: 'optional', group: 'extras', label: 'Posters/leaflets created and printed', detail: 'Add your logo in [Settings > Organisation](settings:organisation#settings-card-logo), then download Counter print from [Pack C, Marketing](pack:C.2), and send the print-ready PDFs to your printer.', owners: ['Pharmacy'], kind: 'self', link: null },
  { key: 'patientsmart_campaign', section: 'optional', group: 'extras', label: 'PatientSmart campaign set up', detail: 'Log in to PatientSmart from your Pharmsmart dashboard and set up your Holistic Health Hub campaign to tell your patients about the service.', owners: ['Pharmacy'], kind: 'self', link: null },
];

const DEMO_AUTO_DONE = new Set(['platform_live', 'demo_explored']);

type DemoTicks = Record<string, { done: boolean; at: string }>;

function storage(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** Kept in memory too, so demo still works (until refresh) when storage is blocked. */
let memory: DemoTicks = {};

function readTicks(): DemoTicks {
  try {
    const raw = storage()?.getItem(DEMO_CHECKLIST_STORAGE_KEY);
    if (!raw) return memory;
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? parsed as DemoTicks : memory;
  } catch {
    return memory;
  }
}

function writeTicks(ticks: DemoTicks) {
  memory = ticks;
  try {
    storage()?.setItem(DEMO_CHECKLIST_STORAGE_KEY, JSON.stringify(ticks));
  } catch {
    // Storage blocked: the ticks last until refresh.
  }
}

/** Return to live, Reset demo and logout all throw the demo ticks away. */
export function clearDemoChecklist() {
  memory = {};
  try {
    storage()?.removeItem(DEMO_CHECKLIST_STORAGE_KEY);
  } catch {
    // Nothing stored that could be read back.
  }
}

function percentOf(done: number, total: number) {
  return total === 0 ? 100 : Math.round((done / total) * 100);
}

export function demoChecklist(organisationId: string): GoLiveChecklist {
  const ticks = readTicks();
  const items: GoLiveChecklistItem[] = DEMO_CHECKLIST_ITEMS.map(item => {
    const tick = item.kind === 'self' ? ticks[item.key] : undefined;
    const done = item.kind === 'auto' ? DEMO_AUTO_DONE.has(item.key) : Boolean(tick?.done);
    return {
      ...item,
      owners: [...item.owners],
      done,
      doneAt: tick?.done ? tick.at : null,
      status: null,
      statusAt: null,
      tickedByUid: null,
      tickedAt: tick?.at ?? null,
    };
  });
  const sections = (['required', 'optional'] as const).map(section => {
    const inSection = items.filter(item => item.section === section);
    const done = inSection.filter(item => item.done).length;
    return { section, done, total: inSection.length, percent: percentOf(done, inSection.length) };
  });
  return {
    organisationId,
    items,
    sections,
    percent: percentOf(items.filter(item => item.done).length, items.length),
    requiredComplete: items.filter(item => item.section === 'required').every(item => item.done),
    complete: items.every(item => item.done),
    // Demo can't read admin settings; it links to the default training booking page.
    links: { trainingBookingUrl: 'https://calendly.com/spatel-72k/hhh-training' },
  };
}

export function setDemoChecklistItem(organisationId: string, itemKey: string, done: boolean, now = new Date()): GoLiveChecklist {
  const item = DEMO_CHECKLIST_ITEMS.find(entry => entry.key === itemKey);
  if (!item || item.kind !== 'self') throw new Error('This item cannot be ticked by hand.');
  writeTicks({ ...readTicks(), [itemKey]: { done, at: now.toISOString() } });
  return demoChecklist(organisationId);
}

/**
 * Picks where the checklist comes from each time it is used: the demo store while demo
 * is on, otherwise the server. Nothing reaches the server in demo.
 */
export function goLiveChecklistSource(options: {
  organisationId: string;
  demoActive: () => boolean;
  server: GoLiveChecklistSource;
}): GoLiveChecklistSource {
  return {
    load: async () => (options.demoActive() ? demoChecklist(options.organisationId) : options.server.load()),
    setItem: async (itemKey, done) => (options.demoActive()
      ? setDemoChecklistItem(options.organisationId, itemKey, done)
      : options.server.setItem(itemKey, done)),
  };
}
