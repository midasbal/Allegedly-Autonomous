// Receipt versions 1 and 2 are frozen. The SHA-256 of the RFC 8785 canonical form of each schema is recorded next to it (the hash
// of the parsed JSON, so formatting does not matter and every word of every description does), and the ids of the receipt v2
// vectors are recorded in spec/receipt-v2.vector-ids.txt. Changing a frozen schema is a new version: add receipt-v3.schema.json
// and leave these files as they are. Do not change a recorded hash to make this test pass.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonicalJson } from '../src/canonical-json.js';

const spec = resolve(new URL('../../../spec', import.meta.url).pathname);
const read = (name: string): string => readFileSync(resolve(spec, name), 'utf8');
const schemaHash = (name: string): string =>
  createHash('sha256')
    .update(canonicalJson(JSON.parse(read(name))))
    .digest('hex');
const recorded = (name: string): string => read(name).trim();

describe('the frozen schemas', () => {
  it.each([
    ['receipt-v1.schema.json', 'receipt-v1.schema.sha256'],
    ['receipt-v2.schema.json', 'receipt-v2.schema.sha256'],
  ])('%s has the recorded hash', (schema, hashFile) => {
    expect(recorded(hashFile)).toMatch(/^[0-9a-f]{64}$/);
    expect(
      schemaHash(schema),
      `${schema} changed: it is frozen, so a change needs a new version (receipt-v3.schema.json), not a new hash`,
    ).toBe(recorded(hashFile));
  });

  it('the hash covers every word: changing one character of a description changes it', () => {
    const schema = JSON.parse(read('receipt-v2.schema.json')) as { description: string };
    schema.description = `${schema.description}.`;
    const changed = createHash('sha256').update(canonicalJson(schema)).digest('hex');
    expect(changed).not.toBe(recorded('receipt-v2.schema.sha256'));
    // and it does not cover the formatting: the same document, written compactly, has the same hash
    const compact = JSON.stringify(JSON.parse(read('receipt-v2.schema.json')));
    expect(
      createHash('sha256')
        .update(canonicalJson(JSON.parse(compact)))
        .digest('hex'),
    ).toBe(recorded('receipt-v2.schema.sha256'));
  });

  it('says it is frozen, and nowhere calls version 2 a draft', () => {
    const v2 = JSON.parse(read('receipt-v2.schema.json')) as { title: string; description: string };
    expect(v2.title).not.toMatch(/draft/i);
    expect(v2.description).toMatch(/^Version 2 is frozen/);
    expect(read('receipt-v2.schema.json')).not.toMatch(/Stage \d|pass \d/);
  });
});

describe('the receipt v2 vectors', () => {
  const doc = JSON.parse(read('vectors/receipt-v2.vectors.json')) as {
    vectors: { id: string; name: string }[];
  };
  const ids = read('receipt-v2.vector-ids.txt').split('\n').filter(Boolean);

  it('the recorded ids are 33 distinct lowercase hex ids', () => {
    expect(ids).toHaveLength(33);
    expect(new Set(ids).size).toBe(33);
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{64}$/);
  });

  it('every recorded id is still the id of a vector (vectors may be added, and none may change)', () => {
    const present = new Set(doc.vectors.map((v) => v.id));
    expect(ids.filter((id) => !present.has(id))).toEqual([]);
  });
});
