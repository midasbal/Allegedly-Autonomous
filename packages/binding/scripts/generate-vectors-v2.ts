// Generates spec/vectors/binding-proof-v2.vectors.json: every vector of binding-proof-v1.vectors.json, unchanged (a v1
// file is valid under the v2 rules), plus the CAIP-2 namespace cases. Signed vectors use the public test keys 0x01 and
// 0x02 repeated, which hold nothing. No file outside the repository is read.
//
// Usage: pnpm --filter @allegedly-autonomous/binding exec tsx scripts/generate-vectors-v2.ts
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateKeyToAccount } from 'viem/accounts';
import { buildBindingRequestFile, signBindingRequest } from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const specDir = resolve(here, '../../../spec/vectors');
const v1 = JSON.parse(readFileSync(resolve(specDir, 'binding-proof-v1.vectors.json'), 'utf8')) as {
  vectors: {
    name: string;
    note: string;
    proof: unknown;
    expectFailing: string[];
    schemaCannotExpress?: boolean;
  }[];
};

const GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const ACCOUNT = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
const signer = privateKeyToAccount(`0x${'01'.repeat(32)}`);

const sign = (namespace: string, label: string, version: 1 | 2 = 2) =>
  signBindingRequest(
    buildBindingRequestFile({
      concordiumAccount: ACCOUNT,
      genesisHash: GENESIS,
      keyRegistry: { index: '12801', subindex: '0' },
      label,
      createdAt: '2026-12-02T09:00:00Z',
      namespace,
      version,
    }),
    signer,
  );

const caip2 = await sign('eip155:84532', 'test vector, key 0x01, Base Sepolia');
const maxChain = await sign('eip155:18446744073709551615', 'test vector, largest 64-bit chain id');
const legacyInV2 = await sign('eip155', 'test vector, legacy namespace in a v2 file');
const legacyV1 = await sign('eip155', 'test vector, legacy namespace in a v1 file', 1);

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const mutated = (from: unknown, change: (proof: Record<string, any>) => void): unknown => {
  const copy = clone(from) as Record<string, any>;
  change(copy);
  return copy;
};

const added = [
  {
    name: 'valid-caip2-base-sepolia',
    note: 'The namespace new bindings use for Base Sepolia: eip155:84532. Same key and account as valid-legacy-namespace-in-v2-file, different signed bytes.',
    proof: caip2,
    expectFailing: [],
  },
  {
    name: 'valid-caip2-largest-chain-id',
    note: 'A chain id of 20 digits, the longest the pattern allows.',
    proof: maxChain,
    expectFailing: [],
  },
  {
    name: 'valid-legacy-namespace-in-v2-file',
    note: 'The bare eip155 in a version 2 file is valid (legacy). The canonical bytes equal those of the same request in a version 1 file.',
    proof: legacyInV2,
    expectFailing: [],
  },
  {
    name: 'valid-legacy-namespace-in-v1-file',
    note: 'A version 1 file, written by this version of the software: valid under the v2 rules.',
    proof: legacyV1,
    expectFailing: [],
  },
  {
    name: 'tampered-namespace-caip2-to-other-chain',
    note: 'The namespace was changed from eip155:84532 to eip155:1 after signing, as if to use the proof for another chain.',
    proof: mutated(caip2, (p) => void (p['request'].namespace = 'eip155:1')),
    expectFailing: ['canonical', 'sha256', 'signature'],
  },
  {
    name: 'tampered-namespace-caip2-to-legacy',
    note: 'The namespace was changed from eip155:84532 to the bare eip155 after signing.',
    proof: mutated(caip2, (p) => void (p['request'].namespace = 'eip155')),
    expectFailing: ['canonical', 'sha256', 'signature'],
  },
  {
    name: 'format-caip2-namespace-in-a-v1-file',
    note: 'A version 1 file may only name the bare eip155.',
    proof: mutated(caip2, (p) => {
      p['v'] = 1;
      p['request'].v = 1;
    }),
    expectFailing: ['format'],
  },
  {
    name: 'format-namespace-other-family',
    note: 'Only the eip155 family is accepted.',
    proof: mutated(caip2, (p) => void (p['request'].namespace = 'solana:mainnet')),
    expectFailing: ['format'],
  },
  {
    name: 'format-namespace-leading-zero',
    note: 'A chain id is a decimal number without leading zeros.',
    proof: mutated(caip2, (p) => void (p['request'].namespace = 'eip155:084532')),
    expectFailing: ['format'],
  },
  {
    name: 'format-namespace-chain-id-too-long',
    note: 'A chain id has at most 20 digits.',
    proof: mutated(caip2, (p) => void (p['request'].namespace = 'eip155:123456789012345678901')),
    expectFailing: ['format'],
  },
  {
    name: 'format-namespace-empty-chain-id',
    note: 'eip155: with nothing after the colon is not a namespace.',
    proof: mutated(caip2, (p) => void (p['request'].namespace = 'eip155:')),
    expectFailing: ['format'],
  },
  {
    name: 'format-proof-and-request-versions-differ',
    note: 'The proof says version 2 and its request says version 1.',
    proof: mutated(legacyV1, (p) => void (p['v'] = 2)),
    expectFailing: ['format'],
  },
];

const doc = {
  description:
    'Test vectors for binding proof v2 (spec/binding-proof-v2.schema.json). They are every vector of binding-proof-v1.vectors.json, unchanged, followed by the cases that concern the CAIP-2 namespace. For each vector, a checker recomputes from proof.request and proof.publicKey the canonical bytes, their sha256, the key the signature recovers to and the address, and compares them with the declared fields. The checks are named format, canonical, sha256, signature and address; expectFailing lists exactly the checks that must fail (an empty list means the proof is valid). Network and registry trust are not part of the vectors: a checker applies its own. A vector marked schemaCannotExpress is refused by a checker but not by the JSON Schema alone, because the schema cannot state a numeric limit on a decimal string. The signed vectors use the public test keys 0x01 repeated and 0x02 repeated, which hold nothing.',
  checks: ['format', 'canonical', 'sha256', 'signature', 'address'],
  signedMessage:
    'EIP-191 personal_sign (prefix "\\x19Ethereum Signed Message:\\n" and the decimal length) over the canonical bytes',
  vectors: [...v1.vectors, ...added],
};
writeFileSync(resolve(specDir, 'binding-proof-v2.vectors.json'), `${JSON.stringify(doc, null, 2)}\n`);
console.log(`wrote ${doc.vectors.length} vectors (${v1.vectors.length} from v1, ${added.length} new)`);
