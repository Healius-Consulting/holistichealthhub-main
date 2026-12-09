#!/usr/bin/env node
/**
 * Turns Curaleaf's product list spreadsheet (SKU, Product Name, Pack Size, Status) into
 * packages/domain/curaleaf-product-list.js. Discontinued rows are left out.
 *
 *   node scripts/import-curaleaf-product-list.mjs "<path to FULL PRODUCT LIST.xlsx>" 2026-12-09
 *
 * Reads the .xlsx with Node's own zlib: no spreadsheet dependency. Rerun when Curaleaf
 * sends a new list; anything it can't classify is printed for review.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { inflateRawSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const [, , input, receivedAt] = process.argv;
if (!input || !/^\d{4}-\d{2}-\d{2}$/.test(receivedAt ?? '')) {
  console.error('Usage: node scripts/import-curaleaf-product-list.mjs <file.xlsx> <YYYY-MM-DD received>');
  process.exit(1);
}

function unzip(buffer) {
  const files = new Map();
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('Not an .xlsx file.');
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  for (let i = 0; i < count; i += 1) {
    const method = buffer.readUInt16LE(offset + 10);
    const size = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const local = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength);
    const dataStart = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const data = buffer.subarray(dataStart, dataStart + size);
    files.set(name, method === 8 ? inflateRawSync(data) : data);
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

const decode = text => text
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
  .replace(/&amp;/g, '&');

function readSheet(files) {
  const shared = [];
  const sharedXml = files.get('xl/sharedStrings.xml')?.toString('utf8') ?? '';
  for (const item of sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    shared.push(decode([...item[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(match => match[1]).join('')));
  }
  const sheet = files.get('xl/worksheets/sheet1.xml')?.toString('utf8');
  if (!sheet) throw new Error('The workbook has no first sheet.');
  const rows = [];
  for (const row of sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells = [];
    for (const cell of row[1].matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const column = [...cell[1]].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0) - 1;
      const type = /t="(\w+)"/.exec(cell[2])?.[1];
      const body = cell[3] ?? '';
      const value = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      cells[column] = type === 's' ? shared[Number(value)] ?? ''
        : type === 'inlineStr' ? decode([...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map(match => match[1]).join(''))
          : decode(value ?? '');
    }
    rows.push(Array.from(cells, cell => (cell ?? '').trim()));
  }
  return rows;
}

function classify(name, packText) {
  const mass = /^(\d+(?:\.\d+)?)\s*(g|ml)$/i.exec(packText);
  if (mass) {
    const unit = mass[2].toLowerCase();
    const form = unit === 'ml'
      ? (/spray/i.test(name) ? 'ORAL_SPRAY' : 'OIL')
      : (/ointment/i.test(name) ? 'OINTMENT' : 'FLOS');
    return { packSize: Number(mass[1]), unit, form };
  }
  const count = /^(\d+(?:\.\d+)?)$/.exec(packText);
  if (!count) return null;
  const packSize = Number(count[1]);
  const form = /device/i.test(name) ? 'DEVICE'
    : /vape|cartridge|\bcart\b/i.test(name) ? 'VAPE_CARTRIDGE'
      : /capsule/i.test(name) ? 'CAPSULE'
        : /pastille/i.test(name) ? 'PASTILLE'
          : /lozenge/i.test(name) ? 'LOZENGE'
            : /suppositor|pessar/i.test(name) ? 'PESSARY_SUPPOSITORY'
              : null;
  return form ? { packSize, unit: 'count', form } : null;
}

const rows = readSheet(unzip(readFileSync(input)));
const header = rows.shift()?.map(cell => cell.toLowerCase()) ?? [];
const column = label => header.indexOf(label);
const [skuAt, nameAt, packAt, statusAt] = ['sku', 'product name', 'pack size', 'status'].map(column);
if ([skuAt, nameAt, packAt, statusAt].some(index => index < 0)) {
  throw new Error(`Expected SKU, Product Name, Pack Size and Status columns; found ${header.join(', ')}.`);
}

const products = [];
const unclassified = [];
let discontinued = 0;
for (const row of rows) {
  const sku = row[skuAt];
  const name = row[nameAt].replace(/\s+/g, ' ');
  const status = row[statusAt].toUpperCase();
  if (!sku || !name) continue;
  if (status === 'DISCONTINUED') { discontinued += 1; continue; }
  const pack = classify(name, row[packAt]);
  if (!pack) { unclassified.push(`${sku}  ${row[packAt]}  ${name}`); continue; }
  products.push({ sku, name, ...pack, status });
}
products.sort((a, b) => a.name.localeCompare(b.name) || a.sku.localeCompare(b.sku));

const target = path.join(path.dirname(fileURLToPath(import.meta.url)), '../packages/domain/curaleaf-product-list.js');
const lines = products.map(product => `    ${JSON.stringify(product)},`);
writeFileSync(target, `// Generated by scripts/import-curaleaf-product-list.mjs from Curaleaf's product list. Do not edit by hand.
// Discontinued products are left out. Curaleaf's list has no prices: those come from the live API.
export const CURALEAF_PRODUCT_LIST = {
  receivedAt: ${JSON.stringify(receivedAt)},
  products: [
${lines.join('\n')}
  ],
};
`);

console.log(`Wrote ${products.length} products (${discontinued} discontinued left out) to ${path.relative(process.cwd(), target)}.`);
if (unclassified.length) {
  console.log(`\n${unclassified.length} rows could not be classified and were left out:`);
  for (const line of unclassified) console.log(`  ${line}`);
}
