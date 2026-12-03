import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { curaleafPrescriptionFilename } from './curaleaf-prescription-filename.js';

const FILE_ID = '6410ed3a-0a47-4b1a-94e1-c64a15e0db34';

test('a copy sent to Curaleaf is named from its file id and content type only', () => {
  assert.equal(curaleafPrescriptionFilename(FILE_ID, 'application/pdf'), `prescription-${FILE_ID}.pdf`);
  assert.equal(curaleafPrescriptionFilename(FILE_ID, 'image/jpeg'), `prescription-${FILE_ID}.jpg`);
  assert.equal(curaleafPrescriptionFilename(FILE_ID, 'image/png'), `prescription-${FILE_ID}.png`);
  assert.equal(curaleafPrescriptionFilename(FILE_ID, 'IMAGE/PNG; charset=binary'), `prescription-${FILE_ID}.png`);
  assert.equal(curaleafPrescriptionFilename(FILE_ID, 'application/octet-stream'), `prescription-${FILE_ID}.bin`);
  assert.equal(curaleafPrescriptionFilename(FILE_ID, null), `prescription-${FILE_ID}.bin`);
});

test('the Curaleaf service never sends the uploader’s own filename', () => {
  const service = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'curaleaf.service.ts'), 'utf8');
  assert.doesNotMatch(service, /originalFilename/, 'the original filename can name the patient');
  const sends = [...service.matchAll(/curaleafPrescriptionFilename\(fileId, contentType\)/g)];
  assert.equal(sends.length, 2, 'both the barcode scan and the copy upload use the neutral name');
});
