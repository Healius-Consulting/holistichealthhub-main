import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HttpError } from '../../domain/common/errors.js';
import type { AppendAuditInput } from '../../repositories/ports/identity.port.js';
import type { PharmsmartStaffCandidate } from '../../domain/identity/pharmsmart-sso.js';
import type { PharmsmartDetails } from '../../domain/organisation/pharmsmart-details.js';
import { PharmsmartSsoService } from './pharmsmart-sso.service.js';

const organisationId = '70913a30-71c3-4a41-952e-d532927af58c';
const context = { requestId: null, ipHash: null };

function info(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    status_code: 200,
    status_message: 'Pharmacy info',
    data: {
      pharmacy_key: 'pharmacy-key-1',
      sso_user_key: 'person-key-1',
      gphc: '1234471',
      address1: '12 Kirkgate',
      town: 'Leeds',
      postcode: 'LS1 6BY',
      trading_name: 'Kirkgate Pharmacy',
      ods: 'FA123',
      ...overrides,
    },
  });
}

type Branch = { id: string; gphcNumber: string; pharmsmartPharmacyKey?: string | null; primaryContactUid?: string | null; status?: string; name?: string };

function service(
  body = info(),
  pharmacies?: Branch[],
  requests: Record<string, 'PENDING' | 'ON_HOLD' | 'ACTIVATED' | 'PENDING_NO_TERMS'> = {},
  options: { staff?: PharmsmartStaffCandidate[]; emailOwners?: Record<string, PharmsmartStaffCandidate | 'unlinked'>; createFails?: boolean } = {},
) {
  const lookedUp: string[] = [];
  const audits: AppendAuditInput[] = [];
  const codes: Array<{ to: string; code: string; idempotencyKey: string }> = [];
  const jobRoles: Array<{ uid: string; jobRole: string }> = [];
  const created: Array<{ email: string; displayName: string; organisationId: string; pharmsmartUserKey: string }> = [];
  const adopted: string[] = [];
  const minted: string[] = [];
  const linked: Array<{ organisationId: string; key: string }> = [];
  const recorded: Array<{ organisationId: string; details: PharmsmartDetails }> = [];
  const branchHolds: Array<{ id: string; name?: string | null }> = [];
  const staff: PharmsmartStaffCandidate[] = options.staff ?? [];
  const branches: Branch[] = pharmacies ?? [
    { id: '30', gphcNumber: '9999999', primaryContactUid: 'someone-else' },
    { id: organisationId, gphcNumber: '1234471', primaryContactUid: 'owner-uid', name: 'Kirkgate Pharmacy' },
  ];
  const sso = new PharmsmartSsoService({
    fetchPharmacyInfo: async () => body,
    listOrganisations: async () => branches,
    findLatestOnboardingRequest: async gphcNumber => {
      lookedUp.push(gphcNumber);
      const status = requests[gphcNumber];
      if (!status) return null;
      return {
        id: '6c1c5a0e-1a1f-4f43-9d1b-6f7a6f3f0a11',
        status: status === 'PENDING_NO_TERMS' ? 'PENDING' : status,
        termsAccepted: status !== 'PENDING_NO_TERMS',
        pharmacyName: 'Shah Pharmacy',
        registeredCompanyName: 'Shah Health Ltd',
        holdReason: status === 'ON_HOLD' ? 'CURALEAF_DECLINED' as const : null,
      };
    },
    findStaffByKey: async key => staff.find(member => member.pharmsmartUserKey === key) ?? null,
    findEmailOwner: async email => options.emailOwners?.[email] ?? staff.find(member => member.email === email) ?? null,
    adoptAccount: async member => { adopted.push(member.uid); },
    sendEmailCode: async input => { codes.push(input); },
    setJobRole: async (uid, jobRole) => { jobRoles.push({ uid, jobRole }); },
    createAccount: async input => {
      if (options.createFails) {
        // Another tab made the account with this key first.
        staff.push({ uid: 'other-tab', organisationId: input.organisationId, email: 'tab@pharmacy.test', displayName: 'Tab', role: 'PHARMACY_STAFF', status: 'ACTIVE', disabled: false, pharmsmartUserKey: input.pharmsmartUserKey });
        throw new Error('unique violation');
      }
      created.push(input);
      const uid = `sso-${created.length}`;
      staff.push({
        uid,
        organisationId: input.organisationId,
        email: input.email,
        displayName: input.displayName,
        role: 'PHARMACY_STAFF',
        status: 'ACTIVE',
        disabled: false,
        pharmsmartUserKey: input.pharmsmartUserKey,
      });
      return uid;
    },
    linkPharmacyKey: async (id, key) => {
      linked.push({ organisationId: id, key });
      const branch = branches.find(row => row.id === id);
      if (branch && !branch.pharmsmartPharmacyKey) branch.pharmsmartPharmacyKey = key;
      return true;
    },
    recordDetails: async (id, details) => { recorded.push({ organisationId: id, details }); },
    createCustomToken: async uid => {
      minted.push(uid);
      return `custom-${uid}`;
    },
    audit: async input => { audits.push(input); },
    setupSecret: 'test-secret',
    holdMessage: async (reason, branchName) => ({ reason: reason ?? 'EXISTING_CURALEAF_CUSTOMER', heading: 'Your application is on hold', paragraphs: [`${branchName} is on hold`], footer: 'Questions?' }),
    branchHoldMessage: async branch => {
      branchHolds.push(branch);
      return { reason: 'MORE_INFORMATION_NEEDED', heading: 'Your application is on hold', paragraphs: [`${branch.name} needs more information`], footer: 'Questions?' };
    },
    awaitingMessage: async branchName => ({ heading: 'We’re setting up your account', paragraphs: [`${branchName} is with Curaleaf`], footer: 'Questions?' }),
  });
  return { sso, audits, codes, jobRoles, created, adopted, minted, staff, lookedUp, branchHolds, linked, recorded, branches };
}

