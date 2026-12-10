import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  choosePharmsmartAccount,
  isPharmsmartSsoSignIn,
  issuePharmsmartSetupTicket,
  parsePharmsmartPharmacyInfo,
  pharmsmartSetupGaps,
  readPharmsmartSetupTicket,
  resolvePharmsmartPharmacy,
  type PharmsmartStaffCandidate,
} from './pharmsmart-sso.js';

/** The Dec 2026 payload, as Amit sent it on 8 Dec, inside the unchanged wrapper. */
function payload(data: Record<string, unknown> = {}) {
  return `﻿${JSON.stringify({
    status_code: 200,
    status_message: 'Pharmacy info',
    data: {
      pharmacy_key: 'TzVPWURWZ3hVRTlYaU9tcHll',
      sso_user_key: 'N0pKVUN6bEFHMHNDdElpdGdi',
      gphc: '1028845',
      address1: 'Combe Down',
      address2: '',
      address3: null,
      town: 'Bath',
      country: 'England',
      postcode: 'ba2 5ep',
      trading_name: 'Combe Down Pharmacy',
      ods: 'fa 123',
      ...data,
    },
  })}`;
}

describe('PharmSmart pharmacy info (Dec 2026 payload)', () => {
  it('reads both keys, the GPhC, ODS and the pharmacy details', () => {
    const info = parsePharmsmartPharmacyInfo(payload());
    assert.equal(info.status, 'pharmacy');
    if (info.status !== 'pharmacy') return;
    assert.equal(info.pharmacyKey, 'TzVPWURWZ3hVRTlYaU9tcHll');
    assert.equal(info.userKey, 'N0pKVUN6bEFHMHNDdElpdGdi');
    assert.equal(info.gphcNumber, '1028845');
    assert.equal(info.odsCode, 'FA123');
    assert.deepEqual(info.prefill, { pharmacyName: 'Combe Down Pharmacy', deliveryAddress: 'Combe Down, Bath, ba2 5ep' });
    assert.deepEqual(info.details, {
      tradingName: 'Combe Down Pharmacy',
      address1: 'Combe Down',
      address2: null,
      address3: null,
      town: 'Bath',
      postcode: 'ba2 5ep',
      odsCode: 'fa 123',
      gphcNumber: '1028845',
    });
  });

  it('rejects a payload without either key or the GPhC', () => {
    assert.deepEqual(parsePharmsmartPharmacyInfo(payload({ pharmacy_key: '' })), { status: 'rejected' });
    assert.deepEqual(parsePharmsmartPharmacyInfo(payload({ sso_user_key: null })), { status: 'rejected' });
    assert.deepEqual(parsePharmsmartPharmacyInfo(payload({ gphc: ' ' })), { status: 'rejected' });
    assert.deepEqual(parsePharmsmartPharmacyInfo(payload({ pharmacy_key: 'x'.repeat(513) })), { status: 'rejected' });
  });

  it('no longer reads a person from sso_user or the old top-level contact', () => {
    const info = parsePharmsmartPharmacyInfo(payload({
      sso_user: { first_name: 'Manoj', last_name: 'Tailor', email: 'manoj@pharmacy.test' },
      email: 'shop@pharmacy.test',
      first_name: 'Daniel',
    }));
    assert.equal(info.status, 'pharmacy');
    assert.equal(JSON.stringify(info).includes('manoj'), false);
    assert.equal(JSON.stringify(info).includes('shop@'), false);
  });

  it('treats an expired token as expired and junk as rejected', () => {
    assert.deepEqual(parsePharmsmartPharmacyInfo('{"status_code":401,"status_message":"Token is expired"}'), { status: 'expired' });
    assert.deepEqual(parsePharmsmartPharmacyInfo('not json'), { status: 'rejected' });
    assert.deepEqual(parsePharmsmartPharmacyInfo('{"status_code":200}'), { status: 'rejected' });
  });
});

