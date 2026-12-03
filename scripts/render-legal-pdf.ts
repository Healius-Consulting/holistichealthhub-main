/**
 * Renders a markdown legal document (Partner Terms, Privacy Notice) to an A4 PDF
 * in the Holistic Health Hub house style: logo and name header, title, grey
 * version line, bold numbered headings, bordered tables, and a running footer
 * "<footer> – Version <n>, <date>" with "Page N".
 *
 * Usage:
 *   npx tsx scripts/render-legal-pdf.ts <input.md> --footer "Holistic Health Hub – Partner Terms"
 *     [--date "3 December 2026"] [--out output/legal/<name>-<yyyy-mm-dd>.pdf]
 *
 * The markdown may contain {{date}}, replaced by the issue date (default: today,
 * Europe/London). HTML comments are stripped. Supported markdown: one "# " title,
 * a bold line straight after it (the version line), "##"/"###" headings,
 * paragraphs with **bold** runs, numbered list items, and pipe tables.
 * Anything Helvetica (WinAnsi) cannot encode makes the render fail.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { basename, dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFDocument, PDFFont, PDFImage, PDFPage, StandardFonts, rgb, type RGB } from 'pdf-lib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LOGO_MARK = resolve(ROOT, 'public/holistic-health-hub-mark.png');
const BRAND = 'Holistic Health Hub';

// A4 and house style, measured from the Partner Terms PDF of 2 December 2026.
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN_X = 68.4;
const CONTENT_W = PAGE_W - MARGIN_X * 2;
const TOP_Y = PAGE_H - 62;
// Lowest baseline (or table bottom) allowed on a page.
const BOTTOM_Y = 60;
const FOOTER_Y = 34;

const INK = hex('#1b1f23');
const GREY = hex('#5a6470');
const TABLE_HEAD_FILL = hex('#f1f4f7');
const TABLE_BORDER = hex('#c9d1d9');

const BODY = { size: 9.6, leading: 13.6, after: 5.5 };
const HEADING = { size: 11.2, before: 10, after: 5 };
const TITLE = { size: 17 };
const META = { size: 9 };
const TABLE = { size: 8.8, leading: 11.6, padX: 5, padY: 5 };
const FOOTER = { size: 8 };

type Run = { text: string; bold: boolean };
type Block =
  | { kind: 'heading'; text: string }
  | { kind: 'paragraph'; runs: Run[] }
  | { kind: 'table'; header: Run[][]; rows: Run[][][] };
type Doc = { title: string; meta: string; blocks: Block[] };

function hex(value: string): RGB {
  const n = Number.parseInt(value.slice(1), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}

function parseInline(text: string): Run[] {
  const runs: Run[] = [];
  const parts = text.split('**');
  if (parts.length % 2 === 0) throw new Error(`Unbalanced ** in: ${text}`);
  parts.forEach((part, i) => {
    if (part) runs.push({ text: part, bold: i % 2 === 1 });
  });
  return runs;
}

function plain(text: string): string {
  return text.replaceAll('**', '').trim();
}

function splitRow(line: string): string[] {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
}

export function parseMarkdown(source: string): Doc {
  const lines = source.replace(/<!--[\s\S]*?-->/g, '').replace(/\r\n/g, '\n').split('\n');
  let title = '';
  let meta = '';
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: 'paragraph', runs: parseInline(para.join(' ')) });
    para = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) {
      flush();
      continue;
    }
    if (line.startsWith('# ')) {
      flush();
      if (title) throw new Error('More than one "# " title');
      title = line.slice(2).trim();
      continue;
    }
    if (title && !meta && !blocks.length && !para.length && /^\*\*.*\*\*$/.test(line)) {
      meta = plain(line);
      continue;
    }
    const heading = line.match(/^#{2,4}\s+(.*)$/);
    if (heading) {
      flush();
      blocks.push({ kind: 'heading', text: plain(heading[1]) });
      continue;
    }
    if (line.startsWith('|')) {
      flush();
      const tableLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) tableLines.push(lines[i++].trim());
      i--;
      const [head, sep, ...body] = tableLines;
      if (!sep || !/^\|?\s*:?-{3,}/.test(sep)) throw new Error(`Table without separator row: ${head}`);
      const header = splitRow(head).map(parseInline);
      const rows = body.map((r) => splitRow(r).map(parseInline));
      for (const row of rows) {
        if (row.length !== header.length) throw new Error(`Table row has ${row.length} cells, header has ${header.length}`);
      }
      blocks.push({ kind: 'table', header, rows });
      continue;
    }
    if (/^\d+\.\s/.test(line)) {
      // Numbered items (the Schedule) render as their own paragraphs, number kept.
      flush();
      para.push(line);
      flush();
      continue;
    }
    if (/^[-*]\s/.test(line) || line.startsWith('>')) throw new Error(`Unsupported markdown: ${line}`);
    para.push(line);
  }
  flush();
  if (!title) throw new Error('No "# " title found');
  if (!meta) throw new Error('No bold version line after the title');
  return { title, meta, blocks };
}

type Fonts = { regular: PDFFont; bold: PDFFont };
type Word = { text: string; bold: boolean; width: number };
type Line = { words: Word[]; width: number };

function toWords(runs: Run[], fonts: Fonts, size: number, maxWidth: number): Word[][] {
  // Returns words grouped by "glue": pieces with no space between them stay together.
  const words: Word[][] = [];
  let current: Word[] = [];
  for (const run of runs) {
    const font = run.bold ? fonts.bold : fonts.regular;
    const pieces = run.text.split(/(\s+)/);
    for (const piece of pieces) {
      if (!piece) continue;
      if (/^\s+$/.test(piece)) {
        if (current.length) words.push(current);
        current = [];
        continue;
      }
      current.push({ text: piece, bold: run.bold, width: font.widthOfTextAtSize(piece, size) });
    }
  }
  if (current.length) words.push(current);
  // Hard-break anything wider than the line so nothing can overflow.
  return words.flatMap((group) => {
    const width = group.reduce((s, w) => s + w.width, 0);
    if (width <= maxWidth) return [group];
    const out: Word[][] = [];
    for (const w of group) {
      const font = w.bold ? fonts.bold : fonts.regular;
      let chunk = '';
      for (const ch of w.text) {
        if (font.widthOfTextAtSize(chunk + ch, size) > maxWidth && chunk) {
          out.push([{ text: chunk, bold: w.bold, width: font.widthOfTextAtSize(chunk, size) }]);
          chunk = '';
        }
        chunk += ch;
      }
      if (chunk) out.push([{ text: chunk, bold: w.bold, width: font.widthOfTextAtSize(chunk, size) }]);
    }
    return out;
  });
}

function wrap(runs: Run[], fonts: Fonts, size: number, maxWidth: number): Line[] {
  const space = fonts.regular.widthOfTextAtSize(' ', size);
  const lines: Line[] = [];
  let line: Line = { words: [], width: 0 };
  for (const group of toWords(runs, fonts, size, maxWidth)) {
    const groupWidth = group.reduce((s, w) => s + w.width, 0);
    const extra = line.words.length ? space + groupWidth : groupWidth;
    if (line.words.length && line.width + extra > maxWidth) {
      lines.push(line);
      line = { words: [], width: 0 };
    }
    const first = !line.words.length;
    group.forEach((w, i) => line.words.push(i === 0 && !first ? { ...w, text: ` ${w.text}`, width: w.width + space } : w));
    line.width += first ? groupWidth : space + groupWidth;
  }
  if (line.words.length) lines.push(line);
  return lines;
}

class Renderer {
  private page!: PDFPage;
  private y = 0;
  private pageNumber = 0;
  // True at the top of a page or straight after the header: no space before a heading.
  private fresh = true;
  readonly overflows: string[] = [];

  constructor(
    private readonly pdf: PDFDocument,
    private readonly fonts: Fonts,
    private readonly logo: PDFImage,
    private readonly footerText: string,
  ) {}

  newPage() {
    this.page = this.pdf.addPage([PAGE_W, PAGE_H]);
    this.pageNumber += 1;
    this.y = TOP_Y;
    this.fresh = true;
    const { regular } = this.fonts;
    this.page.drawText(this.footerText, { x: MARGIN_X, y: FOOTER_Y, size: FOOTER.size, font: regular, color: GREY });
    const pageLabel = `Page ${this.pageNumber}`;
    this.page.drawText(pageLabel, {
      x: PAGE_W - MARGIN_X - regular.widthOfTextAtSize(pageLabel, FOOTER.size),
      y: FOOTER_Y,
      size: FOOTER.size,
      font: regular,
      color: GREY,
    });
  }

  header(title: string, meta: string) {
    const markH = 30;
    const markW = (this.logo.width / this.logo.height) * markH;
    const markY = TOP_Y - markH + 8;
    this.page.drawImage(this.logo, { x: MARGIN_X, y: markY, width: markW, height: markH });
    this.page.drawText(BRAND, { x: MARGIN_X + markW + 8, y: markY + 9, size: 12.5, font: this.fonts.bold, color: INK });
    this.y = markY - 26;
    for (const line of wrap([{ text: title, bold: true }], this.fonts, TITLE.size, CONTENT_W)) {
      this.drawLine(line, MARGIN_X, this.y, TITLE.size, CONTENT_W, INK);
      this.y -= TITLE.size + 4;
    }
    this.drawLine(wrap([{ text: meta, bold: false }], this.fonts, META.size, CONTENT_W)[0], MARGIN_X, this.y, META.size, CONTENT_W, GREY);
    this.y -= 24;
    this.fresh = true;
  }

  /** Starts a new page unless everything down to `depth` below the current baseline fits. */
  private ensure(depth: number) {
    if (this.y - depth < BOTTOM_Y) this.newPage();
  }

  private drawLine(line: Line, x: number, y: number, size: number, maxWidth: number, color: RGB) {
    if (line.width > maxWidth + 0.01) {
      this.overflows.push(`page ${this.pageNumber}: "${line.words.map((w) => w.text).join('')}"`);
    }
    let cursor = x;
    // Draw consecutive words of the same weight as one string.
    let i = 0;
    while (i < line.words.length) {
      const bold = line.words[i].bold;
      let text = '';
      while (i < line.words.length && line.words[i].bold === bold) text += line.words[i++].text;
      const font = bold ? this.fonts.bold : this.fonts.regular;
      this.page.drawText(text, { x: cursor, y, size, font, color });
      cursor += font.widthOfTextAtSize(text, size);
    }
  }

  heading(text: string) {
    const lines = wrap([{ text, bold: true }], this.fonts, HEADING.size, CONTENT_W);
    // Keep the heading with at least two lines of what follows.
    const before = this.fresh ? 0 : HEADING.before;
    this.ensure(before + lines.length * (HEADING.size + 3) + HEADING.after + BODY.leading);
    if (!this.fresh) this.y -= HEADING.before;
    this.fresh = false;
    for (const line of lines) {
      this.drawLine(line, MARGIN_X, this.y, HEADING.size, CONTENT_W, INK);
      this.y -= HEADING.size + 3;
    }
    this.y -= HEADING.after;
  }

  paragraph(runs: Run[]) {
    this.fresh = false;
    const lines = wrap(runs, this.fonts, BODY.size, CONTENT_W);
    lines.forEach((line, i) => {
      // Avoid a single orphaned first line or widowed last line.
      const remaining = lines.length - i;
      const keep = i === 0 ? Math.min(2, lines.length) : remaining === 2 ? 2 : 1;
      this.ensure(BODY.leading * (keep - 1));
      this.drawLine(line, MARGIN_X, this.y, BODY.size, CONTENT_W, INK);
      this.y -= BODY.leading;
    });
    this.y -= BODY.after;
  }

  table(header: Run[][], rows: Run[][][]) {
    // Column widths follow each column's longest cell, kept between 18% and 55%.
    const natural = header.map((_, c) =>
      Math.max(...[header, ...rows].map((row) => row[c].reduce((s, r) => s + (r.bold ? this.fonts.bold : this.fonts.regular).widthOfTextAtSize(r.text, TABLE.size), 0))),
    );
    const total = natural.reduce((s, w) => s + w, 0);
    let shares = natural.map((w) => Math.min(0.55, Math.max(0.18, w / total)));
    const shareSum = shares.reduce((s, w) => s + w, 0);
    shares = shares.map((s) => s / shareSum);
    const widths = shares.map((s) => s * CONTENT_W);

    const layoutRow = (cells: Run[][], bold: boolean) => {
      const wrapped = cells.map((cell, c) =>
        wrap(bold ? cell.map((r) => ({ ...r, bold: true })) : cell, this.fonts, TABLE.size, widths[c] - TABLE.padX * 2),
      );
      const height = Math.max(...wrapped.map((l) => l.length)) * TABLE.leading + TABLE.padY * 2;
      return { wrapped, height };
    };
    const drawRow = (row: ReturnType<typeof layoutRow>, fill?: RGB) => {
      const top = this.y;
      let x = MARGIN_X;
      row.wrapped.forEach((lines, c) => {
        this.page.drawRectangle({
          x,
          y: top - row.height,
          width: widths[c],
          height: row.height,
          color: fill,
          borderColor: TABLE_BORDER,
          borderWidth: 0.5,
        });
        let lineY = top - TABLE.padY - TABLE.size;
        for (const line of lines) {
          this.drawLine(line, x + TABLE.padX, lineY, TABLE.size, widths[c] - TABLE.padX * 2, INK);
          lineY -= TABLE.leading;
        }
        x += widths[c];
      });
      this.y = top - row.height;
    };

    const head = layoutRow(header, true);
    const body = rows.map((r) => layoutRow(r, false));
    if (!this.fresh) this.y -= 4;
    this.fresh = false;
    this.ensure(head.height + (body[0]?.height ?? 0));
    drawRow(head, TABLE_HEAD_FILL);
    for (const row of body) {
      if (this.y - row.height < BOTTOM_Y) {
        this.newPage();
        drawRow(head, TABLE_HEAD_FILL);
      }
      drawRow(row);
    }
    // The next baseline sits one line below the table's bottom border.
    this.y -= BODY.leading + 2;
  }
}