/** Both setup steps: name and email (a code is emailed), then that code. */
async function setUpWithCode(
  harness: { sso: { completeSetup: (input: never, context: never) => Promise<unknown> }; codes: Array<{ code: string }> },
  ticket: string,
  person: { email: string; firstName: string; lastName: string },
) {
  const sso = harness.sso as unknown as import('./pharmsmart-sso.service.js').PharmsmartSsoService;
  const sent = await sso.completeSetup({ ticket, ...person }, context);
  if (sent.status !== 'verify') return sent;
  const code = harness.codes.at(-1)?.code ?? '';
  return sso.completeSetup({ codeTicket: sent.codeTicket, code }, context);
}

const amina: PharmsmartStaffCandidate = {
  uid: 'sso-amina',
  organisationId,
  email: 'amina@pharmacy.test',
  displayName: 'Amina Khan',
  role: 'PHARMACY_STAFF',
  status: 'ACTIVE',
  disabled: false,
  pharmsmartUserKey: 'person-key-1',
};

describe('PharmSmart redemption (Dec 2026 keys)', () => {
  it('first sign-in after the switch: finds the branch by GPhC, saves its key, asks the person for their details', async () => {
    const { sso, linked, minted, recorded } = service();
    const result = await sso.redeem('opaque-token', context);
    assert.equal(result.status, 'setup');
    if (result.status !== 'setup') return;
    assert.deepEqual(result.missing, ['name', 'email']);
    assert.equal(result.pharmacyName, 'Kirkgate Pharmacy');
    assert.deepEqual(linked, [{ organisationId, key: 'pharmacy-key-1' }]);
    assert.equal(recorded[0]?.organisationId, organisationId);
    assert.equal(recorded[0]?.details.odsCode, 'FA123');
    assert.deepEqual(minted, []);
  });

  it('setup creates the person\'s account with their key, then the key signs them straight in', async () => {
    const first = service();
    const setup = await first.sso.redeem('opaque-token', context);
    assert.equal(setup.status, 'setup');
    if (setup.status !== 'setup') return;
    const sent = await first.sso.completeSetup({ ticket: setup.ticket, email: ' Amina@Pharmacy.test ', firstName: 'Amina', lastName: ' Khan ' }, context);
    if (sent.status !== 'verify') return assert.fail('expected a code to be sent');
    assert.equal(sent.email, 'amina@pharmacy.test');
    assert.deepEqual(first.created, [], 'nothing is created before the code');
    assert.equal(first.codes.length, 1);
    assert.equal(first.codes[0]?.to, 'amina@pharmacy.test');
    assert.match(first.codes[0]?.code ?? '', /^\d{6}$/);
    assert.ok(!sent.codeTicket.includes(first.codes[0]?.code ?? 'x'), 'the ticket never carries the code');
    assert.equal(first.audits.at(-1)?.event, 'auth.pharmsmart_email_code_sent');
    const ready = await first.sso.completeSetup({ codeTicket: sent.codeTicket, code: first.codes[0]?.code ?? '' }, context);
    assert.equal(ready.status, 'ready');
    assert.deepEqual(first.created, [{ email: 'amina@pharmacy.test', displayName: 'Amina Khan', organisationId, pharmsmartUserKey: 'person-key-1' }]);
    assert.equal(first.audits.at(-1)?.event, 'auth.pharmsmart_account_created');

    const again = await first.sso.redeem('opaque-token', context);
    assert.equal(again.status, 'ready');
    assert.deepEqual(first.adopted, ['sso-1']);
    assert.equal(first.created.length, 1);
    // The branch now has its key: the second sign-in found it by key, not GPhC.
    assert.deepEqual(first.audits.at(-1)?.details, { account: 'pharmsmart-sso', via: 'key', pharmacyKeyLinked: false, pharmsmartPharmacyKey: 'pharmacy-key-1', pharmsmartUserKey: 'person-key-1' });
  });

  it('never opens an existing account from a typed email', async () => {
    const invited: PharmsmartStaffCandidate = { ...amina, uid: 'invited', pharmsmartUserKey: null };
    const { sso, created, minted, adopted } = service(info(), undefined, {}, { staff: [invited] });
    const setup = await sso.redeem('opaque-token', context);
    if (setup.status !== 'setup') return assert.fail('expected setup');
    await assert.rejects(
      () => sso.completeSetup({ ticket: setup.ticket, email: 'amina@pharmacy.test', firstName: 'Amina', lastName: 'Khan' }, context),
      (error: unknown) => error instanceof HttpError && error.statusCode === 409 && error.code === 'EMAIL_IN_USE',
    );
    assert.deepEqual([created, minted, adopted], [[], [], []]);
  });

  it('reattaches a login the old PharmSmart sign-in made here when its email is typed, and keeps the key on it', async () => {
    const before: PharmsmartStaffCandidate = { ...amina, uid: 'old-sso-amina', pharmsmartUserKey: null, pharmsmartSso: true };
    const harness = service(info(), undefined, {}, { staff: [before] });
    const { sso, created, minted, adopted, audits } = harness;
    const setup = await sso.redeem('opaque-token', context);
    if (setup.status !== 'setup') return assert.fail('expected setup');
    const ready = await setUpWithCode(harness, setup.ticket, { email: 'amina@pharmacy.test', firstName: 'Amina', lastName: 'Khan' });
    assert.equal((ready as { status: string }).status, 'ready');
    assert.deepEqual([created, adopted, minted], [[], ['old-sso-amina'], ['old-sso-amina']]);
    assert.equal(audits.at(-1)?.event, 'auth.pharmsmart_account_reattached');
    assert.deepEqual(audits.at(-1)?.details, { account: 'pharmsmart-sso', via: 'email-code', pharmsmartPharmacyKey: 'pharmacy-key-1', pharmsmartUserKey: 'person-key-1' });
  });

  it('never reattaches a password account, another pharmacy, an admin, a removed login or one keyed to someone else', async () => {
    const cases: Array<[string, PharmsmartStaffCandidate]> = [
      ['password account', { ...amina, uid: 'pw', pharmsmartUserKey: null, pharmsmartSso: false }],
      ['other pharmacy', { ...amina, uid: 'other', organisationId: 'another-branch', pharmsmartUserKey: null, pharmsmartSso: true }],
      ['admin', { ...amina, uid: 'admin', role: 'HHH_ADMIN', pharmsmartUserKey: null, pharmsmartSso: true }],
      ['removed', { ...amina, uid: 'gone', status: 'REMOVED', disabled: true, pharmsmartUserKey: null, pharmsmartSso: true }],
      ['keyed elsewhere', { ...amina, uid: 'keyed', pharmsmartUserKey: 'someone-else', pharmsmartSso: true }],
    ];
    for (const [label, owner] of cases) {
      const { sso, created, minted, adopted } = service(info(), undefined, {}, { staff: [owner] });
      const setup = await sso.redeem('opaque-token', context);
      if (setup.status !== 'setup') return assert.fail(`expected setup (${label})`);
      await assert.rejects(
        () => sso.completeSetup({ ticket: setup.ticket, email: 'amina@pharmacy.test', firstName: 'Amina', lastName: 'Khan' }, context),
        (error: unknown) => error instanceof HttpError && error.statusCode === 409 && error.code === 'EMAIL_IN_USE',
        label,
      );
      assert.deepEqual([created, minted, adopted], [[], [], []], label);
    }
  });

  it('saves the job the person picked, carried through the emailed code; none picked is Staff', async () => {
    const harness = service();
    const setup = await harness.sso.redeem('opaque-token', context);
    if (setup.status !== 'setup') return assert.fail('expected setup');
    const sent = await harness.sso.completeSetup({ ticket: setup.ticket, email: 'amina@pharmacy.test', firstName: 'Amina', lastName: 'Khan', jobRole: 'SUPERINTENDENT' }, context);
    if (sent.status !== 'verify') return assert.fail('expected verify');
    assert.deepEqual(harness.jobRoles, [], 'nothing saved before the code');
    await harness.sso.completeSetup({ codeTicket: sent.codeTicket, code: harness.codes[0]?.code ?? '' }, context);
    assert.deepEqual(harness.jobRoles, [{ uid: 'sso-1', jobRole: 'SUPERINTENDENT' }]);

    const plain = service();
    const again = await plain.sso.redeem('opaque-token', context);
    if (again.status !== 'setup') return assert.fail('expected setup');
    await setUpWithCode(plain, again.ticket, { email: 'amina@pharmacy.test', firstName: 'Amina', lastName: 'Khan' });
    assert.equal(plain.jobRoles[0]?.jobRole, 'STAFF');
  });

  it('refuses a wrong or expired code, and creates nothing', async () => {
    const harness = service();
    const setup = await harness.sso.redeem('opaque-token', context);
    if (setup.status !== 'setup') return assert.fail('expected setup');
    const sent = await harness.sso.completeSetup({ ticket: setup.ticket, email: 'amina@pharmacy.test', firstName: 'Amina', lastName: 'Khan' }, context);
    if (sent.status !== 'verify') return assert.fail('expected verify');
    const right = harness.codes[0]?.code ?? '';
    const wrong = right === '000000' ? '111111' : '000000';
    for (const code of [wrong, '12345', 'abcdef', '']) {
      await assert.rejects(
        () => harness.sso.completeSetup({ codeTicket: sent.codeTicket, code }, context),
        (error: unknown) => error instanceof HttpError && error.statusCode === 400 && error.code === 'PHARMSMART_EMAIL_CODE_INVALID',
      );
    }
    const tampered = `${sent.codeTicket.split('.')[0]}x.${sent.codeTicket.split('.')[1]}`;
    await assert.rejects(() => harness.sso.completeSetup({ codeTicket: tampered, code: right }, context),
      (error: unknown) => error instanceof HttpError && error.code === 'PHARMSMART_EMAIL_CODE_INVALID');
    assert.deepEqual([harness.created, harness.minted], [[], []]);
  });

  it('sends no code to an email that cannot be used, and says why', async () => {
    const password: PharmsmartStaffCandidate = { ...amina, uid: 'pw', pharmsmartUserKey: null, pharmsmartSso: false };
    const harness = service(info(), undefined, {}, { staff: [password] });
    const setup = await harness.sso.redeem('opaque-token', context);
    if (setup.status !== 'setup') return assert.fail('expected setup');
    await assert.rejects(
      () => harness.sso.completeSetup({ ticket: setup.ticket, email: 'amina@pharmacy.test', firstName: 'Amina', lastName: 'Khan' }, context),
      (error: unknown) => error instanceof HttpError && error.code === 'EMAIL_IN_USE' && /with a password/.test(error.message),
    );
    assert.deepEqual(harness.codes, []);
  });

  it('refuses incomplete setup details', async () => {
    const { sso } = service();
    const setup = await sso.redeem('opaque-token', context);
    if (setup.status !== 'setup') return assert.fail('expected setup');
    await assert.rejects(
      () => sso.completeSetup({ ticket: setup.ticket, email: 'amina@pharmacy.test', firstName: 'Amina', lastName: '' }, context),
      (error: unknown) => error instanceof HttpError && error.code === 'PHARMSMART_SETUP_INCOMPLETE',
    );
  });

  it('a second tab losing the race signs into the account the first tab made', async () => {
    const harness = service(info(), undefined, {}, { createFails: true });
    const { sso, minted } = harness;
    const setup = await sso.redeem('opaque-token', context);
    if (setup.status !== 'setup') return assert.fail('expected setup');
    const ready = await setUpWithCode(harness, setup.ticket, { email: 'amina@pharmacy.test', firstName: 'Amina', lastName: 'Khan' });
    assert.equal((ready as { status: string }).status, 'ready');
    assert.deepEqual(minted, ['other-tab']);
  });

  it('signs a keyed person into a keyed branch whatever GPhC is sent', async () => {
    const { sso, minted, linked } = service(info({ gphc: '7777777' }), [
      { id: organisationId, gphcNumber: '1234471', pharmsmartPharmacyKey: 'pharmacy-key-1' },
    ], {}, { staff: [amina] });
    const result = await sso.redeem('opaque-token', context);
    assert.equal(result.status, 'ready');
    assert.deepEqual(minted, ['sso-amina']);
    assert.deepEqual(linked, []);
  });

  it('refuses a removed person key and a key on another branch', async () => {
    const removed = service(info(), undefined, {}, { staff: [{ ...amina, status: 'REMOVED', disabled: true }] });
    await assert.rejects(
      () => removed.sso.redeem('opaque-token', context),
      (error: unknown) => error instanceof HttpError && error.code === 'ACCOUNT_DISABLED',
    );
    const elsewhere = service(info(), undefined, {}, { staff: [{ ...amina, organisationId: '30' }] });
    await assert.rejects(
      () => elsewhere.sso.redeem('opaque-token', context),
      (error: unknown) => error instanceof HttpError && error.code === 'PHARMSMART_OTHER_PHARMACY',
    );
    assert.deepEqual(elsewhere.minted, []);
  });

  it('refuses a GPhC whose branch is linked to a different PharmSmart key', async () => {
    const { sso, minted, audits } = service(info(), [
      { id: organisationId, gphcNumber: '1234471', pharmsmartPharmacyKey: 'someone-elses-key' },
    ]);
    await assert.rejects(
      () => sso.redeem('opaque-token', context),
      (error: unknown) => error instanceof HttpError && error.statusCode === 409 && error.code === 'PHARMSMART_KEY_CONFLICT',
    );
    assert.deepEqual(minted, []);
    assert.deepEqual(audits.at(-1)?.details, { reason: 'KEY_CONFLICT', pharmsmartPharmacyKey: 'pharmacy-key-1', pharmsmartUserKey: 'person-key-1' });
  });

  it('keeps signing in when recording PharmSmart\'s details fails', async () => {
    const built = service(info(), undefined, {}, { staff: [amina] });
    const failing = new PharmsmartSsoService({
      ...(built.sso as unknown as { deps: ConstructorParameters<typeof PharmsmartSsoService>[0] }).deps,
      recordDetails: async () => { throw new Error('Data Connect down'); },
    });
    const result = await failing.redeem('opaque-token', context);
    assert.equal(result.status, 'ready');
  });
});

