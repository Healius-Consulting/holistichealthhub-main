import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { beforeEach } from 'node:test';
import { assertNotDemoWrite, DemoModeWriteError, setDemoNetworkGuard } from '../src/shared/demoGuard.ts';
import {
  clearDemoChecklist,
  DEMO_CHECKLIST_ITEMS,
  DEMO_CHECKLIST_STORAGE_KEY,
  demoChecklist,
  goLiveChecklistSource,
  setDemoChecklistItem,
} from '../src/training/demoChecklist.ts';
import type { GoLiveChecklist } from '../src/shared/goLiveChecklist.ts';

class MemoryStorage {
  private values = new Map<string, string>();
  getItem(key: string) { return this.values.has(key) ? this.values.get(key)! : null; }
  setItem(key: string, value: string) { this.values.set(key, String(value)); }
  removeItem(key: string) { this.values.delete(key); }
  clear() { this.values.clear(); }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  get length() { return this.values.size; }
}

const organisationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
let tab: MemoryStorage;

beforeEach(() => {
  tab = new MemoryStorage();
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, get: () => tab });
  clearDemoChecklist();
});

test('the demo list mirrors the server\'s fixed list, in order, with the same owners and kinds', () => {
  const server = readFileSync(new URL('../services/api-sql/src/domain/organisation/go-live-checklist.ts', import.meta.url), 'utf8');
  const block = server.slice(server.indexOf('export const GO_LIVE_CHECKLIST'), server.indexOf('] as const satisfies'));
  const serverItems = [...block.matchAll(/key: '([a-z_]+)',\s*section: '(\w+)',[\s\S]*?label: '([^']+)',[\s\S]*?owners: \[([^\]]*)\],\s*kind: '(\w+)'/g)]
    .map(match => ({ key: match[1], section: match[2], label: match[3], owners: match[4]!.replace(/'/g, '').split(/,\s*/).join('/'), kind: match[5] }));
  assert.equal(serverItems.length, 11);
  assert.deepEqual(
    DEMO_CHECKLIST_ITEMS.map(item => ({ key: item.key, section: item.section, label: item.label, owners: item.owners.join('/'), kind: item.kind })),
    serverItems,
  );
});

test('the demo list mirrors the server\'s groups and buttons too', () => {
  const server = readFileSync(new URL('../services/api-sql/src/domain/organisation/go-live-checklist.ts', import.meta.url), 'utf8');
  const block = server.slice(server.indexOf('export const GO_LIVE_CHECKLIST'), server.indexOf('] as const satisfies'));
  const serverItems = [...block.matchAll(/key: '([a-z_]+)',\s*section: '\w+',\s*group: '(\w+)',[\s\S]*?link: (null|'\w+'),/g)]
    .map(match => [match[1], match[2], match[3] === 'null' ? null : match[3]!.replace(/'/g, '')]);
  assert.deepEqual(DEMO_CHECKLIST_ITEMS.map(item => [item.key, item.group, item.link]), serverItems);
});

test('the demo checklist starts live, with the demo explored, Worldpay not started and nothing self-ticked', () => {
  const view = demoChecklist(organisationId);
  const done = Object.fromEntries(view.items.map(item => [item.key, item.done]));
  assert.equal(done.platform_live, true);
  assert.equal(done.demo_explored, true);
  assert.equal(done.worldpay_payments, false);
  assert.equal(done.partner_terms_accepted, undefined);
  assert.equal(view.items.filter(item => item.kind === 'self' && item.done).length, 0);
  assert.deepEqual(view.sections.map(section => [section.section, section.percent]), [['required', 33], ['optional', 13]]);
});

test('demo ticks go to the local demo store, survive a reload and clear with the demo', () => {
  setDemoChecklistItem(organisationId, 'sops_approved', true, new Date('2026-11-20T10:00:00.000Z'));
  assert.ok(tab.getItem(DEMO_CHECKLIST_STORAGE_KEY));
  assert.equal(demoChecklist(organisationId).items.find(item => item.key === 'sops_approved')!.done, true);
  setDemoChecklistItem(organisationId, 'sops_approved', false);
  assert.equal(demoChecklist(organisationId).items.find(item => item.key === 'sops_approved')!.done, false);
  setDemoChecklistItem(organisationId, 'formulary_uploaded', true);
  clearDemoChecklist();
  assert.equal(tab.getItem(DEMO_CHECKLIST_STORAGE_KEY), null);
  assert.equal(demoChecklist(organisationId).items.find(item => item.key === 'formulary_uploaded')!.done, false);
});

test('auto items cannot be ticked in demo either', () => {
  for (const key of ['platform_live', 'demo_explored', 'worldpay_payments', 'made_up']) {
    assert.throws(() => setDemoChecklistItem(organisationId, key, true));
  }
});

test('in demo mode the checklist never reaches the server', async () => {
  const calls: string[] = [];
  const server = {
    load: async (): Promise<GoLiveChecklist> => { calls.push('load'); throw new Error('server'); },
    setItem: async (): Promise<GoLiveChecklist> => { calls.push('setItem'); throw new Error('server'); },
  };
  let demo = true;
  const source = goLiveChecklistSource({ organisationId, demoActive: () => demo, server });
  await source.load();
  const ticked = await source.setItem('staff_training', true);
  assert.equal(ticked.items.find(item => item.key === 'staff_training')!.done, true);
  assert.deepEqual(calls, []);

  demo = false;
  await assert.rejects(source.load());
  assert.deepEqual(calls, ['load']);
});

test('the API client guard also refuses a checklist tick while demo is on', () => {
  setDemoNetworkGuard(true);
  try {
    assert.throws(() => assertNotDemoWrite('POST', '/v1/portal/go-live-checklist/items/sops_approved'), DemoModeWriteError);
    assert.doesNotThrow(() => assertNotDemoWrite('GET', '/v1/portal/go-live-checklist'));
  } finally {
    setDemoNetworkGuard(false);
  }
});

test('the record that the demo was opened gets through the guard, and nothing that only starts like it', () => {
  setDemoNetworkGuard(true);
  try {
    assert.doesNotThrow(() => assertNotDemoWrite('POST', '/v1/portal/go-live-checklist/demo-opened'));
    assert.throws(() => assertNotDemoWrite('POST', '/v1/portal/go-live-checklist/demo-opened/x'), DemoModeWriteError);
    assert.throws(() => assertNotDemoWrite('POST', '/v1/portal/go-live-checklist/items/demo_explored'), DemoModeWriteError);
  } finally {
    setDemoNetworkGuard(false);
  }
});

test('opening demo mode, from anywhere, records it before demo starts', () => {
  const hook = readFileSync(new URL('../src/components/useDemoMode.ts', import.meta.url), 'utf8');
  const turnOn = hook.slice(hook.indexOf('const turnOn'), hook.indexOf('const returnToLive'));
  assert.ok(turnOn.indexOf('recordDemoOpened()') > 0);
  assert.ok(turnOn.indexOf('recordDemoOpened()') < turnOn.indexOf('enterDemo('));
});

test('the login prompt waits for go-live, and never comes back for Worldpay', () => {
  const item = (key: string, done: boolean) => ({ key, done });
  const due = (live: boolean, requiredComplete: boolean) => goLivePromptDue({ items: [item('platform_live', live), item('sops_approved', requiredComplete)], requiredComplete });
  assert.equal(due(false, false), false, 'not before go-live: that waits on HHH and Curaleaf');
  assert.equal(due(true, false), true);
  assert.equal(due(true, true), false);
  const prompt = readFileSync(new URL('../src/components/GoLiveChecklist.tsx', import.meta.url), 'utf8');
  assert.match(prompt, /goLivePromptDue\(checklist\)/);
});

test('Return to live, Reset demo and entering demo clear the demo checklist', () => {
  const source = readFileSync(new URL('../src/training/demoMode.ts', import.meta.url), 'utf8');
  for (const name of ['enterDemo', 'resetDemo', 'leaveDemo']) {
    const body = source.match(new RegExp(`export function ${name}\\([\\s\\S]*?\\n}`))?.[0];
    assert.ok(body, name);
    assert.match(body, /clearDemoChecklist\(\)/, name);
  }
});

import { checklistDetailSegments, checklistDetailText, checklistGroupOf, goLivePromptDue, parseChecklistTarget } from '../src/shared/goLiveChecklist.ts';
import { GO_LIVE_CHECKLIST as SERVER_ITEMS } from '../services/api-sql/src/domain/organisation/go-live-checklist.ts';
import { settingsHref, settingsTargetFromSearch } from '../src/routing/settingsLink.ts';

test('helper lines carry links to Settings, a content pack group or the training page (FB-12 to FB-16)', () => {
  const segments = checklistDetailSegments('Turn on X in [Settings > Organisation > Pharmacy](settings:organisation#settings-card-pharmacy). Leave it.');
  assert.deepEqual(segments, [
    { text: 'Turn on X in ' },
    { text: 'Settings > Organisation > Pharmacy', target: { kind: 'settings', section: 'organisation', anchor: 'settings-card-pharmacy' } },
    { text: '. Leave it.' },
  ]);
  assert.deepEqual(parseChecklistTarget('pack:A.1'), { kind: 'pack', group: 'A.1' });
  assert.deepEqual(parseChecklistTarget('training'), { kind: 'training' });
  assert.equal(parseChecklistTarget('https://evil.example'), null);
  assert.equal(parseChecklistTarget('settings:nowhere'), null);
  // Every link in the real list resolves, and the words read the same without the links.
  for (const item of SERVER_ITEMS) {
    if (!item.detail) continue;
    for (const match of item.detail.matchAll(/\]\(([^)]+)\)/g)) assert.ok(parseChecklistTarget(match[1]!), `${item.key}: ${match[1]}`);
    assert.equal(checklistDetailText(item.detail).includes(']('), false);
  }
  assert.equal(checklistDetailText('Find the SOPs in [Pack A, Compliance, in Settings > Assets](pack:A.1).'), 'Find the SOPs in Pack A, Compliance, in Settings > Assets.');
});

test('Settings links round-trip through the address bar', () => {
  const href = settingsHref({ section: 'assets', focus: 'content-pack-group-0.1' }, '/pharmacy');
  assert.equal(href, '/pharmacy/settings?section=assets&focus=content-pack-group-0.1');
  assert.deepEqual(settingsTargetFromSearch(href.slice(href.indexOf('?'))), { section: 'assets', focus: 'content-pack-group-0.1' });
  assert.equal(settingsTargetFromSearch('?section=admin'), null);
  assert.deepEqual(settingsTargetFromSearch('?section=organisation&focus=<script>'), { section: 'organisation', focus: null });
});

test('every item lands under a heading, even from an API older than the one list', () => {
  assert.equal(checklistGroupOf({ group: 'get_to_know', section: 'optional' }), 'get_to_know');
  assert.equal(checklistGroupOf({ group: null as never, section: 'optional' }), 'extras');
  assert.equal(checklistGroupOf({ group: 'platform_live', section: 'required' }), 'platform_live');
  assert.equal(checklistGroupOf({ group: 'made_up' as never, section: 'required' }), 'service_live');
});
