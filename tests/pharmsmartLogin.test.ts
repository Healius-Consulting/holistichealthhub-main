import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PHARMSMART_ONBOARDING_PACKETS, pharmsmartLoginQuery, pharmsmartOnboardingBookingUrl, pharmsmartRedeemNext, rememberPharmsmartLogin, resetPharmsmartLoginNotice } from '../src/auth/pharmsmart-login.ts';

test('a Pharmsmart login keeps only the opaque token and removes it from the address', () => {
  const result = pharmsmartLoginQuery('?token=opaque-token&returnTo=%2Fpharmacy&email=person@pharmacy.test&name=Sylvia');
  assert.equal(result.token, 'opaque-token');
  assert.equal(result.hasToken, true);
  assert.equal(result.searchWithoutToken.includes('token='), false);
  assert.match(result.searchWithoutToken, /returnTo=%2Fpharmacy/);
  assert.match(result.searchWithoutToken, /email=person%40pharmacy\.test/);
  assert.match(result.searchWithoutToken, /name=Sylvia/);
  assert.equal(result.searchWithoutToken.includes('token'), false);
  assert.equal('email' in result, false);
  assert.equal('name' in result, false);
});

test('email and name without a token are not a PharmSmart login', () => {
  const result = pharmsmartLoginQuery('?email=person@pharmacy.test&name=Sylvia');
  assert.equal(result.hasToken, false);
  assert.equal(result.token, '');
});

test('an ordinary login URL is unchanged', () => {
  assert.deepEqual(pharmsmartLoginQuery(''), { token: '', hasToken: false, searchWithoutToken: '' });
  assert.deepEqual(pharmsmartLoginQuery('?returnTo=%2F'), { token: '', hasToken: false, searchWithoutToken: '?returnTo=%2F' });
});

test('a welcome redemption stays on the guide and does not open a session', () => {
  const next = pharmsmartRedeemNext({
    status: 'welcome',
    gphcNumber: '1028845',
    odsCode: 'FA123',
    prefill: { pharmacyName: 'Combe Down Pharmacy', deliveryAddress: 'Combe Down, Bath, BA2 5EP' },
  });
  assert.equal(next.action, 'welcome');
  assert.equal('customToken' in next, false);
  if (next.action !== 'welcome') return;
  assert.deepEqual(next.welcome.prefill, { pharmacyName: 'Combe Down Pharmacy', deliveryAddress: 'Combe Down, Bath, BA2 5EP' });
  assert.equal(next.welcome.gphcNumber, '1028845');
  assert.equal(next.welcome.odsCode, 'FA123');
  assert.equal(next.welcome.onboardingRequest, null);
  assert.equal(next.welcome.termsRequest, null);
  // PharmSmart sends no person (Dec 2026): nothing about one is invented.
  assert.equal(next.welcome.email, null);
  assert.equal(next.welcome.firstName, null);
  assert.equal(next.welcome.lastName, null);
  assert.equal('pharmsmartPharmacyId' in next.welcome, false);
  assert.equal('pharmsmartTicket' in next.welcome, false);
});

test('the demo booking link carries a known person and embeds on the portal', () => {
  const person = { firstName: 'Amina', lastName: 'Khan', email: 'amina@pharmacy.test' };
  const booking = new URL(pharmsmartOnboardingBookingUrl(person, {
    embed: true,
    hostname: 'portal.holistichealthhub.live',
  }));
  assert.equal(`${booking.origin}${booking.pathname}`, 'https://calendly.com/spatel-72k/30min');
  assert.equal(booking.searchParams.get('name'), 'Amina Khan');
  assert.equal(booking.searchParams.get('email'), 'amina@pharmacy.test');
  assert.equal(booking.searchParams.get('embed_type'), 'Inline');
  assert.equal(booking.searchParams.get('embed_domain'), 'portal.holistichealthhub.live');
  const fallback = new URL(pharmsmartOnboardingBookingUrl(person));
  assert.equal(fallback.searchParams.get('embed_type'), null);
  assert.equal(fallback.searchParams.get('name'), 'Amina Khan');
  const anonymous = new URL(pharmsmartOnboardingBookingUrl({ firstName: null, lastName: null, email: null }));
  assert.equal(anonymous.searchParams.get('name'), null);
  assert.equal(anonymous.searchParams.get('email'), null);
});

test('a welcome redemption carries a pending or on-hold request through to the page', () => {
  for (const state of ['pending', 'on_hold'] as const) {
    const next = pharmsmartRedeemNext({
      status: 'welcome',
      gphcNumber: '1234471',
      onboardingRequest: state,
    });
    assert.equal(next.action === 'welcome' && next.welcome.onboardingRequest, state);
  }
});