describe('PharmSmart onboarding welcome', () => {
  it('returns the onboarding guide with prefill and ODS when no branch matches', async () => {
    const { sso, created, minted, audits, recorded } = service(info({ gphc: '5550001' }));
    const result = await sso.redeem('opaque-token', { requestId: 'req-welcome', ipHash: 'ip' });
    assert.deepEqual(result, {
      status: 'welcome',
      gphcNumber: '5550001',
      odsCode: 'FA123',
      prefill: { pharmacyName: 'Kirkgate Pharmacy', deliveryAddress: '12 Kirkgate, Leeds, LS1 6BY' },
      onboardingRequest: null,
      hold: null,
      awaiting: null,
      termsRequired: false,
      termsRequest: null,
    });
    assert.deepEqual([created, minted, recorded], [[], [], []]);
    assert.equal(audits.at(-1)?.event, 'auth.pharmsmart_sso_refused');
    assert.deepEqual(audits.at(-1)?.details, {
      reason: 'WELCOME',
      pharmsmartPharmacyKey: 'pharmacy-key-1',
      pharmsmartUserKey: 'person-key-1',
      // What PharmSmart sent for the pharmacy, so admin can link the key (no person details).
      sent: { gphcNumber: '5550001', odsCode: 'FA123', pharmacyName: 'Kirkgate Pharmacy', postcode: 'LS1 6BY' },
    });
    assert.equal(JSON.stringify(result).includes('pharmacy-key-1'), false, 'keys never reach the browser');
  });

  it('returns the awaiting-activation view for a GPhC whose request is pending', async () => {
    const { sso, lookedUp } = service(info({ gphc: '555 0001' }), undefined, { '5550001': 'PENDING' });
    const result = await sso.redeem('opaque-token', context);
    if (result.status !== 'welcome') return assert.fail('expected welcome');
    assert.equal(result.onboardingRequest, 'pending');
    assert.match(result.awaiting?.paragraphs[0] ?? '', /is with Curaleaf$/);
    assert.ok(result.termsRequest?.id, 'the request lets the page offer the optional Worldpay form');
    assert.deepEqual(lookedUp, ['5550001']);
  });

  it('resumes at the Terms step when the Terms were never accepted', async () => {
    const { sso } = service(info({ gphc: '5550001' }), undefined, { '5550001': 'PENDING_NO_TERMS' });
    const result = await sso.redeem('opaque-token', context);
    if (result.status !== 'welcome') return assert.fail('expected welcome');
    assert.equal(result.onboardingRequest, 'terms_outstanding');
    assert.deepEqual(result.termsRequest, { id: '6c1c5a0e-1a1f-4f43-9d1b-6f7a6f3f0a11', pharmacyName: 'Shah Pharmacy', registeredCompanyName: 'Shah Health Ltd' });
  });

  it('returns the on-hold view with its reason\'s hold message', async () => {
    const { sso } = service(info({ gphc: '5550001' }), undefined, { '5550001': 'ON_HOLD' });
    const result = await sso.redeem('opaque-token', context);
    if (result.status !== 'welcome') return assert.fail('expected welcome');
    assert.equal(result.onboardingRequest, 'on_hold');
    assert.deepEqual(result.hold?.paragraphs, ['Shah Pharmacy is on hold']);
  });

  it('opens no session for a branch on hold, but still links its key', async () => {
    const { sso, minted, branchHolds, linked, recorded } = service(info(), [
      { id: organisationId, gphcNumber: '1234471', status: 'ON_HOLD', name: 'Khan Pharmacy' },
    ], {}, { staff: [amina] });
    const result = await sso.redeem('opaque-token', context);
    if (result.status !== 'welcome') return assert.fail('expected welcome');
    assert.equal(result.onboardingRequest, 'on_hold');
    assert.deepEqual(result.hold?.paragraphs, ['Khan Pharmacy needs more information']);
    assert.deepEqual(branchHolds, [{ id: organisationId, name: 'Khan Pharmacy' }]);
    assert.deepEqual(linked, [{ organisationId, key: 'pharmacy-key-1' }]);
    assert.deepEqual([minted, recorded], [[], []]);
  });

  it('refuses to finish setup for a branch put on hold meanwhile', async () => {
    const first = service();
    const setup = await first.sso.redeem('opaque-token', context);
    if (setup.status !== 'setup') return assert.fail('expected setup');
    const held = service(info(), [{ id: organisationId, gphcNumber: '1234471', status: 'ON_HOLD', name: 'Khan Pharmacy' }]);
    await assert.rejects(
      () => held.sso.completeSetup({ ticket: setup.ticket, email: 'amina@pharmacy.test', firstName: 'Amina', lastName: 'Khan' }, context),
      (error: unknown) => error instanceof HttpError && error.statusCode === 403 && error.code === 'PHARMACY_ON_HOLD',
    );
    assert.deepEqual(held.minted, []);
  });

  it('refuses an offboarded branch and an expired token', async () => {
    const offboarded = service(info(), [{ id: organisationId, gphcNumber: '1234471', status: 'OFFBOARDED' }]);
    await assert.rejects(
      () => offboarded.sso.redeem('opaque-token', context),
      (error: unknown) => error instanceof HttpError && error.code === 'PHARMACY_OFFBOARDED',
    );
    assert.deepEqual(offboarded.linked, []);
    const expired = service('{"status_code":401,"status_message":"Token is expired"}');
    await assert.rejects(
      () => expired.sso.redeem('opaque-token', context),
      (error: unknown) => error instanceof HttpError && error.code === 'PHARMSMART_TOKEN_EXPIRED',
    );
  });
});
