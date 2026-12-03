import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { describe, it } from 'node:test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import {
  CBPM_BLANKS,
  CBPM_CAP,
  CBPM_CELLS,
  CBPM_OPENING_BASELINE,
  CBPM_SCRIPT_CAP,
  CBPM_UNDERLINE_TOP,
  CBPM_VALUE_COLUMN,
  fillCbpmDeclaration,
  layoutCbpmDeclaration,
  type CbpmDeclarationInput,
} from './fill-cbpm-declaration.js';

type Drawn = { text: string; x: number; y: number; size: number; font: string };

/** Every string drawn on the page with its font, size and position, read back from the content streams. */
async function drawnText(pdf: Buffer): Promise<Drawn[]> {
  const document = await PDFDocument.load(pdf);
  const page = document.getPages()[0]!;
  const contents = page.node.Contents();
  const streams = contents && 'asArray' in contents ? (contents as unknown as { asArray(): unknown[] }).asArray() : [contents];
  const drawn: Drawn[] = [];
  for (const ref of streams) {
    const stream = document.context.lookup(ref as never) as unknown as { getContents(): Uint8Array; dict: { toString(): string } };
    let bytes = Buffer.from(stream.getContents());
    if (/FlateDecode/.test(stream.dict.toString())) bytes = inflateSync(bytes);
    const source = bytes.toString('latin1');
    for (const match of source.matchAll(/\/(\S+) ([\d.]+) Tf[\s\S]*?1 0 0 1 ([\d.-]+) ([\d.-]+) Tm\s*<([0-9A-Fa-f]+)> Tj/g)) {
      drawn.push({
        font: match[1]!,
        size: Number(match[2]),
        x: Number(match[3]),
        y: Number(match[4]),
        // WinAnsi: 0x85 is the ellipsis, 0x96 and 0x97 the dashes.
        text: Buffer.from(match[5]!, 'hex').toString('latin1').replace(/\x85/g, '\u2026').replace(/\x96/g, '\u2013').replace(/\x97/g, '\u2014'),
      });
    }
  }
  return drawn;
}

async function measures() {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const script = await pdf.embedFont(StandardFonts.TimesRomanItalic);
  return {
    regular: (text: string, size: number) => regular.widthOfTextAtSize(text, size),
    script: (text: string, size: number) => script.widthOfTextAtSize(text, size),
  };
}

const input: CbpmDeclarationInput = {
  signerName: 'Amina Khan',
  registeredCompanyName: 'Eastwood Health Ltd',
  signerPosition: 'Superintendent Pharmacist',
  declaredAt: new Date('2026-12-03T10:00:00.000Z'),
};

const long: CbpmDeclarationInput = {
  signerName: 'Dr Alexandra Catherine Montgomery-Fitzwilliam Hargreaves-Smythe of Headingley',
  registeredCompanyName: 'Eastwood Health Community Pharmacy and Wellbeing Holdings (Northern) Limited',
  signerPosition: 'Superintendent Pharmacist and Responsible Pharmacist, Controlled Drugs Officer',
  declaredAt: new Date('2026-12-03T23:30:00.000Z'),
};

/** Helvetica's and Times Italic's descent below the baseline, as a share of the size. */
const DESCENT = { regular: 0.21, script: 0.22 };

