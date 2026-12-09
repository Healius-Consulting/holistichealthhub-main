/**
 * Curaleaf names carry the strength inside the product name, written a dozen ways
 * ("27% THC <1% CBD", "THC 30% CBD <1%", "30%THC<1%CBD", "20mg/ml THC 10mg/ml CBD",
 * "THC 200mg CBD 200mg per 0.5g"). This reads it out into three things a pharmacist
 * can scan: the name, the strength in one house style, and the pack size.
 *
 * Nothing is guessed. A name whose strength is only a code ("SOMAI T10:C10 FS oil")
 * has no unit to read, so its strength is null and the name is left as Curaleaf wrote it.
 */

const CANNABINOID = String.raw`(?<![A-Za-z])(THC|CBD|CBG|CBN)(?![A-Za-z])`;
// "27%", "<1%", "15-18%", "850mg/g", "800MG/ML", "2mg/0.1ml", "10mg", "≤10mg/g".
const AMOUNT = String.raw`((?:[<≤>]\s*)?\d+(?:\.\d+)?(?:\s*-\s*\d+(?:\.\d+)?)?\s*(?:%|mg(?:\s*\/\s*(?:\d*\.?\d+\s*)?(?:ml|g)(?![A-Za-z]))?(?![A-Za-z/])))`;
const AMOUNT_FIRST = new RegExp(`${AMOUNT}\\s*${CANNABINOID}`, 'gi');
const CANNABINOID_FIRST = new RegExp(`${CANNABINOID}\\s*:?\\s*${AMOUNT}`, 'gi');
const PER_AMOUNT = /\bper\s+(\d*\.?\d+)\s*(g|ml)\b/i;
// A pack amount written into the name: "(10g)", "10g", "1ml", "30ML", "(1.2g)".
const PACK_AMOUNT = /(?<![\w/.])\(?(\d+(?:\.\d+)?)\s*(g|ml)\)?(?![\w/])/gi;

const ORDER = ['THC', 'CBD', 'CBG', 'CBN'];

const COUNT_NOUNS = {
  VAPE_CARTRIDGE: ['cartridge', 'cartridges'],
  DEVICE: ['device', 'devices'],
  CAPSULE: ['capsule', 'capsules'],
  PASTILLE: ['pastille', 'pastilles'],
  LOZENGE: ['lozenge', 'lozenges'],
  PESSARY_SUPPOSITORY: ['suppository', 'suppositories'],
  PRE_ROLL: ['pre-roll', 'pre-rolls'],
};

function formatNumber(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return '';
  return String(Math.round(number * 1000) / 1000);
}

function formatAmount(raw) {
  return raw
    .replace(/\s+/g, '')
    .replace(/≤/g, '<')
    .replace(/mg/gi, 'mg')
    .replace(/\/ml/gi, '/ml')
    .replace(/\/g/gi, '/g')
    .replace(/(\d)ml\b/gi, '$1ml');
}

function collect(pattern, text, amountFirst, found, spans) {
  pattern.lastIndex = 0;
  let match;
  while ((match = pattern.exec(text))) {
    const cannabinoid = (amountFirst ? match[2] : match[1]).toUpperCase();
    const amount = formatAmount(amountFirst ? match[1] : match[2]);
    if (!found.some(entry => entry.cannabinoid === cannabinoid)) found.push({ cannabinoid, amount });
    spans.push([match.index, match.index + match[0].length]);
  }
}

const GAP = '\u0000';

function blankSpans(text, spans, filler) {
  let out = text;
  for (const [start, end] of [...spans].sort((a, b) => b[0] - a[0])) {
    // The default keeps every later index valid: the blank is as long as what it replaces.
    out = `${out.slice(0, start)}${filler ?? ' '.repeat(end - start)}${out.slice(end)}`;
  }
  return out;
}

/** Take out the strength, and the comma, slash or dash that only introduced it. */
function removeSpans(text, spans) {
  return blankSpans(text, spans, GAP)
    .replace(new RegExp(`(?:\\s+[–-]|[,;/])?\\s*${GAP}`, 'g'), ' ');
}

function tidyName(text) {
  let out = text;
  for (let pass = 0; pass < 3; pass += 1) {
    out = out
      // Separators orphaned by a removed strength: " , " or " / " between words.
      .replace(/\s+[,/;](?=\s|$)/g, ' ')
      .replace(/\(\s*\)|\[\s*\]/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .replace(/^[\s,;:/|–-]+|[\s,;:/|–.-]+$/g, '');
  }
  // A closing bracket with no opening one (Curaleaf's "Orange 24kg)").
  if ((out.match(/\(/g) ?? []).length < (out.match(/\)/g) ?? []).length) out = out.replace(/\)\s*$/, '').trim();
  return out;
}

