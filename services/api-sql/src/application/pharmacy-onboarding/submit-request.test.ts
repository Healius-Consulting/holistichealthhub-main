import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { HttpError } from '../../domain/common/errors.js';
import { pharmacyOnboardingFieldsSchema, type PharmacyOnboardingFields, type PharmacyOnboardingRequestRecord } from '../../domain/pharmacy-onboarding/request.js';
import { submitPharmacyOnboardingRequest } from './submit-request.js';

const fields: PharmacyOnboardingFields = {
  pharmacistName: 'Amina Khan',
  pharmacyName: 'Eastwood Health',
  registeredCompanyName: 'Eastwood Health Ltd',
  invoiceAddress: '1 High Street, Leeds, LS1 1AA',
  deliveryAddress: '2 High Street, Leeds, LS1 1AB',
  gphcNumber: '207 8912',
  pharmacyEmail: 'pharmacy@eastwood.test',
  accountsEmail: 'accounts@eastwood.test',
  pharmacyPhone: '0113 000 0000',
  accountsPhone: '0113 000 0001',
  faxNumber: '',
  signatureName: 'Amina Khan',
  signerPosition: 'Superintendent Pharmacist',
  cbpmDeclaration: true,
  idempotencyKey: 'idempotency-key-1',
};

const licence = Buffer.from('%PDF-1.7\nlicence');

function repo(overrides: {
  organisations?: Array<{ id: string; gphcNumber: string; status?: string }>;
  open?: { id: string; status: 'PENDING' | 'ON_HOLD'; idempotencyKey: string } | null;
  existing?: PharmacyOnboardingRequestRecord | null;
} = {}) {
  const saved: unknown[] = [];
  return {
    saved,
    listOrganisationGphcNumbers: async () => overrides.organisations ?? [],
    findByIdempotencyKey: async () => overrides.existing ?? null,
    findOpenByGphc: async () => overrides.open ?? null,
    insert: async (input: unknown) => { saved.push(input); },
  };
}

