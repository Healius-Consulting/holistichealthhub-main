import assert from 'node:assert/strict';
import test from 'node:test';
import { discountFieldValue, discountFromField, discountPence } from '../src/utils/commercial.ts';

// The Step 4 discount field shows pounds; the order holds an amount in pence, as the
// server stores orderDiscountPence and discountPence() reads it.

test('typing 5 in £ mode is a £5 discount', () => {
  const discount = discountFromField('amount', 5);
  assert.deepEqual(discount, { mode: 'amount', amount: 500 });
  assert.equal(discountPence(10_000, discount), 500);
  assert.equal(discountFieldValue(discount), 5);
});

test('pence typed as pounds round to the penny', () => {
  assert.equal(discountFromField('amount', 9.5).amount, 950);
  assert.equal(discountFromField('amount', 19.99).amount, 1_999);
  assert.equal(discountFieldValue({ mode: 'amount', amount: 1_999 }), 19.99);
});

test('a percentage is held and shown as it is', () => {
  const discount = discountFromField('percent', 10);
  assert.deepEqual(discount, { mode: 'percent', amount: 10 });
  assert.equal(discountPence(9_500, discount), 950);
  assert.equal(discountFieldValue(discount), 10);
});

test('a discount from a saved order shows in pounds, so a redraft reads £9.50, not 950', () => {
  // mapPortalOrder turns orderDiscountPence 950 into an amount of 950 pence.
  assert.equal(discountFieldValue({ mode: 'amount', amount: 950 }), 9.5);
});

test('switching between £ and % keeps the number shown', () => {
  const pounds = discountFromField('amount', 5);
  const percent = discountFromField('percent', discountFieldValue(pounds));
  assert.deepEqual(percent, { mode: 'percent', amount: 5 });
  assert.deepEqual(discountFromField('amount', discountFieldValue(percent)), pounds);
});

test('no discount shows an empty field', () => {
  assert.equal(discountFieldValue(null), 0);
  assert.equal(discountFieldValue(undefined), 0);
  assert.equal(discountFieldValue({ mode: 'percent', amount: 0 }), 0);
});