export function readCuraleafStrength(name) {
  const text = typeof name === 'string' ? name : '';
  // The style is set by whichever whole pair comes first: "27% THC" or "THC 27%". Single
  // tokens mislead ("THC25:CBD50, 25mg/ml THC : 50mg/ml CBD" starts with a code).
  AMOUNT_FIRST.lastIndex = 0;
  CANNABINOID_FIRST.lastIndex = 0;
  const firstAmountPair = AMOUNT_FIRST.exec(text);
  const firstCannabinoidPair = CANNABINOID_FIRST.exec(text);
  const found = [];
  const spans = [];
  if (firstAmountPair || firstCannabinoidPair) {
    const amountFirst = Boolean(firstAmountPair)
      && (!firstCannabinoidPair || firstAmountPair.index < firstCannabinoidPair.index);
    collect(amountFirst ? AMOUNT_FIRST : CANNABINOID_FIRST, text, amountFirst, found, spans);
    // A name can switch style part-way ("THC 29% <1%CBD"): read what is left the other way.
    const rest = blankSpans(text, spans);
    const restSpans = [];
    collect(amountFirst ? CANNABINOID_FIRST : AMOUNT_FIRST, rest, !amountFirst, found, restSpans);
    spans.push(...restSpans);
  }
  if (!found.length) return { strength: null, spans: [] };
  found.sort((a, b) => ORDER.indexOf(a.cannabinoid) - ORDER.indexOf(b.cannabinoid));
  let strength = found.map(entry => `${entry.cannabinoid} ${entry.amount}`).join(' · ');
  const per = PER_AMOUNT.exec(text);
  if (per) {
    strength += ` per ${formatNumber(per[1])}${per[2].toLowerCase()}`;
    spans.push([per.index, per.index + per[0].length]);
  }
  return { strength, spans };
}

export function formatPackSize(packSize, unit, form) {
  const size = Number(packSize);
  if (!Number.isFinite(size) || size <= 0) return null;
  const amount = formatNumber(size);
  const cleanUnit = typeof unit === 'string' ? unit.trim().toLowerCase() : '';
  if (cleanUnit === 'g' || cleanUnit === 'ml' || cleanUnit === 'mg') return `${amount} ${cleanUnit}`;
  const nouns = COUNT_NOUNS[typeof form === 'string' ? form.toUpperCase() : ''] ?? ['unit', 'units'];
  return `${amount} ${size === 1 ? nouns[0] : nouns[1]}`;
}

/**
 * `{ name, strength, pack, curaleafName }` for one Curaleaf medicine. `pack` is null
 * when no pack size is known; `strength` is null when the name has none to read.
 */
export function describeMedicine(curaleafName, pack = {}) {
  const original = typeof curaleafName === 'string' ? curaleafName.trim() : '';
  const { strength, spans } = readCuraleafStrength(original);
  let remaining = removeSpans(original, spans);
  let fill = null;
  remaining = remaining.replace(PACK_AMOUNT, (_match, value, unit) => {
    if (!fill) fill = `${formatNumber(value)} ${unit.toLowerCase()}`;
    return ' ';
  });
  const name = tidyName(remaining) || original;
  const unit = typeof pack.unit === 'string' ? pack.unit.trim().toLowerCase() : '';
  const countPack = unit !== 'g' && unit !== 'ml' && unit !== 'mg';
  let packLabel = formatPackSize(pack.packSize, pack.unit, pack.form);
  // A vape cartridge's fill only appears in its name ("Vape Cart (1.2g)").
  if (packLabel && countPack && fill && pack.form && /VAPE|CARTRIDGE/i.test(pack.form)) packLabel = `${packLabel} · ${fill}`;
  return { name, strength, pack: packLabel, curaleafName: original };
}

/** "THC 27% · CBD <1% · 10 g": the line under a medicine's name. */
export function medicineDetailLine(described) {
  return [described.strength, described.pack].filter(Boolean).join(' · ');
}

/**
 * Matching key for a Curaleaf medicine: its name and pack number. Curaleaf's catalogue API
 * has no SKU, so a live product finds its SKUs on the product list by this key.
 */
export function curaleafMedicineKey(name, packSize) {
  const text = String(name ?? '')
    .toLowerCase()
    .replace(/≤/g, '<')
    .replace(/[–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  const size = Number(packSize);
  return `${text}|${Number.isFinite(size) && size > 0 ? formatNumber(size) : ''}`;
}

/**
 * Curaleaf's list repeats a medicine under several SKUs (SPST…, SPSTM…, M0…, GROWM…). One
 * entry per medicine, keeping every SKU: the CD register needs each one.
 */
export function groupCuraleafProducts(products) {
  const byKey = new Map();
  for (const product of products) {
    const key = curaleafMedicineKey(product.name, product.packSize);
    const existing = byKey.get(key);
    if (existing) {
      if (!existing.skus.includes(product.sku)) existing.skus.push(product.sku);
    } else {
      byKey.set(key, {
        key,
        name: product.name,
        packSize: product.packSize,
        unit: product.unit,
        form: product.form,
        skus: [product.sku],
      });
    }
  }
  return [...byKey.values()];
}
