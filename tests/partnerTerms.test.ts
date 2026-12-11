import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PARTNERSHIP_LOGOS, PHARMACY_ONBOARDING_PITCH, PHARMSMART_LOGIN_URL } from '../src/auth/pharmsmart-login.ts';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('there is no public Partner Terms page: the PDF is only shown in sign-up and the portal', () => {
  const site = read('../apps/public/src/PublicSite.tsx');
  assert.doesNotMatch(site, /partner-terms|PartnerTermsPage/);
});

test('the onboarding page copy follows the 19 Nov 2026 brief', () => {
  assert.equal(PHARMACY_ONBOARDING_PITCH.lede, 'Holistic Health Hub is a private medical cannabis service that runs through your pharmacy.');
  assert.deepEqual(PHARMACY_ONBOARDING_PITCH.steps.slice(3), [
    { title: 'Payment and Ordering', body: 'You send the patient a payment link. Stock is ordered once they pay.' },
    { title: 'Dispense and Collect', body: 'You dispense, and the patient collects from your pharmacy each month.' },
  ]);
  assert.equal(PHARMSMART_LOGIN_URL, 'https://pharmsmart.co.uk/login.php');
  assert.deepEqual(PARTNERSHIP_LOGOS.map(logo => logo.alt), ['Curaleaf', 'Pharmsmart']);
  const guide = read('../src/auth/PharmsmartOnboardingGuide.tsx');
  assert.match(guide, /Pharmsmart user\? Open from your <a[^>]*>Pharmsmart dashboard<\/a>/);
  assert.match(guide, /Not on Pharmsmart\? \{signIn\}/);
  assert.match(guide, /In partnership with/);
});

test('the Partner Terms step only shows in sign-up while HHH has the Terms switched on', () => {
  const guide = read('../src/auth/PharmsmartOnboardingGuide.tsx');
  assert.match(guide, /\{setup\.termsRequired \? \(\s*<li/);
  // Worldpay is optional, so only the Curaleaf form and the Terms count as steps.
  assert.match(guide, /of \{setup\.termsRequired \? 2 : 1\} done/);
});

test('the login gate has no way round it: no skip, close, Escape or backdrop, only Log out', () => {
  const gate = read('../src/components/PartnerTermsPrompt.tsx');
  assert.doesNotMatch(gate, /skipPartnerTerms|Skip for now|recordPartnerTermsViewed/);
  assert.doesNotMatch(gate, /key === 'Escape'|keydown/);
  assert.doesNotMatch(gate, /onClose=/, 'the gate form has no close');
  assert.match(gate, /<PartnerTermsForm[\s\S]*?\blocked\b[\s\S]*?onLogOut=\{logOut\}/);
  assert.match(gate, /Log Out/);
  assert.match(gate, /has these open at the moment/);
  assert.match(gate, /holdPartnerTermsGate/);
  assert.match(gate, /'hhh:terms-required'/);
  const api = read('../src/shared/api.ts');
  assert.doesNotMatch(api, /partner-terms\/skip|partner-terms\/viewed/);
  assert.match(api, /code === 'TERMS_ACCEPTANCE_REQUIRED'[\s\S]{0,120}hhh:terms-required/);
});

test('each document opens in a new tab, Terms first, and its tick stays locked until it has been opened', () => {
  const form = read('../src/auth/PartnerTermsForm.tsx');
  assert.match(form, /openInNewTab\(\(\) => documents\.open\(kind\)\)/);
  assert.match(form, /const waiting = !terms && !opened\.terms;/, 'the Privacy Notice waits for the Terms');
  assert.match(form, /name="termsAccepted" checked=\{termsAccepted\} disabled=\{!opened\.terms\}/);
  assert.match(form, /name="privacyRead" checked=\{privacyRead\} disabled=\{!opened\.privacy\}/);
  assert.match(form, /I confirm I am authorised to accept on behalf of <strong>\{company\}<\/strong>, and I accept the Holistic Health Hub Partner Terms/);
  assert.match(form, /onClose=\{locked \? undefined : onClose\}/);
  assert.doesNotMatch(form, /authorised: true/);
  const tab = read('../src/auth/openInNewTab.ts');
  assert.match(tab, /const tab = typeof window === 'undefined' \? null : window\.open\('', '_blank'\);\s*if \(tab\)/, 'the tab opens before anything is awaited');
});
