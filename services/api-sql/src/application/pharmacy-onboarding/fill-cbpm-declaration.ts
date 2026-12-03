import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { londonLongDate } from '../../domain/pharmacy-onboarding/request.js';
import { clean, fit, type Measure } from './fill-curaleaf-form.js';

/**
 * Curaleaf's Customer CBPM Order Declaration (ROK0337 revision 2) has no fillable fields.
 * Answers are drawn into the measured blanks and table cells of
 * `assets/onboarding/curaleaf-cbpm-declaration-rok0337-r2.pdf`. The positions were read
 * with pdfjs-dist from the template's own text and line drawing.
 * Coordinates are PDF points, origin at the bottom left (the page is A4, 595.3 x 841.9).
 */
const TEMPLATE_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../../assets/onboarding/curaleaf-cbpm-declaration-rok0337-r2.pdf',
);

const INK = rgb(0.12, 0.16, 0.15);
/** Helvetica's capital height and Times Italic's, as a share of the font size. */
export const CBPM_CAP = 0.718;
export const CBPM_SCRIPT_CAP = 0.662;

/**
 * "I, ______, acting on behalf of ______ (Customer Name), hereby declare the following:"
 * The printed line's baseline is 512.49; each underline is a run of underscores whose
 * ink sits from 512.0 to 512.6. The answer is written on the underline, its baseline
 * just above the ink, at the line's own 8.5pt, and made smaller when it is long.
 */
export const CBPM_OPENING_BASELINE = 514;
export const CBPM_UNDERLINE_TOP = 512.6;
export const CBPM_BLANKS = {
  signerName: { left: 78.06, right: 189.97 },
  registeredCompanyName: { left: 264.43, right: 376.34 },
} as const;
const BLANK_SIZE = 8.5;
const BLANK_MIN_SIZE = 6;
const BLANK_INSET = 1;

/**
 * The signature table: labels in x 72.3 to 209.4, answers in x 209.4 to 415.0.
 * Row rules at y 283.4, 257.8, 232.1, 206.5 and 180.8; labels sit 5.5pt in from the left rule.
 */
export const CBPM_VALUE_COLUMN = { left: 209.4, right: 415 };
export const CBPM_CELLS = {
  signature: { bottom: 257.8, top: 283.4, labelBaseline: 273.5 },
  name: { bottom: 232.1, top: 257.8, labelBaseline: 247.9 },
  position: { bottom: 206.5, top: 232.1, labelBaseline: 222.2 },
  date: { bottom: 180.8, top: 206.5, labelBaseline: 196.6 },
} as const;
const CELL_INSET = 5.5;
const CELL_SIZE = 10;
const CELL_MIN_SIZE = 7;
/** The script signature of the account form: Times Roman Italic at 16pt. */
const SCRIPT_SIZE = 16;
const SCRIPT_MIN_SIZE = 11;

export type CbpmDeclarationInput = {
  /** The pharmacist / contact who signs the account form (pharmacistName). */
  signerName: string;
  registeredCompanyName: string;
  signerPosition: string;
  declaredAt: Date;
};

export type CbpmFieldKey = 'openingName' | 'openingCompany' | 'signature' | 'name' | 'position' | 'date';
export type CbpmPlacedText = { key: CbpmFieldKey; text: string; x: number; y: number; size: number; font: 'regular' | 'script' };

/**
 * The text at the largest size from `maxSize` down to `minSize` (half a point at a time)
 * that fits `maxWidth`; still too long at the floor, it is shortened with an ellipsis,
 * as the account form shortens a long answer.
 */
export function shrinkToFit(text: string, measure: Measure, maxSize: number, minSize: number, maxWidth: number) {
  const value = clean(text);
  for (let size = maxSize; size >= minSize; size -= 0.5) {
    if (measure(value, size) <= maxWidth) return { text: value, size };
  }
  return { text: fit(value, measure, minSize, maxWidth), size: minSize };
}

/** Where each answer goes. Kept apart from drawing so the placements can be tested. */
export function layoutCbpmDeclaration(
  input: CbpmDeclarationInput,
  measure: { regular: Measure; script: Measure },
): CbpmPlacedText[] {
  const texts: CbpmPlacedText[] = [];

  const blank = (key: CbpmFieldKey, value: string, area: { left: number; right: number }) => {
    const width = area.right - area.left - BLANK_INSET * 2;
    const fitted = shrinkToFit(value, measure.regular, BLANK_SIZE, BLANK_MIN_SIZE, width);
    const used = measure.regular(fitted.text, fitted.size);
    // Centred on the underline, as a hand-filled blank would be.
    texts.push({ key, text: fitted.text, x: area.left + BLANK_INSET + (width - used) / 2, y: CBPM_OPENING_BASELINE, size: fitted.size, font: 'regular' });
  };
  blank('openingName', input.signerName, CBPM_BLANKS.signerName);
  blank('openingCompany', input.registeredCompanyName, CBPM_BLANKS.registeredCompanyName);

  const left = CBPM_VALUE_COLUMN.left + CELL_INSET;
  const width = CBPM_VALUE_COLUMN.right - CELL_INSET - left;

  const signature = CBPM_CELLS.signature;
  const signed = shrinkToFit(input.signerName, measure.script, SCRIPT_SIZE, SCRIPT_MIN_SIZE, width);
  // The script is taller than the label, so it is centred on the cell by its capitals.
  const signatureBaseline = (signature.top + signature.bottom) / 2 - (signed.size * CBPM_SCRIPT_CAP) / 2;
  texts.push({ key: 'signature', text: signed.text, x: left, y: signatureBaseline, size: signed.size, font: 'script' });

  // Name, Position and Date sit on their labels' baselines.
  const row = (key: CbpmFieldKey, value: string, cell: { labelBaseline: number }) => {
    const fitted = shrinkToFit(value, measure.regular, CELL_SIZE, CELL_MIN_SIZE, width);
    texts.push({ key, text: fitted.text, x: left, y: cell.labelBaseline, size: fitted.size, font: 'regular' });
  };
  row('name', input.signerName, CBPM_CELLS.name);
  row('position', input.signerPosition, CBPM_CELLS.position);
  row('date', londonLongDate(input.declaredAt), CBPM_CELLS.date);
  return texts;
}

export async function fillCbpmDeclaration(input: CbpmDeclarationInput) {
  const pdf = await PDFDocument.load(readFileSync(TEMPLATE_PATH));
  const page = pdf.getPages()[0];
  if (!page) throw new Error('The CBPM declaration template has no page.');
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const script = await pdf.embedFont(StandardFonts.TimesRomanItalic);
  const texts = layoutCbpmDeclaration(input, {
    regular: (text, size) => font.widthOfTextAtSize(text, size),
    script: (text, size) => script.widthOfTextAtSize(text, size),
  });
  for (const text of texts) {
    page.drawText(text.text, { x: text.x, y: text.y, size: text.size, font: text.font === 'script' ? script : font, color: INK });
  }
  return Buffer.from(await pdf.save());
}
