import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, value); },
};
const { GO_LIVE_SNOOZE_DAYS, goLiveSnoozedFor, snoozeGoLiveChecklist } = await import('../src/onboarding/goLiveSnooze.ts');

test('Remind me in 3 days hides the Go-Live Checklist for that person for three days', () => {
  const now = Date.UTC(2026, 11, 10, 9);
  const day = 24 * 60 * 60 * 1000;
  snoozeGoLiveChecklist('amina', now);
  assert.equal(GO_LIVE_SNOOZE_DAYS, 3);
  assert.equal(goLiveSnoozedFor('amina', now + 2 * day), true);
  assert.equal(goLiveSnoozedFor('amina', now + 3 * day + 1), false, 'back after three days');
  assert.equal(goLiveSnoozedFor('sam', now + day), false, 'only the person who chose it');
});

test('the prompt offers both reminders', () => {
  const source = readFileSync(new URL('../src/components/GoLiveChecklist.tsx', import.meta.url), 'utf8');
  assert.match(source, /Remind Me in \{GO_LIVE_SNOOZE_DAYS\} Days/);
  assert.match(source, /Remind Me Next Time/);
});
