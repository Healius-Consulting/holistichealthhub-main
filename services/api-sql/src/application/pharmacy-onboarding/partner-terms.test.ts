import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PDFDocument } from 'pdf-lib';
import {
  emptyGate,
  GATE_HOLD_MS,
  openedInOrder,
  partnerTermsGateId,
  type PartnerTermsDocumentRecord,
  type PartnerTermsGateRecord,
} from '../../domain/pharmacy-onboarding/partner-terms.js';
import type { PartnerTermsAcceptanceRecord } from '../../domain/pharmacy-onboarding/terms.js';
import type { OrganisationRecord } from '../../repositories/ports/organisation.port.js';
import { remindUnsignedPartnerTerms } from '../workers/partner-terms-reminder.js';
import {
  acceptanceTerms,
  claimGateHold,
  owesSignature,
  PARTNER_TERMS_SETTINGS_KEY,
  partnerTermsState,
  recordGateSigned,
  releaseGateHold,
} from './partner-terms.service.js';
import { afterTermsSigned } from './partner-terms-signing.js';
import { stampSignedCopy } from './signed-terms-copy.js';

const ORG = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const DOC = '11111111-1111-4111-8111-111111111111';
const PRIVACY = '22222222-2222-4222-8222-222222222222';
const PAIR = { organisationId: ORG, termsDocumentId: DOC, privacyDocumentId: PRIVACY };
const ON = { enabled: true, currentDocumentId: DOC, currentPrivacyDocumentId: PRIVACY };
const NOW = new Date('2026-11-27T09:00:00.000Z');

const doc = (overrides: Partial<PartnerTermsDocumentRecord> = {}): PartnerTermsDocumentRecord => ({
  id: DOC, version: 'v1.0', kind: 'PARTNER_TERMS', storagePath: 'partner-terms/v1.pdf', filename: 'v1.pdf', sizeBytes: 9, uploadedAt: '2026-11-19T09:00:00Z',
  uploadedByUid: 'admin', publishedAt: '2026-11-19T09:05:00Z', publishedByUid: 'admin', withdrawnAt: null, withdrawnByUid: null,
  ...overrides,
});

const privacyDoc = (overrides: Partial<PartnerTermsDocumentRecord> = {}) => doc({
  id: PRIVACY, version: 'p1.0', kind: 'PRIVACY_NOTICE', storagePath: 'privacy-notice/p1.pdf', filename: 'p1.pdf', ...overrides,
});

function stateDeps(settings: unknown, document: PartnerTermsDocumentRecord | null = doc(), privacy: PartnerTermsDocumentRecord | null = privacyDoc()) {
  const documents = [document, privacy].filter((row): row is PartnerTermsDocumentRecord => row !== null);
  return {
    content: { read: async () => (settings === undefined ? {} : { [PARTNER_TERMS_SETTINGS_KEY]: settings }) },
    repo: { findDocument: async (id: string) => documents.find(row => row.id === id) ?? null },
  };
}

function gateStore(initial: PartnerTermsGateRecord[] = []) {
  const rows = new Map(initial.map(row => [row.id, row]));
  return {
    rows,
    findGate: async (organisationId: string, termsId: string, privacyId: string) => rows.get(partnerTermsGateId(organisationId, termsId, privacyId)) ?? null,
    saveGate: async (row: PartnerTermsGateRecord) => { rows.set(row.id, row); },
    listGates: async (termsId: string, privacyId: string) => [...rows.values()].filter(row => row.termsDocumentId === termsId && row.privacyDocumentId === privacyId),
  };
}

const viewer = (name: string, sessionHash: string) => ({ uid: `uid-${name}`, email: `${name}@pharmacy.test`, name, sessionHash });

async function samplePdf() {
  const pdf = await PDFDocument.create();
  pdf.addPage();
  pdf.addPage();
  return pdf.save();
}

