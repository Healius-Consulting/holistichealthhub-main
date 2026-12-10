import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PharmsmartUnmatchedService, summariseUnmatched, type UnmatchedAuditRow, type UnmatchedBranch } from './pharmsmart-unmatched.service.js';

const dayNight: UnmatchedBranch = { id: 'b7d73d56827e4a6ab9586b36ae28a179', name: 'Day Night Pharmacy', tradingName: 'Pharmeasy Ltd', gphcNumber: '1108268', postcode: 'E1 1AA', odsCode: null };
const kirkgate: UnmatchedBranch = { id: 'aaaa0000aaaa0000aaaa0000aaaa0001', name: 'Kirkgate Pharmacy', gphcNumber: '1234471', postcode: 'LS1 6BY', odsCode: 'FA123' };
const welcome = (occurredAt: string, key: string, user: string, sent?: Record<string, unknown>): UnmatchedAuditRow => ({
  occurredAt,
  details: { reason: 'WELCOME', pharmsmartPharmacyKey: key, pharmsmartUserKey: user, ...(sent ? { sent } : {}) },
});

describe('PharmSmart entries HHH could not match', () => {
  it('groups Welcome entries by pharmacy key, newest first, with what PharmSmart sent', () => {
    const entries = summariseUnmatched([
      welcome('2026-12-10T15:47:29Z', 'key-day', 'person-b', { gphcNumber: '1038501old', pharmacyName: 'Day Night Pharmacy', postcode: 'E1 1AA', odsCode: null }),
      welcome('2026-12-10T15:43:52Z', 'key-day', 'person-a'),
      welcome('2026-12-10T15:44:14Z', 'key-day', 'person-b'),
      welcome('2026-12-09T10:00:00Z', 'key-old', 'person-c'),
      { occurredAt: '2026-12-10T12:00:00Z', details: { reason: 'REJECTED' } },
      { occurredAt: '2026-12-10T12:01:00Z', details: { reason: 'WELCOME' } },
    ], [dayNight, kirkgate], new Map());
    assert.deepEqual(entries.map(entry => [entry.pharmacyKey, entry.attempts, entry.people]), [['key-day', 3, 2], ['key-old', 1, 1]]);
    const [day] = entries;
    assert.equal(day?.firstSeenAt, '2026-12-10T15:43:52Z');
    assert.equal(day?.lastSeenAt, '2026-12-10T15:47:29Z');
    assert.equal(day?.gphcNumber, '1038501old');
    assert.deepEqual(day?.suggestion, { organisationId: dayNight.id, name: 'Day Night Pharmacy', why: 'name_and_postcode' });
    assert.equal(entries[1]?.gphcNumber, null, 'older entries recorded no details');
    assert.equal(entries[1]?.suggestion, null);
  });

  it('leaves out keys already linked, and never suggests a branch that has a key', () => {
    const rows = [welcome('2026-12-10T15:00:00Z', 'key-k', 'p', { gphcNumber: '999', odsCode: 'FA123', pharmacyName: 'Other' })];
    assert.deepEqual(summariseUnmatched(rows, [kirkgate], new Map([['ffff', 'key-k']])), []);
    const [entry] = summariseUnmatched(rows, [kirkgate], new Map([[kirkgate.id, 'another-key']]));
    assert.equal(entry?.suggestion, null);
    const [byOds] = summariseUnmatched(rows, [kirkgate], new Map());
    assert.deepEqual(byOds?.suggestion, { organisationId: kirkgate.id, name: 'Kirkgate Pharmacy', why: 'ods' });
  });

  function harness(linkedKeys = new Map<string, string>(), linkResult = true) {
    const linked: Array<[string, string]> = [];
    const audits: Array<Record<string, unknown>> = [];
    const service = new PharmsmartUnmatchedService({
      listRefusals: async () => [welcome('2026-12-10T15:47:29Z', 'key-day', 'p', { gphcNumber: '1038501old', pharmacyName: 'Day Night Pharmacy' })],
      listBranches: async () => [dayNight, kirkgate],
      listLinkedKeys: async () => linkedKeys,
      linkKey: async (id, key) => { linked.push([id, key]); return linkResult; },
      audit: async entry => { audits.push(entry); },
      now: () => new Date('2026-12-10T16:00:00Z'),
    });
    return { service, linked, audits };
  }
  const actor = { uid: 'admin-1', requestId: 'req-1', sessionHashPrefix: 'abc', surface: 'admin' };

  it('links a waiting key to a branch with none, and audits who did it', async () => {
    const { service, linked, audits } = harness();
    assert.deepEqual(await service.link({ pharmacyKey: 'key-day', organisationId: 'b7d73d56-827e-4a6a-b958-6b36ae28a179' }, actor), { organisationId: dayNight.id, name: 'Day Night Pharmacy' });
    assert.deepEqual(linked, [[dayNight.id, 'key-day']]);
    assert.equal(audits[0]?.event, 'organisation.pharmsmart_key_linked');
    assert.equal(audits[0]?.actorUid, 'admin-1');
    assert.deepEqual(audits[0]?.details, { pharmsmartPharmacyKey: 'key-day', via: 'admin', pharmsmartGphc: '1038501old', pharmsmartName: 'Day Night Pharmacy', branchGphc: '1108268' });
  });

  it('refuses a key that is not waiting, a branch that already has a key, and an unknown branch', async () => {
    await assert.rejects(harness().service.link({ pharmacyKey: 'made-up', organisationId: dayNight.id }, actor), /no longer waiting/);
    await assert.rejects(harness(new Map([[dayNight.id, 'other']])).service.link({ pharmacyKey: 'key-day', organisationId: dayNight.id }, actor), /already linked/);
    await assert.rejects(harness(new Map(), false).service.link({ pharmacyKey: 'key-day', organisationId: dayNight.id }, actor), /already linked/);
    await assert.rejects(harness().service.link({ pharmacyKey: 'key-day', organisationId: 'cccc0000cccc0000cccc0000cccc0000' }, actor), /not found/);
    const { service, linked, audits } = harness(new Map([[dayNight.id, 'other']]));
    await service.link({ pharmacyKey: 'key-day', organisationId: dayNight.id }, actor).catch(() => null);
    assert.deepEqual([linked, audits], [[], []]);
  });
});
