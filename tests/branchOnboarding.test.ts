import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  awaitingSetupBanner,
  formatOnboardingDate,
  GENERIC_HOLD_MESSAGE,
  holdMessageFromDetails,
  holdMessageOrGeneric,
  textWithEmailLinks,
  pharmacyAccountState,
  pharmacyAccountStateFromCode,
  PHARMACY_ACCOUNT_STATE_COPY,
  preLiveLockedScreen,
} from '../src/onboarding/branchOnboarding.ts';
import { pharmsmartOnboardingBookingUrl } from '../src/auth/pharmsmart-login.ts';
import { shouldDispatchSessionEnded } from '../src/shared/sessionEnded.ts';

test('the status card has four states, and Live has none', () => {
  assert.equal(pharmacyAccountState('onboarding'), 'being_set_up');
  assert.equal(pharmacyAccountState('intake_live'), 'being_set_up');
  assert.equal(pharmacyAccountState('on_hold'), 'on_hold');
  assert.equal(pharmacyAccountState('paused'), 'suspended');
  assert.equal(pharmacyAccountState('offboarded'), 'offboarded');
  assert.equal(pharmacyAccountState('live'), null);
  assert.equal(pharmacyAccountState(undefined), null);
});

test('the refusal codes map to on hold, suspended and offboarded', () => {
  assert.equal(pharmacyAccountStateFromCode('PHARMACY_ON_HOLD'), 'on_hold');
  assert.equal(pharmacyAccountStateFromCode('PHARMACY_SUSPENDED'), 'suspended');
  assert.equal(pharmacyAccountStateFromCode('PHARMACY_OFFBOARDED'), 'offboarded');
  assert.match(PHARMACY_ACCOUNT_STATE_COPY.offboarded.body, /copy of its records/);
  assert.equal(pharmacyAccountStateFromCode('SESSION_IDLE_EXPIRED'), null);
  assert.equal(pharmacyAccountStateFromCode(null), null);
  assert.equal(PHARMACY_ACCOUNT_STATE_COPY.on_hold.title, 'Your application is on hold');
});

test('a pharmacy on hold is signed out wherever it is, like a suspended one', () => {
  assert.equal(shouldDispatchSessionEnded(403, 'PHARMACY_ON_HOLD', '/patients'), true);
  assert.equal(shouldDispatchSessionEnded(403, 'PHARMACY_SUSPENDED', '/orders'), true);
  assert.equal(shouldDispatchSessionEnded(403, 'PHARMACY_OFFBOARDED', '/orders'), true);
  assert.equal(shouldDispatchSessionEnded(403, 'PHARMACY_ON_HOLD', '/login'), false);
  assert.equal(shouldDispatchSessionEnded(403, 'FORBIDDEN', '/patients'), false);
});

const HOLD = {
  reason: 'CURALEAF_DECLINED',
  heading: 'Your application is on hold',
  paragraphs: [
    'Curaleaf Laboratories were not able to open an account for Shah Pharmacy, so we cannot set up your Holistic Health Hub account at the moment.',
    'Healius Consulting will be in touch about what happens next. You do not need to do anything for now.',
  ],
  footer: 'Questions? Email onboarding@holistichealthhub.live',
};

test('the hold message is read from a PHARMACY_ON_HOLD refusal\'s details', () => {
  assert.deepEqual(holdMessageFromDetails({ hold: HOLD }), HOLD);
  assert.equal(holdMessageFromDetails(null), null);
  assert.equal(holdMessageFromDetails([{ path: 'x', message: 'y' }]), null, 'field issues are not a hold');
  assert.equal(holdMessageFromDetails({ hold: { ...HOLD, heading: '' } }), null);
  assert.equal(holdMessageFromDetails({ hold: { ...HOLD, paragraphs: [1, 2] } }), null);
});

test('the page shows the reason\'s wording, or a generic message when the server sent none', () => {
  const shown = holdMessageOrGeneric({ ...HOLD, paragraphs: [...HOLD.paragraphs, '  '] });
  assert.equal(shown.heading, 'Your application is on hold');
  assert.deepEqual(shown.paragraphs, HOLD.paragraphs, 'blank paragraphs are dropped');
  assert.equal(holdMessageOrGeneric(null), GENERIC_HOLD_MESSAGE);
  assert.equal(GENERIC_HOLD_MESSAGE.heading, 'Your application is on hold');
  assert.equal(GENERIC_HOLD_MESSAGE.footer, 'Questions? Email onboarding@holistichealthhub.live');
});

test('the footer\'s email address becomes a link', () => {
  assert.deepEqual(textWithEmailLinks('Questions? Email onboarding@holistichealthhub.live'), [
    { kind: 'text', text: 'Questions? Email ' },
    { kind: 'email', address: 'onboarding@holistichealthhub.live' },
  ]);
  assert.deepEqual(textWithEmailLinks('Email a@b.co or c@d.co.uk.'), [
    { kind: 'text', text: 'Email ' },
    { kind: 'email', address: 'a@b.co' },
    { kind: 'text', text: ' or ' },
    { kind: 'email', address: 'c@d.co.uk' },
    { kind: 'text', text: '.' },
  ]);
  assert.deepEqual(textWithEmailLinks('No address here'), [{ kind: 'text', text: 'No address here' }]);
});