describe('Partner Terms state', () => {
  it('is off by default, for the text-era row, and until a published version is current', async () => {
    assert.equal((await partnerTermsState(stateDeps(undefined))).on, false);
    assert.equal((await partnerTermsState(stateDeps({ published: true, version: 'v1', text: 'Old text' }))).on, false, 'the old typed-Terms row reads as off');
    assert.equal((await partnerTermsState(stateDeps({ ...ON, currentDocumentId: null }))).on, false);
    assert.equal((await partnerTermsState(stateDeps({ ...ON, enabled: false }))).on, false);
    assert.equal((await partnerTermsState(stateDeps(ON, doc({ publishedAt: null })))).on, false, 'a draft is never current');
    assert.equal((await partnerTermsState(stateDeps(ON, doc({ withdrawnAt: '2026-11-20T00:00:00Z' })))).on, false);
    const on = await partnerTermsState(stateDeps(ON));
    assert.equal(on.on, true);
    assert.equal(on.document?.version, 'v1.0');
    assert.equal(on.privacy?.version, 'p1.0');
  });

  it('needs a current Privacy Notice too, of the right kind', async () => {
    assert.equal((await partnerTermsState(stateDeps({ enabled: true, currentDocumentId: DOC }))).on, false, 'no Privacy Notice set');
    assert.equal((await partnerTermsState(stateDeps(ON, doc(), privacyDoc({ publishedAt: null })))).on, false, 'a draft Privacy Notice');
    assert.equal((await partnerTermsState(stateDeps(ON, doc(), privacyDoc({ kind: 'PARTNER_TERMS' })))).on, false, 'a Terms file in the Privacy slot');
    assert.equal((await partnerTermsState(stateDeps({ ...ON, currentDocumentId: PRIVACY }))).on, false, 'the Privacy Notice in the Terms slot');
    assert.deepEqual(acceptanceTerms(await partnerTermsState(stateDeps(ON))), { version: 'v1.0', documentId: DOC, privacyVersion: 'p1.0', privacyDocumentId: PRIVACY });
  });

  it('reads a version id stored without hyphens (as Data Connect returns it) as the same version', async () => {
    const compact = DOC.replaceAll('-', '');
    const state = await partnerTermsState(stateDeps({ ...ON, currentDocumentId: compact }, doc({ id: DOC })));
    assert.equal(state.on, true, 'a compact id must not make the switch read as off');
    assert.equal(owesSignature(state, { status: 'LIVE' }, [{ documentId: compact, privacyDocumentId: PRIVACY.replaceAll('-', '') }]), false, 'a signature recorded with compact ids counts');
  });

  it('asks activated branches without a signature for the current pair, and nobody while off', async () => {
    const on = await partnerTermsState(stateDeps(ON));
    const off = await partnerTermsState(stateDeps({ ...ON, enabled: false }));
    assert.equal(owesSignature(on, { status: 'LIVE' }, []), true);
    assert.equal(owesSignature(on, { status: 'ONBOARDING' }, [{ documentId: 'older', privacyDocumentId: PRIVACY }]), true, 'an older Terms version does not count');
    assert.equal(owesSignature(on, { status: 'LIVE' }, [{ documentId: DOC, privacyDocumentId: null }]), true, 'a Terms-only signature from before the Privacy Notice does not count');
    assert.equal(owesSignature(on, { status: 'LIVE' }, [{ documentId: DOC, privacyDocumentId: 'older' }]), true, 'an older Privacy Notice does not count');
    assert.equal(owesSignature(on, { status: 'LIVE' }, [{ documentId: DOC, privacyDocumentId: PRIVACY }]), false);
    assert.equal(owesSignature(on, { status: 'ON_HOLD' }, []), false, 'a held branch cannot log in');
    assert.equal(owesSignature(off, { status: 'LIVE' }, []), false);
  });

});

