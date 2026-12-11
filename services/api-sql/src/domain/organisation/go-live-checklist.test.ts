import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildGoLiveChecklist,
  checklistItemId,
  GO_LIVE_CHECKLIST,
  WORLDPAY_STARTED_DETAIL,
  worldpayValidatedAt,
  type ChecklistSignals,
  type ChecklistTickRecord,
} from './go-live-checklist.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

function signals(overrides: Partial<ChecklistSignals> = {}): ChecklistSignals {
  return {
    organisationStatus: 'ONBOARDING',
    worldpayFormSubmittedAt: null,
    worldpayValidatedAt: null,
    ...overrides,
  };
}

function tick(itemKey: string, status: 'DONE' | 'OPEN' = 'DONE', organisationId = ORG): ChecklistTickRecord {
  return { organisationId, itemKey, status, tickedByUid: 'staff-1', tickedAt: '2026-11-20T10:00:00.000Z' };
}

describe('go-live checklist list (brief 2.5, one list from 11 Dec 2026)', () => {
  it('runs Your account, Before you take patients, Get to know the platform, then Optional', () => {
    assert.deepEqual(
      GO_LIVE_CHECKLIST.map(item => [item.section, item.group, item.key, item.owners.join('/')]),
      [
        ['required', 'platform_live', 'platform_live', 'HHH/Curaleaf'],
        ['required', 'service_live', 'sops_approved', 'Pharmacy'],
        ['required', 'service_live', 'formulary_uploaded', 'Pharmacy'],
        ['optional', 'get_to_know', 'demo_explored', 'Pharmacy'],
        ['optional', 'get_to_know', 'staff_training', 'Pharmacy'],
        ['optional', 'extras', 'worldpay_payments', 'Pharmacy'],
        ['optional', 'extras', 'branding_details', 'Pharmacy'],
        ['optional', 'extras', 'delivery_enabled', 'Pharmacy'],
        ['optional', 'extras', 'website_updated', 'Pharmacy'],
        ['optional', 'extras', 'posters_leaflets', 'Pharmacy'],
        ['optional', 'extras', 'patientsmart_campaign', 'Pharmacy'],
      ],
    );
  });

  it('has no Partner Terms item (the login gate already makes every branch sign) and no demo call', () => {
    const keys = GO_LIVE_CHECKLIST.map(item => item.key as string);
    for (const gone of ['partner_terms_accepted', 'worldpay_credentials_validated', 'worldpay_setup', 'demo_call']) {
      assert.ok(!keys.includes(gone), gone);
    }
  });

  it('marks Curaleaf, demo and Worldpay as ticking themselves, and the rest self-declared', () => {
    const kinds = Object.fromEntries(GO_LIVE_CHECKLIST.map(item => [item.key, item.kind]));
    for (const key of ['platform_live', 'demo_explored', 'worldpay_payments']) assert.equal(kinds[key], 'auto', key);
    for (const key of ['sops_approved', 'formulary_uploaded', 'staff_training', 'patientsmart_campaign', 'website_updated', 'posters_leaflets', 'branding_details', 'delivery_enabled']) {
      assert.equal(kinds[key], 'self', key);
    }
  });

  it('says on the Worldpay item itself that it is optional', () => {
    const worldpay = GO_LIVE_CHECKLIST.find(item => item.key === 'worldpay_payments')!;
    assert.equal(worldpay.section, 'optional');
    assert.match(worldpay.label, /\(optional\)/);
    assert.match(worldpay.detail, /now, later or not at all/);
  });
});