describe('submitPharmacyOnboardingRequest', () => {
  it('tells a pharmacy waiting on Curaleaf that its form has already arrived', async () => {
    await assert.rejects(
      () => submitPharmacyOnboardingRequest(repo({ organisations: [{ id: 'org-1', gphcNumber: '2078912', status: 'ONBOARDING' }] }), {
        saveObject: async () => {},
        deleteFile: async () => {},
      }, { fields, licence: null }),
      (error: unknown) => error instanceof HttpError && error.code === 'ONBOARDING_ALREADY_RECEIVED' && /already have/.test(error.message),
    );
  });

  it('refuses a GPhC that already belongs to a live pharmacy', async () => {
    await assert.rejects(
      () => submitPharmacyOnboardingRequest(repo({ organisations: [{ id: 'org-1', gphcNumber: '2078912', status: 'LIVE' }] }), {
        saveObject: async () => {},
        deleteFile: async () => {},
      }, { fields, licence: { filename: 'licence.pdf', declaredType: 'application/pdf', bytes: licence } }),
      (error: unknown) => error instanceof HttpError && error.code === 'GPHC_ALREADY_ON_PLATFORM',
    );
  });

  it('refuses a second request while one is waiting', async () => {
    await assert.rejects(
      () => submitPharmacyOnboardingRequest(repo({ open: { id: 'req-1', status: 'PENDING', idempotencyKey: 'other-key' } }), {
        saveObject: async () => {},
        deleteFile: async () => {},
      }, { fields, licence: { filename: 'licence.pdf', declaredType: 'application/pdf', bytes: licence } }),
      (error: unknown) => error instanceof HttpError && error.code === 'ONBOARDING_ALREADY_RECEIVED',
    );
  });

  it('refuses a GPhC whose request is on hold, without giving the reason', async () => {
    const saved: string[] = [];
    await assert.rejects(
      () => submitPharmacyOnboardingRequest(repo({ open: { id: 'req-1', status: 'ON_HOLD', idempotencyKey: 'other-key' } }), {
        saveObject: async path => { saved.push(path); },
        deleteFile: async () => {},
      }, { fields, licence: null }),
      (error: unknown) => error instanceof HttpError
        && error.code === 'ONBOARDING_ON_HOLD'
        && error.statusCode === 409
        && /^Your application is on hold\./.test(error.message)
        && !/Curaleaf/.test(error.message)
        && /onboarding@holistichealthhub\.live/.test(error.message),
    );
    assert.deepEqual(saved, []);
  });

  it('refuses a GPhC whose activated branch is on hold', async () => {
    await assert.rejects(
      () => submitPharmacyOnboardingRequest(repo({ organisations: [{ id: 'org-1', gphcNumber: '2078912', status: 'ON_HOLD' }] }), {
        saveObject: async () => {},
        deleteFile: async () => {},
      }, { fields, licence: null }),
      (error: unknown) => error instanceof HttpError && error.code === 'ONBOARDING_ON_HOLD' && error.statusCode === 409,
    );
  });

  it('lets a group apply for a second branch (another GPhC) with the same pharmacy email', async () => {
    const store = repo();
    await submitPharmacyOnboardingRequest(store, { saveObject: async () => {}, deleteFile: async () => {} }, { fields });
    const second = await submitPharmacyOnboardingRequest(
      store,
      { saveObject: async () => {}, deleteFile: async () => {} },
      { fields: { ...fields, gphcNumber: '207 8913', pharmacyEmail: 'PHARMACY@eastwood.test', idempotencyKey: 'idempotency-key-2' } },
    );
    assert.equal(second.status, 'PENDING');
    assert.equal(second.gphcNumber, '2078913');
    assert.equal(store.saved.length, 2);
  });

  it('stores a compact GPhC, the account form and the CBPM declaration', async () => {
    const paths: string[] = [];
    const store = repo();
    const record = await submitPharmacyOnboardingRequest(store, {
      saveObject: async path => { paths.push(path); },
      deleteFile: async () => {},
    }, {
      fields,
      now: new Date('2026-11-13T12:00:00.000Z'),
    });
    assert.equal(record.gphcNumber, '2078912');
    assert.equal(record.status, 'PENDING');
    assert.equal(record.organisationId, null);
    assert.equal(record.signedOn, '2026-11-13');
    assert.equal(record.licenceStoragePath, '');
    assert.deepEqual(paths, [
      `pharmacy-onboarding/${record.id}/curaleaf-account.pdf`,
      `pharmacy-onboarding/${record.id}/cbpm-declaration.pdf`,
    ]);
    assert.equal(store.saved.length, 1);
  });

  it('refuses a form without the CBPM tick or the Position, on the schema and on submit', async () => {
    const { cbpmDeclaration: _tick, ...noTick } = fields;
    assert.equal(pharmacyOnboardingFieldsSchema.safeParse(fields).success, true);
    const refused = (input: unknown) => {
      const result = pharmacyOnboardingFieldsSchema.safeParse(input);
      return result.success ? [] : result.error.issues.map(issue => issue.path.join('.'));
    };
    assert.deepEqual(refused(noTick), ['cbpmDeclaration']);
    assert.deepEqual(refused({ ...fields, cbpmDeclaration: false }), ['cbpmDeclaration']);
    assert.deepEqual(refused({ ...fields, cbpmDeclaration: 'true' }), ['cbpmDeclaration']);
    assert.deepEqual(refused({ ...fields, signerPosition: '   ' }), ['signerPosition']);
    assert.deepEqual(refused({ ...fields, signerPosition: 'x'.repeat(81) }), ['signerPosition']);
    const { signerPosition: _position, ...noPosition } = fields;
    assert.deepEqual(refused(noPosition), ['signerPosition']);

    for (const [input, path] of [[{ ...fields, cbpmDeclaration: false }, 'cbpmDeclaration'], [{ ...fields, signerPosition: ' ' }, 'signerPosition']] as const) {
      const paths: string[] = [];
      const store = repo();
      await assert.rejects(
        () => submitPharmacyOnboardingRequest(store, { saveObject: async at => { paths.push(at); }, deleteFile: async () => {} }, { fields: input as unknown as PharmacyOnboardingFields }),
        (error: unknown) => error instanceof HttpError && error.statusCode === 400 && JSON.stringify(error.details).includes(path),
      );
      assert.deepEqual(paths, []);
      assert.equal(store.saved.length, 0);
    }
  });

  it('stores three files with a licence and records the declaration on the request', async () => {
    const paths: string[] = [];
    const bytes = new Map<string, Buffer>();
    const store = repo();
    const now = new Date('2026-12-03T10:00:00.000Z');
    const record = await submitPharmacyOnboardingRequest(store, {
      saveObject: async (path, data) => { paths.push(path); bytes.set(path, data); },
      deleteFile: async () => {},
    }, {
      fields: { ...fields, signerPosition: '  Superintendent Pharmacist  ' },
      licence: { filename: 'licence.pdf', declaredType: 'application/pdf', bytes: licence },
      now,
    });
    assert.deepEqual(paths, [
      `pharmacy-onboarding/${record.id}/controlled-drug-licence.pdf`,
      `pharmacy-onboarding/${record.id}/curaleaf-account.pdf`,
      `pharmacy-onboarding/${record.id}/cbpm-declaration.pdf`,
    ]);
    assert.equal(bytes.get(record.cbpmDeclarationPath!)?.subarray(0, 5).toString(), '%PDF-');
    assert.equal(record.signerPosition, 'Superintendent Pharmacist');
    assert.equal(record.cbpmDeclarationRevision, 'ROK0337 rev 2');
    assert.equal(record.cbpmDeclaredAt, now.toISOString());
    assert.equal(record.cbpmDeclarationPath, `pharmacy-onboarding/${record.id}/cbpm-declaration.pdf`);
    const inserted = store.saved[0] as Record<string, unknown>;
    assert.equal(inserted.signerPosition, 'Superintendent Pharmacist');
    assert.equal(inserted.cbpmDeclarationRevision, 'ROK0337 rev 2');
    assert.equal(inserted.cbpmDeclaredAt, now.toISOString());
    assert.equal(inserted.cbpmDeclarationPath, record.cbpmDeclarationPath);
  });

  it('stores and inserts nothing when either PDF cannot be made', async () => {
    const real = { curaleafForm: async () => Buffer.from('%PDF-form'), cbpmDeclaration: async () => Buffer.from('%PDF-declaration') };
    for (const broken of ['curaleafForm', 'cbpmDeclaration'] as const) {
      const paths: string[] = [];
      const store = repo();
      await assert.rejects(
        () => submitPharmacyOnboardingRequest(
          store,
          { saveObject: async path => { paths.push(path); }, deleteFile: async () => {} },
          { fields, licence: { filename: 'licence.pdf', declaredType: 'application/pdf', bytes: licence } },
          { ...real, [broken]: async () => { throw new Error('template unreadable'); } },
        ),
        /template unreadable/,
      );
      assert.deepEqual(paths, [], `${broken}: nothing stored`);
      assert.equal(store.saved.length, 0, `${broken}: nothing inserted`);
    }
  });

  it('deletes the files already stored when the declaration cannot be saved or the insert fails', async () => {
    const pdfs = { curaleafForm: async () => Buffer.from('%PDF-form'), cbpmDeclaration: async () => Buffer.from('%PDF-declaration') };
    const deleted: string[] = [];
    const saved: string[] = [];
    await assert.rejects(() => submitPharmacyOnboardingRequest(repo(), {
      saveObject: async path => {
        if (path.endsWith('cbpm-declaration.pdf')) throw new Error('storage down');
        saved.push(path);
      },
      deleteFile: async path => { deleted.push(path); },
    }, { fields, licence: { filename: 'licence.pdf', declaredType: 'application/pdf', bytes: licence } }, pdfs), /storage down/);
    assert.deepEqual(deleted, saved);
    assert.equal(deleted.length, 2);

    const removed: string[] = [];
    const failing = { ...repo(), insert: async () => { throw new Error('insert failed'); } };
    await assert.rejects(() => submitPharmacyOnboardingRequest(failing, {
      saveObject: async () => {},
      deleteFile: async path => { removed.push(path); },
    }, { fields }, pdfs), /insert failed/);
    assert.equal(removed.length, 2);
    assert.ok(removed.some(path => path.endsWith('/curaleaf-account.pdf')));
    assert.ok(removed.some(path => path.endsWith('/cbpm-declaration.pdf')));
  });
});
