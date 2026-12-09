import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const dialog = readFileSync(new URL('../src/components/ConfirmDialog.tsx', import.meta.url), 'utf8');
const step4 = readFileSync(new URL('../src/pages/create-order/Step4CheckoutPanel.tsx', import.meta.url), 'utf8');

test('a confirm with a statement to tick keeps Continue off until it is ticked', () => {
  assert.match(dialog, /const blocked = Boolean\(acknowledge\) && !acknowledged;/);
  assert.match(dialog, /disabled=\{busy \|\| blocked\} onClick=\{onConfirm\}/);
  assert.match(dialog, /<input type="checkbox" checked=\{acknowledged\}/);
});

test('every new order asks staff to confirm their margins; a paid replacement does not', () => {
  assert.match(step4, /acknowledge: paidRedo \? undefined : 'Are you sure you want to use these margins\? You cannot change them unless you cancel the order before the patient has paid\.'/);
});