describe('the login gate hold', () => {
  const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60 * 1000);

  it('gives the first user the hold and records the first view once', async () => {
    const store = gateStore();
    const first = await claimGateHold(store, PAIR, viewer('asha', 's1'), at(0));
    assert.equal(first.held, true);
    assert.equal(first.newlyHeld, true);
    const beat = await claimGateHold(store, PAIR, viewer('asha', 's1'), at(1));
    assert.equal(beat.held, true);
    assert.equal(beat.newlyHeld, false, 'a heartbeat is not a fresh view');
    const gate = (await store.findGate(ORG, DOC, PRIVACY))!;
    assert.equal(gate.firstViewedByEmail, 'asha@pharmacy.test');
    assert.equal(gate.viewCount, 1);
    assert.equal(gate.holderName, 'asha');
  });

  it('holds a second user, naming the holder, until the holder is idle for 5 minutes', async () => {
    const store = gateStore();
    await claimGateHold(store, PAIR, viewer('asha', 's1'), at(0));
    const waiting = await claimGateHold(store, PAIR, viewer('ravi', 's2'), at(4));
    assert.equal(waiting.held, false);
    assert.equal(waiting.holderName, 'asha');
    const takeover = await claimGateHold(store, PAIR, viewer('ravi', 's2'), new Date(NOW.getTime() + GATE_HOLD_MS));
    assert.equal(takeover.held, true);
    assert.equal(takeover.newlyHeld, true);
    const back = await claimGateHold(store, PAIR, viewer('asha', 's1'), new Date(NOW.getTime() + GATE_HOLD_MS + 1000));
    assert.equal(back.held, false, 'the first user now waits');
    assert.equal(back.holderName, 'ravi');
  });

  it('lets the next user in at once when the holder releases (log out), and ignores a release by anyone else', async () => {
    const store = gateStore();
    await claimGateHold(store, PAIR, viewer('asha', 's1'), at(0));
    await releaseGateHold(store, PAIR, 's2');
    assert.equal((await claimGateHold(store, PAIR, viewer('ravi', 's2'), at(1))).held, false);
    await releaseGateHold(store, PAIR, 's1');
    assert.equal((await claimGateHold(store, PAIR, viewer('ravi', 's2'), at(1))).held, true);
  });

  it('a signed gate holds nobody, and the first signature time stands', async () => {
    const store = gateStore();
    await claimGateHold(store, PAIR, viewer('asha', 's1'), at(0));
    const signed = await recordGateSigned(store, PAIR, NOW);
    assert.equal(signed.signedAt, NOW.toISOString());
    assert.equal(signed.holderSessionHash, null);
    assert.equal((await recordGateSigned(store, PAIR, at(5))).signedAt, NOW.toISOString());
    const after = await claimGateHold(store, PAIR, viewer('ravi', 's2'), at(1));
    assert.equal(after.held, false);
    assert.equal(after.holderName, null);
  });

  it('a new Privacy Notice alone is a new gate', () => {
    assert.notEqual(partnerTermsGateId(ORG, DOC, PRIVACY), partnerTermsGateId(ORG, DOC, '33333333-3333-4333-8333-333333333333'));
  });
});

describe('opened in order', () => {
  const open = (documentId: string, openedAt: string) => ({ documentId, openedAt });
  it('needs both documents, the Privacy Notice at or after the Terms', () => {
    assert.equal(openedInOrder([], DOC, PRIVACY), null);
    assert.equal(openedInOrder([open(DOC, '2026-11-20T09:00:00Z')], DOC, PRIVACY), null);
    assert.equal(openedInOrder([open(PRIVACY, '2026-11-20T09:00:00Z')], DOC, PRIVACY), null);
    assert.equal(openedInOrder([open(PRIVACY, '2026-11-20T09:00:00Z'), open(DOC, '2026-11-20T09:01:00Z')], DOC, PRIVACY), null, 'Privacy Notice first');
    assert.deepEqual(
      openedInOrder([open(DOC, '2026-11-20T09:00:00Z'), open(PRIVACY, '2026-11-20T09:02:00Z'), open(DOC, '2026-11-20T09:05:00Z')], DOC, PRIVACY),
      { termsOpenedAt: '2026-11-20T09:00:00Z', privacyOpenedAt: '2026-11-20T09:02:00Z' },
    );
    assert.ok(openedInOrder([open(DOC.replaceAll('-', ''), '2026-11-20T09:00:00Z'), open(PRIVACY, '2026-11-20T09:02:00Z')], DOC, PRIVACY), 'compact ids match');
  });
});