describe('auto-ticking items', () => {
  const item = (key: string, overrides: Partial<ChecklistSignals> = {}, ticks: ChecklistTickRecord[] = []) =>
    buildGoLiveChecklist(ORG, signals(overrides), ticks).items.find(entry => entry.key === key)!;

  it('ticks Platform live only at LIVE, and says Under process until then', () => {
    assert.equal(item('platform_live', { organisationStatus: 'ONBOARDING' }).done, false);
    assert.equal(item('platform_live', { organisationStatus: 'ONBOARDING' }).status, 'Under process');
    assert.equal(item('platform_live', { organisationStatus: 'PAUSED' }).done, false);
    const live = item('platform_live', { organisationStatus: 'LIVE' });
    assert.equal(live.done, true);
    assert.equal(live.status, null);
  });

  it('ticks the demo item from the record of its first opening, with who and when', () => {
    assert.equal(item('demo_explored').done, false);
    const opened = item('demo_explored', {}, [tick('demo_explored')]);
    assert.equal(opened.done, true);
    assert.equal(opened.doneAt, '2026-11-20T10:00:00.000Z');
    assert.equal(opened.tickedByUid, 'staff-1');
  });

  it('shows Worldpay as open, then In progress once started, then done once connected', () => {
    const fresh = item('worldpay_payments');
    assert.deepEqual([fresh.done, fresh.status, fresh.statusAt], [false, null, null]);
    assert.match(fresh.detail!, /not at all/);

    const started = item('worldpay_payments', { worldpayFormSubmittedAt: '2026-11-20T09:00:00.000Z' });
    assert.deepEqual([started.done, started.status, started.statusAt], [false, 'In progress', '2026-11-20T09:00:00.000Z']);
    assert.equal(started.detail, WORLDPAY_STARTED_DETAIL);
    assert.equal(started.section, 'optional');

    const connected = item('worldpay_payments', { worldpayFormSubmittedAt: '2026-11-20T09:00:00.000Z', worldpayValidatedAt: '2026-11-21T09:00:00.000Z' });
    assert.deepEqual([connected.done, connected.doneAt, connected.status], [true, '2026-11-21T09:00:00.000Z', null]);
  });

  it('never lets Worldpay hold up Required, whatever stage it is at', () => {
    for (const overrides of [{}, { worldpayFormSubmittedAt: '2026-11-20T09:00:00.000Z' }, { worldpayValidatedAt: '2026-11-20T09:00:00.000Z' }]) {
      const view = buildGoLiveChecklist(ORG, signals({ organisationStatus: 'LIVE', ...overrides }), [tick('sops_approved'), tick('formulary_uploaded')]);
      assert.equal(view.requiredComplete, true);
      assert.equal(view.sections[0]!.total, 3);
    }
  });

  it('ignores a stored tick on Curaleaf or Worldpay', () => {
    const view = buildGoLiveChecklist(ORG, signals(), [tick('platform_live'), tick('worldpay_payments')]);
    assert.equal(view.items.find(entry => entry.key === 'platform_live')!.done, false);
    assert.equal(view.items.find(entry => entry.key === 'worldpay_payments')!.done, false);
  });

  it('counts only a live, ACTIVE, stored Worldpay connection that Worldpay answered as validated', () => {
    const base = { status: 'ACTIVE', environment: 'PRODUCTION', secretResourceName: 'projects/p/secrets/s', lastSuccessfulAt: '2026-11-21T09:00:00.000Z', validatedAt: null };
    assert.equal(worldpayValidatedAt(base), '2026-11-21T09:00:00.000Z');
    assert.equal(worldpayValidatedAt({ ...base, environment: 'TEST' }), null);
    assert.equal(worldpayValidatedAt({ ...base, status: 'DISCONNECTED' }), null);
    assert.equal(worldpayValidatedAt({ ...base, status: 'ERROR' }), null);
    assert.equal(worldpayValidatedAt({ ...base, secretResourceName: null }), null);
    assert.equal(worldpayValidatedAt({ ...base, lastSuccessfulAt: null }), null);
    assert.equal(worldpayValidatedAt(null), null);
  });
});

describe('self-declared ticks and percentages', () => {
  it('uses the latest stored status of a self-declared item', () => {
    const view = buildGoLiveChecklist(ORG, signals(), [tick('sops_approved'), tick('formulary_uploaded', 'OPEN')]);
    const sops = view.items.find(item => item.key === 'sops_approved')!;
    assert.equal(sops.done, true);
    assert.equal(sops.tickedByUid, 'staff-1');
    assert.equal(view.items.find(item => item.key === 'formulary_uploaded')!.done, false);
  });

  it('never uses another branch\'s ticks', () => {
    const view = buildGoLiveChecklist(ORG, signals(), [tick('sops_approved', 'DONE', OTHER)]);
    assert.equal(view.items.find(item => item.key === 'sops_approved')!.done, false);
  });

  it('matches ticks whether the id is hyphenated or compact', () => {
    const view = buildGoLiveChecklist(ORG, signals(), [tick('sops_approved', 'DONE', ORG.replaceAll('-', ''))]);
    assert.equal(view.items.find(item => item.key === 'sops_approved')!.done, true);
  });

  it('works out a percentage for each section and overall', () => {
    // Required: platform live, SOPs, formulary (3). Optional: demo, training, Worldpay + 5 (8).
    const view = buildGoLiveChecklist(ORG, signals({ organisationStatus: 'LIVE' }), [
      tick('sops_approved'),
      tick('staff_training'),
    ]);
    assert.deepEqual(view.sections, [
      { section: 'required', done: 2, total: 3, percent: 67 },
      { section: 'optional', done: 1, total: 8, percent: 13 },
    ]);
    assert.equal(view.percent, 27);
    assert.equal(view.requiredComplete, false);
    assert.equal(view.complete, false);
  });

  it('is required-complete once every Required item is done', () => {
    const view = buildGoLiveChecklist(ORG, signals({ organisationStatus: 'LIVE' }), [
      tick('sops_approved'),
      tick('formulary_uploaded'),
    ]);
    assert.equal(view.sections[0]!.percent, 100);
    assert.equal(view.requiredComplete, true);
  });
});

describe('checklistItemId', () => {
  it('gives a branch and item the same row id every time, whatever the uuid spelling', () => {
    const dashed = 'cd177d0c-0a19-42a5-9a75-107fcf0be08b';
    const compact = 'cd177d0c0a1942a59a75107fcf0be08b';
    assert.equal(checklistItemId(dashed, 'sops_approved'), checklistItemId(compact, 'sops_approved'));
    assert.match(checklistItemId(dashed, 'sops_approved'), /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('gives each item and each branch its own row', () => {
    const branch = 'cd177d0c-0a19-42a5-9a75-107fcf0be08b';
    assert.notEqual(checklistItemId(branch, 'sops_approved'), checklistItemId(branch, 'staff_training'));
    assert.notEqual(checklistItemId(branch, 'sops_approved'), checklistItemId('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'sops_approved'));
  });
});
