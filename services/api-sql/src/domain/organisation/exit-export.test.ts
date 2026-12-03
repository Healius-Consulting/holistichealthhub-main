import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SAMPLE_EXIT_DATA } from '../../testing/exit-fixtures.js';
import { exitCsvFiles, exitFileName, exitReadme } from './exit-export.js';

const rows = (csv: string) => csv.split('\r\n').filter(Boolean);

describe('the exit export files', () => {
  it('names each prescription copy by its id, never by the upload name', () => {
    assert.equal(exitFileName(SAMPLE_EXIT_DATA.files[0]!), 'prescription-copies/f-1.pdf');
    assert.equal(exitFileName({ id: 'f-2', contentType: 'application/octet-stream', originalFilename: 'scan.TIFF' }), 'prescription-copies/f-2.tiff');
    assert.equal(exitFileName({ id: 'f-3', contentType: 'application/octet-stream', originalFilename: 'no-extension' }), 'prescription-copies/f-3');
  });

  it('writes one CSV per record type, a header and one row each', () => {
    const files = exitCsvFiles(SAMPLE_EXIT_DATA);
    assert.deepEqual(files.map(file => file.name), ['patients.csv', 'prescriptions.csv', 'prescription-copies.csv', 'orders.csv', 'order-lines.csv', 'payments.csv', 'refunds.csv', 'dispenses.csv']);
    for (const file of files) assert.equal(rows(file.csv).length, 2, file.name);
  });

  it('gives amounts in pounds, times in UK time and links copies to their prescriptions', () => {
    const byName = Object.fromEntries(exitCsvFiles(SAMPLE_EXIT_DATA).map(file => [file.name, file.csv]));
    assert.match(byName['orders.csv']!, /123\.45/);
    assert.match(byName['payments.csv']!, /123\.45/);
    assert.match(byName['refunds.csv']!, /3\.45/);
    // 09:00 UTC in June is 10:00 in London.
    assert.match(byName['orders.csv']!, /03\/06\/2026, 10:00/);
    assert.match(byName['prescriptions.csv']!, /prescription-copies\/f-1\.pdf/);
    assert.match(byName['prescriptions.csv']!, /Dr A Jones/);
    assert.match(byName['dispenses.csv']!, /HHH-1001/);
  });

  it('cannot carry a spreadsheet formula out of a patient field', () => {
    const data = { ...SAMPLE_EXIT_DATA, patients: [{ ...SAMPLE_EXIT_DATA.patients[0]!, firstName: '=HYPERLINK("http://x")' }] };
    const csv = exitCsvFiles(data).find(file => file.name === 'patients.csv')!.csv;
    assert.doesNotMatch(csv, /(^|,)"?=HYPERLINK/m);
  });

  it('explains itself in a README, with the deletion date and any missing copies', () => {
    const readme = exitReadme({
      pharmacyName: 'Primary Branch', gphcNumber: '1123456', generatedAt: new Date('2026-12-03T10:00:00Z'),
      recordsDueAt: '2027-02-01T10:00:00Z', counts: { 'patients.csv': 1, 'orders.csv': 2 }, missingCopies: 1,
    });
    assert.match(readme, /Primary Branch \(GPhC 1123456\)/);
    assert.match(readme, /1 February 2027/);
    assert.match(readme, /patients\.csv: 1 row\r\n/);
    assert.match(readme, /orders\.csv: 2 rows/);
    assert.match(readme, /1 prescription copy was listed but could not be read/);
  });
});