test('an on-hold welcome carries the merged hold message, and a missing or malformed one becomes null', () => {
  const hold = {
    reason: 'EXISTING_CURALEAF_CUSTOMER' as const,
    heading: 'Your application is on hold',
    paragraphs: ['Curaleaf Laboratories have told us that Shah Pharmacy already has an account with them.'],
    footer: 'Questions? Email onboarding@holistichealthhub.live',
  };
  const welcome = (extra: Record<string, unknown>) => pharmsmartRedeemNext({
    status: 'welcome',
    firstName: 'Amina',
    lastName: 'Khan',
    email: 'amina@pharmacy.test',
    onboardingRequest: 'on_hold',
    ...extra,
  } as Parameters<typeof pharmsmartRedeemNext>[0]);
  const next = welcome({ hold });
  assert.equal(next.action, 'welcome');
  if (next.action !== 'welcome') return;
  assert.deepEqual(next.welcome.hold, hold);
  const missing = welcome({});
  assert.equal(missing.action === 'welcome' && missing.welcome.hold, null);
  const malformed = welcome({ hold: { heading: 'On hold', paragraphs: 'not a list', footer: '' } });
  assert.equal(malformed.action === 'welcome' && malformed.welcome.hold, null);
});

test('a welcome redemption with the Terms outstanding carries the request to resume at', () => {
  const termsRequest = { id: '6c1c5a0e-1a1f-4f43-9d1b-6f7a6f3f0a11', pharmacyName: 'Shah Pharmacy', registeredCompanyName: 'Shah Health Ltd' };
  const next = pharmsmartRedeemNext({
    status: 'welcome',
    gphcNumber: '1234471',
    onboardingRequest: 'terms_outstanding',
    termsRequest,
  });
  assert.equal(next.action, 'welcome');
  if (next.action !== 'welcome') return;
  assert.equal(next.welcome.onboardingRequest, 'terms_outstanding');
  assert.deepEqual(next.welcome.termsRequest, termsRequest);
});

test('a ready redemption is the only path that carries a session token', () => {
  assert.deepEqual(pharmsmartRedeemNext({ status: 'ready', customToken: 'custom-1' }), {
    action: 'session',
    customToken: 'custom-1',
  });
  assert.deepEqual(pharmsmartRedeemNext({
    status: 'setup',
    ticket: 'ticket-1',
    missing: ['name', 'email'],
    pharmacyName: 'Combe Down Pharmacy',
  }), { action: 'setup' });
});

test('a first PharmSmart sign-in always asks for a first name, a last name and an email', () => {
  const screens = readFileSync(new URL('../src/auth/AuthScreens.tsx', import.meta.url), 'utf8');
  const form = screens.slice(screens.indexOf('function PharmsmartSetupForm()'), screens.indexOf('export function StaffLogin()'));
  const inputs = form.split('<input').slice(1).map(input => input.slice(0, input.indexOf('/>')));
  for (const field of ['autoComplete="given-name"', 'autoComplete="family-name"', 'type="email"']) {
    const input = inputs.find(candidate => candidate.includes(field));
    assert.ok(input, field);
    assert.match(input, /\brequired\b/, field);
  }
  assert.doesNotMatch(form, /needsEmail|needsName|setup\.email|setup\.firstName/);
  assert.match(form, /completePharmsmartSetup\(\{ email: email\.trim\(\), firstName: firstName\.trim\(\), lastName: lastName\.trim\(\), jobRole \}\)/);
});

test('the onboarding packets are the brochure and the Curaleaf form; Worldpay is an in-app step, not a spreadsheet', () => {
  assert.deepEqual(PHARMSMART_ONBOARDING_PACKETS.map(packet => packet.title), ['Brochure', 'Curaleaf Account']);
  assert.deepEqual(PHARMSMART_ONBOARDING_PACKETS.map(packet => packet.detail), ['PDF', 'FORM']);
  assert.match(PHARMSMART_ONBOARDING_PACKETS[1].summary, /Fill this in and submit it here/);
  assert.equal(PHARMSMART_ONBOARDING_PACKETS.some(packet => /\.xlsx$/.test(packet.href)), false);
});

test('the invitation notice survives after the token is removed from the address', () => {
  resetPharmsmartLoginNotice();
  assert.equal(rememberPharmsmartLogin(''), false);
  assert.equal(rememberPharmsmartLogin('?token=opaque-token'), true);
  assert.equal(rememberPharmsmartLogin(''), true);
  resetPharmsmartLoginNotice();
});

test('a PharmSmart link ends a session this browser already has before signing in, instead of opening it', () => {
  const provider = readFileSync(new URL('../src/auth/AuthProvider.tsx', import.meta.url), 'utf8');
  const restore = provider.indexOf('.then(setAuthenticatedSession)');
  const linkFirst = provider.indexOf('if (pharmsmartLoginQuery(window.location.search).hasToken) {');
  assert.ok(linkFirst > 0 && linkFirst < restore, 'the link is checked before the old session is restored');
  const branch = provider.slice(linkFirst, restore);
  assert.match(branch, /deleteAuthenticatedSession\(\)/);
  assert.match(branch, /phase: 'anonymous'/);
  assert.match(branch, /return;/);
});

test('PharmSmart setup asks for the emailed code on the page before the account opens', () => {
  const screens = readFileSync(new URL('../src/auth/AuthScreens.tsx', import.meta.url), 'utf8');
  assert.match(screens, /if \(setup\.codeTicket\) \{/);
  assert.match(screens, /autoComplete="one-time-code"/);
  assert.match(screens, /Send a New Code/);
  assert.match(screens, /Use a Different Email/);
  assert.doesNotMatch(screens, /click (the|this) link/i);
  assert.deepEqual(pharmsmartRedeemNext({ status: 'verify', codeTicket: 'x'.repeat(30), email: 'a@b.test', pharmacyName: null }), { action: 'setup' });
});