async function assertInside(drawn: Drawn[]) {
  const m = await measures();
  const isScript = (each: Drawn) => /Times-Italic/.test(each.font);
  const width = (each: Drawn) => (isScript(each) ? m.script : m.regular)(each.text, each.size);

  const opening = drawn.filter(each => Math.abs(each.y - CBPM_OPENING_BASELINE) < 0.01);
  assert.equal(opening.length, 2, 'two answers on the opening line');
  for (const [each, blank] of [[opening[0]!, CBPM_BLANKS.signerName], [opening[1]!, CBPM_BLANKS.registeredCompanyName]] as const) {
    assert.ok(each.x >= blank.left && each.x + width(each) <= blank.right, `"${each.text}" stays within its underline (x ${blank.left} to ${blank.right})`);
    assert.ok(each.y > CBPM_UNDERLINE_TOP, `"${each.text}" sits on the underline, not through it`);
    assert.ok(each.y + each.size * CBPM_CAP < 512.49 + 8.5, `"${each.text}" stays on its line`);
    assert.ok(each.size <= 8.5 && each.size >= 6, `"${each.text}" is between 6 and 8.5pt`);
  }

  const cells = drawn.filter(each => each.x >= CBPM_VALUE_COLUMN.left && each.y < 290);
  assert.equal(cells.length, 4, 'four answers in the signature table');
  for (const each of cells) {
    const cell = Object.values(CBPM_CELLS).find(row => each.y > row.bottom && each.y < row.top);
    assert.ok(cell, `"${each.text}" is in a table row`);
    const cap = isScript(each) ? CBPM_SCRIPT_CAP : CBPM_CAP;
    const descent = isScript(each) ? DESCENT.script : DESCENT.regular;
    assert.ok(each.y + each.size * cap <= cell.top - 1, `"${each.text}" is clear of the row's top rule`);
    assert.ok(each.y - each.size * descent >= cell.bottom + 1, `"${each.text}" is clear of the row's bottom rule`);
    assert.ok(each.x > CBPM_VALUE_COLUMN.left && each.x + width(each) <= CBPM_VALUE_COLUMN.right - 1, `"${each.text}" fits the answer column`);
  }
}

describe('fillCbpmDeclaration', () => {
  it('writes all six answers onto the ROK0337 template, inside their blanks and cells', async () => {
    const pdf = await fillCbpmDeclaration(input);
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    const document = await PDFDocument.load(pdf);
    assert.equal(document.getPageCount(), 1);
    const drawn = await drawnText(pdf);
    const texts = drawn.map(each => each.text);
    assert.equal(texts.filter(text => text === 'Amina Khan').length, 3, 'name on the opening line, as the signature, and in the Name row');
    assert.ok(texts.includes('Eastwood Health Ltd'));
    assert.ok(texts.includes('Superintendent Pharmacist'));
    assert.ok(texts.includes('3 December 2026'));
    const signature = drawn.find(each => /Times-Italic/.test(each.font));
    assert.equal(signature?.text, 'Amina Khan');
    assert.equal(signature?.size, 16, 'the account form\'s script signature: Times Italic 16pt');
    await assertInside(drawn);
  });

  it('shrinks then shortens long answers, keeping them inside', async () => {
    const drawn = await drawnText(await fillCbpmDeclaration(long));
    await assertInside(drawn);
    const opening = drawn.filter(each => Math.abs(each.y - CBPM_OPENING_BASELINE) < 0.01);
    assert.ok(opening.every(each => each.size === 6 && each.text.endsWith('…')), 'too long at 6pt: shortened with an ellipsis');
    // The date is the declaration's London date, not UTC's.
    assert.ok(drawn.some(each => each.text === '3 December 2026'));
  });
});

describe('layoutCbpmDeclaration', () => {
  it('puts each answer where the template leaves room for it', async () => {
    const texts = layoutCbpmDeclaration(input, await measures());
    assert.deepEqual(texts.map(each => each.key), ['openingName', 'openingCompany', 'signature', 'name', 'position', 'date']);
    const by = Object.fromEntries(texts.map(each => [each.key, each]));
    assert.equal(by.openingName?.text, 'Amina Khan');
    assert.equal(by.openingCompany?.text, 'Eastwood Health Ltd');
    assert.equal(by.name?.y, CBPM_CELLS.name.labelBaseline, 'Name sits on its label\'s baseline');
    assert.equal(by.position?.y, CBPM_CELLS.position.labelBaseline);
    assert.equal(by.date?.y, CBPM_CELLS.date.labelBaseline);
    assert.equal(by.signature?.font, 'script');
  });

  it('shrinks a name a little too long for the blank before shortening it', async () => {
    const m = await measures();
    const name = 'Alexandra Montgomery-Smythe';
    assert.ok(m.regular(name, 8.5) > CBPM_BLANKS.signerName.right - CBPM_BLANKS.signerName.left - 2, 'the name is too wide at 8.5pt');
    const opening = layoutCbpmDeclaration({ ...input, signerName: name }, m).find(each => each.key === 'openingName')!;
    assert.equal(opening.text, name, 'kept whole');
    assert.ok(opening.size < 8.5 && opening.size >= 6);
  });
});
