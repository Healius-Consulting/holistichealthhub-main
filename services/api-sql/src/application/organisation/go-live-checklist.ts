import { HttpError } from '../../domain/common/errors.js';
import {
  buildGoLiveChecklist,
  checklistDefinition,
  DEMO_EXPLORED_KEY,
  worldpayValidatedAt,
  type ChecklistTickRecord,
  type GoLiveChecklistView,
} from '../../domain/organisation/go-live-checklist.js';
import { compactGphcNumber } from '../../domain/pharmacy-onboarding/request.js';
import type { IntegrationConnectionRecord } from '../../repositories/ports/integration.port.js';
import type { OrganisationRecord } from '../../repositories/ports/organisation.port.js';
import type { ClickupHooks } from '../clickup/clickup-hooks.js';

export type GoLiveChecklistDeps = {
  findOrganisation(organisationId: string): Promise<OrganisationRecord | null>;
  checklistRepo: {
    listTicks(organisationId: string): Promise<ChecklistTickRecord[]>;
    saveTick(tick: ChecklistTickRecord): Promise<void>;
    /**
     * When the branch sent the Worldpay form. Today this reads the GPhC-keyed
     * PharmacyWorldpaySubmission note; a per-branch "form submitted" record plugs in here.
     */
    worldpayFormSubmittedAt(compactGphc: string, organisationId?: string): Promise<string | null>;
  };
  findWorldpayConnection(organisationId: string): Promise<IntegrationConnectionRecord | null>;
  clickup: Pick<ClickupHooks, 'checklistProgress'>;
  now?: () => Date;
};

async function organisationOrThrow(deps: GoLiveChecklistDeps, organisationId: string) {
  const organisation = await deps.findOrganisation(organisationId);
  if (!organisation) throw new HttpError(404, 'Pharmacy record not found.', 'NOT_FOUND');
  return organisation;
}

async function checklistFor(deps: GoLiveChecklistDeps, organisation: OrganisationRecord): Promise<GoLiveChecklistView> {
  const gphc = compactGphcNumber(organisation.gphcNumber);
  const [ticks, worldpayFormSubmittedAt, worldpay] = await Promise.all([
    deps.checklistRepo.listTicks(organisation.id),
    gphc ? deps.checklistRepo.worldpayFormSubmittedAt(gphc, organisation.id) : Promise.resolve(null),
    deps.findWorldpayConnection(organisation.id),
  ]);
  return buildGoLiveChecklist(organisation.id, {
    organisationStatus: organisation.status,
    worldpayFormSubmittedAt,
    worldpayValidatedAt: worldpayValidatedAt(worldpay),
  }, ticks);
}

async function reportProgress(deps: GoLiveChecklistDeps, organisation: OrganisationRecord, view: GoLiveChecklistView) {
  try {
    await deps.clickup.checklistProgress({ organisation, percent: view.percent });
  } catch {
    // The hooks already swallow their own errors; this is belt and braces.
  }
}

export async function loadGoLiveChecklist(deps: GoLiveChecklistDeps, organisationId: string): Promise<GoLiveChecklistView> {
  return checklistFor(deps, await organisationOrThrow(deps, organisationId));
}

/**
 * The pharmacy ticks or unticks one of its self-declared items. Items that tick
 * themselves (the Worldpay and demo items among them) can't be ticked by hand. ClickUp is told
 * the new overall percentage; that never fails the tick.
 */
export async function setGoLiveChecklistItem(
  deps: GoLiveChecklistDeps,
  input: { organisationId: string; itemKey: string; done: boolean; uid: string },
): Promise<GoLiveChecklistView> {
  const definition = checklistDefinition(input.itemKey);
  if (!definition) throw new HttpError(404, 'That checklist item does not exist.', 'CHECKLIST_ITEM_NOT_FOUND');
  if (definition.kind !== 'self') {
    throw new HttpError(
      409,
      'This item ticks itself when the platform sees it done, so it cannot be ticked by hand.',
      'CHECKLIST_ITEM_NOT_SELF_DECLARED',
    );
  }
  const organisation = await organisationOrThrow(deps, input.organisationId);
  await deps.checklistRepo.saveTick({
    organisationId: organisation.id,
    itemKey: definition.key,
    status: input.done ? 'DONE' : 'OPEN',
    tickedByUid: input.uid,
    tickedAt: (deps.now?.() ?? new Date()).toISOString(),
  });
  const view = await checklistFor(deps, organisation);
  await reportProgress(deps, organisation, view);
  return view;
}

/**
 * Someone at the branch is opening the demo account. The first time ticks "Explore the
 * demo account" with who and when; later openings change nothing, so the date stays the
 * first one. The portal calls this just before demo mode starts, because demo mode
 * refuses every write.
 */
export async function recordDemoOpened(
  deps: GoLiveChecklistDeps,
  input: { organisationId: string; uid: string },
): Promise<GoLiveChecklistView> {
  const organisation = await organisationOrThrow(deps, input.organisationId);
  const ticks = await deps.checklistRepo.listTicks(organisation.id);
  if (ticks.some(tick => tick.itemKey === DEMO_EXPLORED_KEY && tick.status === 'DONE')) {
    return checklistFor(deps, organisation);
  }
  await deps.checklistRepo.saveTick({
    organisationId: organisation.id,
    itemKey: DEMO_EXPLORED_KEY,
    status: 'DONE',
    tickedByUid: input.uid,
    tickedAt: (deps.now?.() ?? new Date()).toISOString(),
  });
  const view = await checklistFor(deps, organisation);
  await reportProgress(deps, organisation, view);
  return view;
}
