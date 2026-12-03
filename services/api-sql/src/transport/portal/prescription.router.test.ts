import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { HttpError } from '../../domain/common/errors.js';
import type { AppendAuditInput } from '../../repositories/ports/identity.port.js';
import type { PrescriptionFileRecord } from '../../repositories/ports/prescription.port.js';
import { prescriptionFileHandlers, type PrescriptionFileRouteDeps } from './prescription.router.js';

const ORG = '3f9b1c2d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const FILE = '6410ed3a-0a47-4b1a-94e1-c64a15e0db34';
const NOW = new Date('2026-12-03T10:15:00.000Z');

const tenant = {
  kind: 'tenant', organisationId: ORG, uid: 'staff-1', email: null, role: 'PHARMACY_STAFF', surface: 'pharmacy',
  sessionHash: 'abcdef0123456789abcdef', requestId: 'request-1', idleExpiresAt: '', absoluteExpiresAt: '',
} as const;

const storedFile: PrescriptionFileRecord = {
  id: FILE, organisationId: ORG, patientId: null, storagePath: `prescriptions/${ORG}/${FILE}`,
  originalFilename: 'copy.pdf', contentType: 'application/pdf', sizeBytes: 1200, status: 'UPLOADED', verifiedAt: null, deletedAt: null,
};

function harness(options: { linked?: string[]; auditFails?: boolean } = {}) {
  const created: Array<Record<string, unknown>> = [];
  const deleted: string[] = [];
  const removedObjects: string[] = [];
  const audits: AppendAuditInput[] = [];
  const deps: PrescriptionFileRouteDeps = {
    files: {
      createFile: async data => { created.push(data); return { id: data.id }; },
      findFileById: async id => (id === FILE ? storedFile : null),
      listPrescriptionIdsByFileId: async () => options.linked ?? [],
      deleteFile: async id => { deleted.push(id); return true; },
    },
    storage: {
      generateUploadTarget: async params => ({
        id: params.fileId, storagePath: `prescriptions/${params.organisationId}/${params.fileId}`,
        uploadUrl: 'https://storage.invalid/upload', expiresAt: NOW.toISOString(), requiredHeaders: {},
      }),
      deleteFile: async path => { removedObjects.push(path); },
    },
    appendAudit: async input => {
      if (options.auditFails) throw new Error('audit log unavailable');
      audits.push(input);
    },
    now: () => NOW,
  };
  return { deps, created, deleted, removedObjects, audits };
}

async function call(deps: PrescriptionFileRouteDeps, method: 'POST' | 'DELETE', path: string, body?: unknown) {
  const handlers = prescriptionFileHandlers(deps);
  const app = express();
  app.use(express.json());
  app.use((req: Request, _res: Response, next: NextFunction) => { req.context = tenant as Request['context']; next(); });
  app.post('/v1/portal/prescription-files/upload-url', handlers.createUploadTarget);
  app.delete('/v1/portal/prescription-files/:id', handlers.deleteFile);
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof z.ZodError) { res.status(400).json({ code: 'VALIDATION_FAILED' }); return; }
    if (error instanceof HttpError) { res.status(error.statusCode).json({ code: error.code, message: error.message }); return; }
    res.status(500).json({ code: 'INTERNAL' });
  });
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: body === undefined ? undefined : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) as Record<string, unknown> : null };
  } finally {
    server.close();
  }
}

const upload = { organisationId: ORG, filename: 'copy.pdf', contentType: 'application/pdf', sizeBytes: 1200 };

test('an upload target is refused with a 400 unless the uploader confirms the copy is redacted', async () => {
  for (const redactionConfirmed of [undefined, false, 'true']) {
    const { deps, created } = harness();
    const response = await call(deps, 'POST', '/v1/portal/prescription-files/upload-url', { ...upload, redactionConfirmed });
    assert.equal(response.status, 400, `redactionConfirmed: ${String(redactionConfirmed)}`);
    assert.equal(response.body?.code, 'REDACTION_NOT_CONFIRMED');
    assert.match(String(response.body?.message), /redacted everything that directly identifies the patient/);
    assert.equal(created.length, 0, 'no file record is made');
  }
});

test('a confirmed upload records who confirmed the redaction and when', async () => {
  const { deps, created } = harness();
  const response = await call(deps, 'POST', '/v1/portal/prescription-files/upload-url', { ...upload, redactionConfirmed: true });
  assert.equal(response.status, 200);
  assert.equal(created.length, 1);
  assert.equal(created[0]?.redactionConfirmedByUid, 'staff-1');
  assert.equal(created[0]?.redactionConfirmedAt, NOW.toISOString());
  assert.equal(created[0]?.uploadedByUid, 'staff-1');
  assert.equal(created[0]?.organisationId, ORG);
});

test('deleting an unused copy writes a prescription_file.deleted audit entry', async () => {
  const { deps, deleted, removedObjects, audits } = harness();
  const response = await call(deps, 'DELETE', `/v1/portal/prescription-files/${FILE}`);
  assert.equal(response.status, 204);
  assert.deepEqual(deleted, [FILE]);
  assert.deepEqual(removedObjects, [storedFile.storagePath]);
  assert.deepEqual(audits, [{
    organisationId: ORG,
    actorUid: 'staff-1',
    actorRole: 'PHARMACY_STAFF',
    event: 'prescription_file.deleted',
    recordType: 'PrescriptionFile',
    recordId: FILE,
    requestId: 'request-1',
    sessionHashPrefix: 'abcdef012345',
    surface: 'pharmacy',
    details: { filename: 'copy.pdf' },
  }]);
});

test('an audit failure does not break the delete, and a locked or missing copy writes no entry', async () => {
  const failing = harness({ auditFails: true });
  assert.equal((await call(failing.deps, 'DELETE', `/v1/portal/prescription-files/${FILE}`)).status, 204);
  assert.deepEqual(failing.deleted, [FILE]);

  const locked = harness({ linked: ['rx-1'] });
  assert.equal((await call(locked.deps, 'DELETE', `/v1/portal/prescription-files/${FILE}`)).status, 409);
  assert.equal(locked.audits.length, 0);

  const missing = harness();
  assert.equal((await call(missing.deps, 'DELETE', '/v1/portal/prescription-files/c2a91f0b-8e34-4a17-b6d1-9f0c5a7e2b14')).status, 204);
  assert.equal(missing.audits.length, 0);
});

test('the router puts the usual guards in front of the upload and delete handlers', () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'prescription.router.ts'), 'utf8');
  const guards = "requireCsrf, requireStaff('pharmacy'), requirePharmacyOperationalWrites";
  assert.ok(source.includes(`router.post('/portal/prescription-files/upload-target', ${guards}, createUploadTarget)`));
  assert.ok(source.includes(`router.post('/portal/prescription-files/upload-url', ${guards}, createUploadTarget)`));
  assert.ok(source.includes(`router.delete('/portal/prescription-files/:id', ${guards}, fileHandlers.deleteFile)`));
});