function londonDate(date: Date) {
  const long = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'long', year: 'numeric' }).format(date);
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', day: '2-digit', month: '2-digit', year: 'numeric' }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return { long, iso: `${get('year')}-${get('month')}-${get('day')}` };
}

function isoFromLong(long: string) {
  const parsed = new Date(`${long} 12:00 UTC`);
  if (Number.isNaN(parsed.getTime())) throw new Error(`Cannot read --date "${long}"; use e.g. "3 December 2026"`);
  return londonDate(parsed).iso;
}

export async function renderLegalPdf(options: { input: string; footer: string; date?: string; out?: string }) {
  const today = londonDate(new Date());
  const dateLong = options.date ?? today.long;
  const dateIso = options.date ? isoFromLong(options.date) : today.iso;
  const source = readFileSync(options.input, 'utf8').replaceAll('{{date}}', dateLong);
  const doc = parseMarkdown(source);
  const version = doc.meta.match(/Version\s+([\d.]+)/)?.[1];
  if (!version) throw new Error(`No "Version n" in the version line: ${doc.meta}`);

  const pdf = await PDFDocument.create();
  const fonts = { regular: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold) };
  const logo = await pdf.embedPng(readFileSync(LOGO_MARK));
  pdf.setTitle(doc.title);
  pdf.setAuthor('Fit-Pharma Ltd');
  pdf.setSubject(`Version ${version}, ${dateLong}`);
  pdf.setCreator(BRAND);
  pdf.setProducer('scripts/render-legal-pdf.ts (pdf-lib)');
  pdf.setLanguage('en-GB');

  const renderer = new Renderer(pdf, fonts, logo, `${options.footer} – Version ${version}, ${dateLong}`);
  renderer.newPage();
  renderer.header(doc.title, doc.meta);
  for (const block of doc.blocks) {
    if (block.kind === 'heading') renderer.heading(block.text);
    else if (block.kind === 'paragraph') renderer.paragraph(block.runs);
    else renderer.table(block.header, block.rows);
  }
  if (renderer.overflows.length) throw new Error(`Text overflows the line:\n${renderer.overflows.join('\n')}`);

  const out =
    options.out ?? resolve(ROOT, 'output/legal', `${basename(options.input, extname(options.input))}-${dateIso}.pdf`);
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, await pdf.save());
  return { out, pages: pdf.getPageCount(), date: dateLong };
}

function arg(args: string[], name: string) {
  const i = args.indexOf(name);
  if (i === -1) return undefined;
  const value = args[i + 1];
  if (!value || value.startsWith('--')) throw new Error(`${name} needs a value`);
  args.splice(i, 2);
  return value;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const footer = arg(args, '--footer');
  const date = arg(args, '--date');
  const out = arg(args, '--out');
  const [input] = args;
  if (!input || !footer || args.length !== 1) {
    console.error('Usage: tsx scripts/render-legal-pdf.ts <input.md> --footer "<label>" [--date "3 December 2026"] [--out file.pdf]');
    process.exit(1);
  }
  const result = await renderLegalPdf({ input: resolve(input), footer, date, out: out && resolve(out) });
  console.log(`Wrote ${result.out} (${result.pages} page${result.pages === 1 ? "" : "s"}, ${result.date})`);
}