test('the banner shows while awaiting Curaleaf, with the submission date', () => {
  const banner = awaitingSetupBanner({ status: 'onboarding', workspaceMode: 'training', demo: false, submittedAt: '2026-11-19T14:05:00.000Z' });
  assert.ok(banner);
  assert.equal(banner.title, 'Your forms have been submitted — your account is awaiting set-up');
  assert.equal(banner.submitted, 'Submitted 19 November 2026');
  assert.match(banner.body, /eligibility link is already open/);
  assert.match(banner.body, /Ordering opens when your account goes live/);
});

test('the banner leaves out a missing date rather than printing a bad one', () => {
  assert.equal(awaitingSetupBanner({ status: 'onboarding', workspaceMode: 'training', demo: false, submittedAt: null })?.submitted, null);
  assert.equal(awaitingSetupBanner({ status: 'onboarding', workspaceMode: 'training', demo: false, submittedAt: 'not a date' })?.submitted, null);
  assert.equal(formatOnboardingDate('2026-03-29T23:30:00.000Z'), '30 March 2026', 'dates are in UK time');
});

test('the banner clears at Live and gives way to Demo mode', () => {
  assert.equal(awaitingSetupBanner({ status: 'live', workspaceMode: 'live', demo: false, submittedAt: null }), null);
  assert.equal(awaitingSetupBanner({ status: 'onboarding', workspaceMode: 'live', demo: false, submittedAt: null }), null);
  assert.equal(awaitingSetupBanner({ status: 'onboarding', workspaceMode: 'training', demo: true, submittedAt: null }), null);
  assert.equal(awaitingSetupBanner({ status: 'paused', workspaceMode: 'training', demo: false, submittedAt: null }), null);
});

test('stock, prices and orders wait for go-live, but patients and eligibility do not', () => {
  const preLive = { workspaceMode: 'training', demo: false, sandbox: false };
  for (const screen of ['formulary', 'create', 'orders']) assert.equal(preLiveLockedScreen(screen, preLive), true, screen);
  for (const screen of ['home', 'patients', 'finance', 'settings', 'contacts', 'onboarding']) assert.equal(preLiveLockedScreen(screen, preLive), false, screen);
});

test('nothing is locked live, in Demo mode, or in the local sandbox', () => {
  assert.equal(preLiveLockedScreen('orders', { workspaceMode: 'live', demo: false, sandbox: false }), false);
  assert.equal(preLiveLockedScreen('orders', { workspaceMode: 'training', demo: true, sandbox: false }), false);
  assert.equal(preLiveLockedScreen('orders', { workspaceMode: 'training', demo: false, sandbox: true }), false);
});

test('a booking can carry a UTM tag; other bookings do not', () => {
  const person = { firstName: 'Asha', lastName: 'Patel', email: 'asha@example.co.uk' };
  const tagged = new URL(pharmsmartOnboardingBookingUrl(person, { utm: { source: 'hhh-portal', campaign: 'onboarding' } }));
  assert.equal(tagged.searchParams.get('utm_source'), 'hhh-portal');
  assert.equal(tagged.searchParams.get('utm_campaign'), 'onboarding');
  assert.equal(tagged.searchParams.get('name'), 'Asha Patel');
  const plain = new URL(pharmsmartOnboardingBookingUrl(person));
  assert.equal(plain.searchParams.get('utm_source'), null);
  assert.equal(plain.searchParams.get('utm_campaign'), null);
});

test('the portal shows one Under Process banner, and the Onboarding page has one list: the go-live checklist', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.equal((app.match(/<AwaitingSetupBanner/g) ?? []).length, 1);
  assert.doesNotMatch(app, /'Awaiting Curaleaf' :/, 'the old Step 1 banner text is gone');
  const page = readFileSync(new URL('../src/pages/PharmacyOnboarding.tsx', import.meta.url), 'utf8');
  assert.equal((page.match(/<GoLiveChecklist\b/g) ?? []).length, 1);
  assert.doesNotMatch(page, /onboardingQueue|pharmacy-onboarding__queue|Book a Call/, 'the separate Onboarding queue is gone');
  const header = readFileSync(new URL('../src/components/Header.tsx', import.meta.url), 'utf8');
  assert.match(header, /screen: 'onboarding'/);
});

test('signing the Partner Terms on the Onboarding page opens the Worldpay form only when the pharmacy was on its way to it', () => {
  const page = readFileSync(new URL('../src/pages/PharmacyOnboarding.tsx', import.meta.url), 'utf8');
  const accepted = page.slice(page.indexOf('onAccepted={() => {'), page.indexOf('<WorldpayApplicationForm'));
  assert.match(accepted, /if \(worldpayAfterTerms\) setWorldpayOpen\(true\)/);
  assert.equal((page.match(/setWorldpayOpen\(true\)/g) ?? []).length, 2, 'the Worldpay button, and after Terms opened from it');
  assert.match(page, /onClick=\{\(\) => \{ setWorldpayAfterTerms\(false\); setTermsOpen\(true\); \}\}>Read and Sign/);
});
