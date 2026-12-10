import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

// Postgres builds each selected object with jsonb_build_object, two arguments per field, and
// refuses more than 100 arguments. A 51st field fails every request that runs the query
// (10 Dec 2026: the organisation lookup took patient intake down).
const LIMIT = 50;

function stripArguments(gql: string): string {
  let out = '';
  let depth = 0;
  for (const ch of gql) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (depth === 0) out += ch;
  }
  return out;
}

function widestSelection(gql: string): number {
  const body = stripArguments(gql);
  const counts: number[] = [];
  let widest = 0;
  for (const token of body.match(/[{}]|[A-Za-z_][\w]*(?:\s*:\s*[A-Za-z_][\w]*)?|\.\.\.\s*\w+/g) ?? []) {
    if (token === '{') counts.push(0);
    else if (token === '}') widest = Math.max(widest, counts.pop() ?? 0);
    else if (counts.length > 1 && !/^(query|mutation|fragment)$/.test(token)) counts[counts.length - 1] = (counts[counts.length - 1] ?? 0) + 1;
  }
  return widest;
}

test('no query selects more than 50 fields on one object', () => {
  const dir = new URL('./', import.meta.url);
  const offenders: string[] = [];
  for (const file of readdirSync(dir).filter(name => name.endsWith('.ts') && !name.endsWith('.test.ts'))) {
    const source = readFileSync(new URL(file, dir), 'utf8');
    for (const match of source.matchAll(/const (\w+_GQL)\s*=\s*`([\s\S]*?)`;/g)) {
      const width = widestSelection(match[2] ?? "");
      if (width > LIMIT) offenders.push(`${file} ${match[1]}: ${width} fields`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('the limit check counts fields the way Postgres sees them', () => {
  const fields = Array.from({ length: 51 }, (_, i) => `f${i}`).join('\n');
  assert.equal(widestSelection(`query Q { rows(where: { a: { eq: 1 } }, limit: 5) { ${fields} } }`), 51);
  assert.equal(widestSelection(`query Q { rows { id nested { a b } } }`), 2);
});