describe('the signed copy', () => {
  it('is the Terms PDF with one stamped signature page added', async () => {
    const original = await samplePdf();
    const stamped = await stampSignedCopy(original, {
      pharmacyName: 'Kirkgate Pharmacy', registeredCompanyName: 'Kirkgate Health Ltd', gphcPremisesNumber: '1123456',
      signerName: 'Asha Shah', signerRole: 'Superintendent pharmacist', signerGphcNumber: '2012345', signerEmail: 'asha@kirkgate.test',
      signedAt: '2026-11-20T10:42:00.000Z', termsVersion: 'v1.0', acceptanceId: 'acc-1',
    });
    const loaded = await PDFDocument.load(stamped);
    assert.equal(loaded.getPageCount(), 3);
  });

  it('after signing: the gate is marked signed, the copy stored, and the confirmation queued with it attached', async () => {
    const original = await samplePdf();
    const saved: string[] = [];
    const queued: Array<{ templateCode: string; toRecipients?: string[]; payload: Record<string, unknown> }> = [];
    const store = gateStore([{ ...emptyGate(ORG, DOC, PRIVACY), firstViewedAt: '2026-11-20T09:00:00Z' }]);
    const linked: Array<[string, string]> = [];
    const acceptance = {
      id: 'acc-1', onboardingRequestId: null, organisationId: ORG, termsVersion: 'v1.0', documentId: DOC, privacyDocumentId: PRIVACY, privacyVersion: 'p1.0',
      signerUid: 'uid-asha', termsOpenedAt: '2026-11-20T10:40:00.000Z', privacyOpenedAt: '2026-11-20T10:41:00.000Z', signerName: 'Asha Shah',
      signerRole: 'SUPERINTENDENT_PHARMACIST', signerRoleOther: null, signerEmail: 'asha@kirkgate.test', signerGphcNumber: '2012345',
      registeredCompanyName: 'Kirkgate Health Ltd', acceptedAt: '2026-11-20T10:42:00.000Z', ipAddress: null, source: 'reacceptance',
      nameMatchesPharmsmart: null,
    } satisfies PartnerTermsAcceptanceRecord;
    const result = await afterTermsSigned({
      storage: { downloadFile: async () => ({ bytes: Buffer.from(original) }), saveObject: async path => { saved.push(path); } },
      terms: { ...store, findDocument: async () => doc() },
      acceptances: { setTermsSignedCopy: async (id, path) => { linked.push([id, path]); } },
      notifications: { enqueue: async row => { queued.push(row as never); return { created: true } as never; } },
      now: () => NOW,
    }, acceptance, { organisationId: ORG, onboardingRequestId: null, pharmacyName: 'Kirkgate Pharmacy', gphcNumber: '1123456', pharmacyEmail: 'shop@kirkgate.test' });
    assert.equal(result.signedCopyPath, `partner-terms/signed/${ORG}/acc-1.pdf`);
    assert.deepEqual(saved, [result.signedCopyPath]);
    assert.deepEqual(linked, [['acc-1', result.signedCopyPath]]);
    assert.equal((await store.findGate(ORG, DOC, PRIVACY))?.signedAt, NOW.toISOString());
    assert.equal(queued.length, 1);
    assert.equal(queued[0]!.templateCode, 'pharmacy_partner_terms_signed');
    assert.deepEqual(queued[0]!.toRecipients, ['shop@kirkgate.test', 'asha@kirkgate.test']);
    assert.equal(queued[0]!.payload.signedTermsStoragePath, result.signedCopyPath);
  });

  it('still sends the confirmation, without the attachment, when the copy cannot be made', async () => {
    const queued: Array<{ payload: Record<string, unknown> }> = [];
    const acceptance = {
      id: 'acc-2', onboardingRequestId: 'req-1', organisationId: null, termsVersion: 'v1.0', documentId: DOC, signerName: 'Asha Shah',
      signerRole: 'DIRECTOR', signerRoleOther: null, signerEmail: 'asha@kirkgate.test', signerGphcNumber: null,
      registeredCompanyName: 'Kirkgate Health Ltd', acceptedAt: '2026-11-20T10:42:00.000Z', ipAddress: null, source: 'signup',
      nameMatchesPharmsmart: null,
    } satisfies PartnerTermsAcceptanceRecord;
    await afterTermsSigned({
      storage: { downloadFile: async () => { throw new Error('storage down'); }, saveObject: async () => undefined },
      terms: { ...gateStore(), findDocument: async () => doc() },
      acceptances: { setTermsSignedCopy: async () => undefined },
      notifications: { enqueue: async row => { queued.push(row as never); return { created: true } as never; } },
      warn: () => undefined,
    }, acceptance, { organisationId: null, onboardingRequestId: 'req-1', pharmacyName: 'Kirkgate Pharmacy', gphcNumber: '1123456', pharmacyEmail: 'shop@kirkgate.test' });
    assert.equal(queued.length, 1);
    assert.equal(queued[0]!.payload.signedTermsStoragePath, undefined);
  });
});

