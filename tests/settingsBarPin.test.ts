import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const settings = readFileSync(new URL('../src/pages/PharmacySettings.tsx', import.meta.url), 'utf8');

test('the Settings bar pins to the page scroller even before the cards have loaded', () => {
  const finder = settings.slice(settings.indexOf('function scrollParentOf('), settings.indexOf('return document.scrollingElement'));
  assert.match(finder, /overflowY === 'auto' \|\| overflowY === 'scroll'\) return node;/);
  assert.doesNotMatch(finder, /scrollHeight/, 'must not wait for the page to overflow');
  const update = settings.slice(settings.indexOf('const update = () => {'), settings.indexOf('const pin = () => {'));
  assert.match(update, /pin\(\);/, 'the bar is re-pinned as staff scroll');
});
