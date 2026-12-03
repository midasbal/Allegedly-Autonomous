// Stage 3, pass 1, fix A1. Receipts made in Stage 2 pass 3 held three kinds of JSON integer (decoded.attestation.contextBlock.
// ageSeconds, and policy.attestationRequirement's maxAgeSeconds and its statements' years). A receipt holds no JSON number, so
// they are now decimal strings. This script re-encodes the seven recorded live fixtures to the new form and nothing else:
// every read, every verdict and every other field is the recorded one. It recomputes the policy hash and the receipt id. The
// gate recorder signed the OLD id, so its signature cannot stand for the new one, and re-signing would claim the gate made
// bytes it did not make: the signature is dropped, and so is `recorder` from the body (a body that names a recorder needs its
// signature), which leaves an unsigned receipt. A settle-phase receipt names its verify-phase receipt, whose id changes in
// the same way, so that name is rewritten from the verify receipt's own re-encoding.
//
//   tsx scripts/migrate-attestation-numbers.ts <directory holding the original receipts, as exported from the seller's store>
//
// It can be run again: a fixture already re-encoded is brought up to date with the current rules and left alone otherwise.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalHash } from '../src/canonical-json.js';
import { policyHash } from '../src/policy.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixtureDir = resolve(here, '../test/fixtures/live-stage2');
const originals = process.argv[2];
if (!originals) throw new Error('usage: migrate-attestation-numbers.ts <receipts directory>');

type Json = Record<string, any>;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** The body in the new encoding. `unsigned` also removes the recorder, which a receipt without its signature cannot name. */
function migrateBody(body: Json, unsigned: boolean): Json {
  const out = clone(body);
  const req = out['policy']?.attestationRequirement;
  if (req !== undefined) {
    if (typeof req.maxAgeSeconds === 'number') req.maxAgeSeconds = String(req.maxAgeSeconds);
    for (const s of req.statements) if (typeof s.years === 'number') s.years = String(s.years);
    out['policyHash'] = policyHash(out['policy']);
  }
  const ctx = out['decoded']?.attestation?.contextBlock;
  if (ctx && typeof ctx.ageSeconds === 'number') ctx.ageSeconds = String(ctx.ageSeconds);
  if (unsigned) delete out['recorder'];
  return out;
}

/** Every original receipt in the directory (one level of sub-directories), by its old id. */
const byOldId = new Map<string, Json>();
for (const entry of readdirSync(originals, { withFileTypes: true })) {
  const files = entry.isDirectory()
    ? readdirSync(join(originals, entry.name)).map((f) => join(originals, entry.name, f))
    : [join(originals, entry.name)];
  for (const file of files.filter((f) => f.endsWith('.json'))) {
    const r = JSON.parse(readFileSync(file, 'utf8')) as Json;
    // the directory also holds files that are not receipts (an index, a presentation): only a v2 receipt is kept
    if (r !== null && typeof r === 'object' && r['v'] === '2' && typeof r['id'] === 'string' && r['body'])
      byOldId.set(r['id'], r);
  }
}
// the id a verify receipt has under the previous version of this script (recorder kept) and under this one (recorder dropped)
const previousId = new Map<string, string>();
const newIdOf = new Map<string, string>();
for (const [oldId, r] of byOldId) {
  previousId.set(canonicalHash(migrateBody(r['body'], false)), oldId);
  newIdOf.set(oldId, canonicalHash(migrateBody(r['body'], true)));
}

for (const name of readdirSync(fixtureDir).filter(
  (f) => f.startsWith('attestation-') && f.endsWith('.json'),
)) {
  const path = join(fixtureDir, name);
  const fixture = JSON.parse(readFileSync(path, 'utf8')) as Json;
  const receipt = fixture['receipt'] as Json;
  const body = migrateBody(receipt['body'], true);
  const settle = body['settle'];
  if (settle !== undefined) {
    // the verify receipt this settle receipt names, under its old id or under the id the previous version of this script gave
    const oldId = byOldId.has(settle.verifyReceiptId)
      ? settle.verifyReceiptId
      : previousId.get(settle.verifyReceiptId);
    const next = oldId === undefined ? undefined : newIdOf.get(oldId);
    if (next === undefined)
      throw new Error(`${name}: the verify receipt ${settle.verifyReceiptId} is not in ${originals}`);
    settle.verifyReceiptId = next;
  }
  const migrated: Json = { ...receipt, body, id: canonicalHash(body) };
  delete migrated['recorderSignature'];
  const base = String(fixture['note']).split(' Re-encoded in Stage 3')[0];
  writeFileSync(
    path,
    `${JSON.stringify(
      {
        ...fixture,
        note: `${base} Re-encoded in Stage 3, pass 1 (fix A1): the integers of the attestation fields were rewritten as decimal strings, and the policy hash and the receipt id recomputed. The gate recorder's signature signed the old id, so it was dropped, and so was the recorder from the body: this receipt is unsigned. Every read and every other field is the recorded one.`,
        migrated: true,
        receipt: migrated,
      },
      null,
      2,
    )}\n`,
  );
  console.log(`${name}: ${migrated['id'].slice(0, 12)}`);
}