describe('the 7-day reminder', () => {
  function reminderHarness(options: { firstViewedAt?: string | null; signed?: boolean; reminderSentAt?: string | null; enabled?: boolean; status?: string } = {}) {
    const store = gateStore([{
      ...emptyGate(ORG, DOC, PRIVACY),
      firstViewedAt: options.firstViewedAt === undefined ? '2026-11-20T08:00:00.000Z' : options.firstViewedAt,
      firstViewedByEmail: 'first@kirkgate.test',
      reminderSentAt: options.reminderSentAt ?? null,
    }]);
    const queued: Array<{ templateCode: string; toRecipients?: string[]; ccRecipients?: string[] }> = [];
    const overdue: string[] = [];
    const organisation = { id: ORG, name: 'Kirkgate Pharmacy', status: options.status ?? 'LIVE', gphcNumber: '1123456', pharmacyEmail: 'shop@kirkgate.test', mainContactEmail: 'owner@kirkgate.test' } as OrganisationRecord;
    const deps = {
      ...stateDeps({ ...ON, enabled: options.enabled ?? true }),
      repo: { ...store, findDocument: stateDeps(ON).repo.findDocument },
      acceptances: {
        findByOrganisationId: async () => null,
        findTermsAcceptances: async () => [],
        findTermsAcceptancesForOrganisation: async () => (options.signed ? [{ id: 'a', documentId: DOC, privacyDocumentId: PRIVACY, acceptedAt: '2026-11-21T00:00:00Z' }] as never : []),
      },
      findOrganisation: async () => organisation,
      notifications: { enqueue: async (row: never) => { queued.push(row); return { created: true } as never; } },
      clickup: { termsOverdue: async (input: { version: string }) => { overdue.push(input.version); } },
    };
    return { deps, store, queued, overdue };
  }

  it('emails the pharmacy and the first viewer once, 7 days after the first view, and tells ClickUp', async () => {
    const h = reminderHarness();
    const summary = await remindUnsignedPartnerTerms(h.deps, NOW);
    assert.equal(summary.sent, 1);
    assert.equal(h.queued[0]!.templateCode, 'pharmacy_partner_terms_reminder');
    assert.deepEqual(h.queued[0]!.toRecipients, ['shop@kirkgate.test']);
    assert.deepEqual(h.queued[0]!.ccRecipients, ['first@kirkgate.test']);
    assert.deepEqual(h.overdue, ['v1.0']);
    assert.ok((await h.store.findGate(ORG, DOC, PRIVACY))?.reminderSentAt);
    assert.equal((await remindUnsignedPartnerTerms(h.deps, NOW)).sent, 0, 'only once per version');
  });

  it('waits the full 7 days, and never emails a branch that has not seen it, has signed, or while the Terms are off', async () => {
    assert.equal((await remindUnsignedPartnerTerms(reminderHarness({ firstViewedAt: '2026-11-20T09:30:00.000Z' }).deps, NOW)).sent, 0);
    assert.equal((await remindUnsignedPartnerTerms(reminderHarness({ firstViewedAt: null }).deps, NOW)).sent, 0);
    assert.equal((await remindUnsignedPartnerTerms(reminderHarness({ signed: true }).deps, NOW)).sent, 0);
    assert.equal((await remindUnsignedPartnerTerms(reminderHarness({ enabled: false }).deps, NOW)).sent, 0);
  });
});