describe('PharmSmart pharmacy match', () => {
  const keyed = { id: 'branch-keyed', gphcNumber: '1111111', pharmsmartPharmacyKey: 'key-a' };
  const legacy = { id: 'branch-legacy', gphcNumber: '123 4471', pharmsmartPharmacyKey: null };

  it('finds the branch by its key first, whatever GPhC PharmSmart sends', () => {
    assert.deepEqual(resolvePharmsmartPharmacy([keyed, legacy], { pharmacyKey: 'key-a', gphcNumber: '1234471' }), {
      status: 'matched', organisationId: 'branch-keyed', via: 'key', linkKey: false,
    });
  });

  it('falls back to the GPhC for a branch with no key yet, and saves the key', () => {
    assert.deepEqual(resolvePharmsmartPharmacy([keyed, legacy], { pharmacyKey: 'key-b', gphcNumber: '1234471' }), {
      status: 'matched', organisationId: 'branch-legacy', via: 'gphc', linkKey: true,
    });
  });

  it('refuses a GPhC whose branch already holds a different key', () => {
    assert.deepEqual(resolvePharmsmartPharmacy([keyed], { pharmacyKey: 'key-z', gphcNumber: '1111111' }), {
      status: 'unmatched', reason: 'KEY_CONFLICT',
    });
  });

  it('sends an unknown pharmacy to onboarding and never invents one', () => {
    assert.deepEqual(resolvePharmsmartPharmacy([keyed], { pharmacyKey: 'key-z', gphcNumber: '5550001' }), {
      status: 'unmatched', reason: 'NOT_FOUND',
    });
    assert.deepEqual(resolvePharmsmartPharmacy([legacy, { ...legacy, id: 'twin' }], { pharmacyKey: 'key-z', gphcNumber: '1234471' }), {
      status: 'unmatched', reason: 'AMBIGUOUS',
    });
  });
});

describe('PharmSmart person account', () => {
  const organisationId = '70913a30-71c3-4a41-952e-d532927af58c';
  const owner: PharmsmartStaffCandidate = {
    uid: 'sso-1',
    organisationId,
    email: 'amina@pharmacy.test',
    displayName: 'Amina Khan',
    role: 'PHARMACY_STAFF',
    status: 'ACTIVE',
    disabled: false,
    pharmsmartUserKey: 'person-key',
  };

  it('signs in the account that holds the person key', () => {
    assert.deepEqual(choosePharmsmartAccount({ organisationId, keyOwner: owner }), { action: 'use', uid: 'sso-1' });
  });

  it('asks a new person for their name and email once', () => {
    assert.deepEqual(choosePharmsmartAccount({ organisationId, keyOwner: null }), { action: 'setup', missing: ['name', 'email'] });
  });

  it('refuses a removed account and an account on another pharmacy', () => {
    assert.deepEqual(choosePharmsmartAccount({ organisationId, keyOwner: { ...owner, status: 'REMOVED', disabled: true } }), {
      action: 'blocked', reason: 'ACCOUNT_DISABLED',
    });
    assert.deepEqual(choosePharmsmartAccount({ organisationId, keyOwner: { ...owner, organisationId: 'other-branch' } }), {
      action: 'blocked', reason: 'OTHER_PHARMACY',
    });
  });

  it('needs a first name, a last name and a valid email', () => {
    assert.deepEqual(pharmsmartSetupGaps({ email: 'amina@pharmacy.test', firstName: 'Amina', lastName: 'Khan' }), []);
    assert.deepEqual(pharmsmartSetupGaps({ email: 'not-an-email', firstName: 'Amina', lastName: ' ' }), ['email', 'name']);
  });

  it('signs a setup ticket for one pharmacy and one person key', () => {
    const now = 1_700_000_000_000;
    const ticket = issuePharmsmartSetupTicket({ organisationId, pharmsmartUserKey: 'person-key' }, 'secret', now);
    assert.deepEqual(readPharmsmartSetupTicket(ticket, 'secret', now + 1000), {
      organisationId,
      pharmsmartUserKey: 'person-key',
      exp: now + 10 * 60 * 1000,
    });
    assert.equal(readPharmsmartSetupTicket(ticket, 'other-secret', now), null);
    assert.equal(readPharmsmartSetupTicket(ticket, 'secret', now + 11 * 60 * 1000), null);
    const [body, signature] = ticket.split('.');
    const forged = Buffer.from(JSON.stringify({ organisationId: 'other', pharmsmartUserKey: 'person-key', exp: now + 60_000 })).toString('base64url');
    assert.equal(readPharmsmartSetupTicket(`${forged}.${signature}`, 'secret', now), null);
    assert.ok(body);
  });
});

describe('PharmSmart session proof', () => {
  it('accepts only a fresh custom token minted for this redemption', () => {
    const now = 1_700_000_000_000;
    assert.equal(isPharmsmartSsoSignIn({
      pharmsmartSso: true,
      auth_time: now / 1000,
      firebase: { sign_in_provider: 'custom' },
    }, now), true);
    assert.equal(isPharmsmartSsoSignIn({
      pharmsmartSso: true,
      auth_time: now / 1000,
      firebase: { sign_in_provider: 'password' },
    }, now), false);
    assert.equal(isPharmsmartSsoSignIn({
      auth_time: now / 1000,
      firebase: { sign_in_provider: 'custom' },
    }, now), false);
  });
});
