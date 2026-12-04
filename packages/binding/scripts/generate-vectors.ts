// Generates spec/vectors/binding-proof-v1.vectors.json.
//
// Two sources: proofs signed here with a fixed, publicly known test key (0x01 repeated, which holds nothing), and one
// proof that the Concordium testnet key registry really accepted in M0c, converted from the M0c file format.
// The tampered vectors are made from the first proof by changing one thing each, with the checks that must then fail.
//
// Usage: pnpm --filter @allegedly-autonomous/binding exec tsx scripts/generate-vectors.ts <the M0c proof.json>
import { readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { privateKeyToAccount } from 'viem/accounts';
import {
  buildBindingRequestFile,
  canonicalBytesFor,
  canonicalSha256,
  signBindingRequest,
} from '../src/index.js';

const acceptedProofPath = process.argv[2];
if (!acceptedProofPath) throw new Error('usage: generate-vectors.ts <the M0c proof.json>');

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(here, '../../../spec/vectors/binding-proof-v1.vectors.json');

const GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const ACCOUNT = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
const OTHER_ACCOUNT = '3kBx2h5Y2veb4hZgAJWPrr8RyQESKm5TjzF3ti1QQ4VSYLwK1G';
const signer = privateKeyToAccount(`0x${'01'.repeat(32)}`);
const signer2 = privateKeyToAccount(`0x${'02'.repeat(32)}`);

const base = await signBindingRequest(
  buildBindingRequestFile({
    concordiumAccount: ACCOUNT,
    genesisHash: GENESIS,
    keyRegistry: { index: '12801', subindex: '0' },
    label: 'test vector, key 0x01',
    createdAt: '2026-12-02T09:00:00Z',
    namespace: 'eip155',
    version: 1,
  }),
  signer,
);

const bigIndex = await signBindingRequest(
  buildBindingRequestFile({
    concordiumAccount: OTHER_ACCOUNT,
    genesisHash: GENESIS,
    keyRegistry: { index: '4294967296', subindex: '1' },
    label: 'test vector, registry index above 2^32',
    createdAt: '2026-12-02T09:00:00Z',
    namespace: 'eip155',
    version: 1,
  }),
  signer2,
);

// the M0c proof, in its old file format: numbers for the contract, and a different field name for the account
const old = JSON.parse(readFileSync(acceptedProofPath, 'utf8')) as {
  request: { concordiumAccount: string; genesisHash: string; contract: { index: number; subindex: number } };
  publicKey: string;
  address: string;
  signature: string;
  canonicalHex: string;
  sha256: string;
};
const accepted = {
  v: 1,
  request: buildBindingRequestFile({
    concordiumAccount: old.request.concordiumAccount,
    genesisHash: old.request.genesisHash,
    keyRegistry: {
      index: String(old.request.contract.index),
      subindex: String(old.request.contract.subindex),
    },
    label: 'accepted by the testnet registry in M0c',
    createdAt: `${statSync(acceptedProofPath).mtime.toISOString().slice(0, 19)}Z`,
    namespace: 'eip155',
    version: 1,
  }),
  publicKey: old.publicKey,
  address: old.address,
  signature: old.signature.toLowerCase(),
  canonicalHex: old.canonicalHex,
  sha256: old.sha256,
};
// the conversion must not have changed what was signed
if (Buffer.from(canonicalBytesFor(accepted.request, accepted.publicKey)).toString('hex') !== old.canonicalHex)
  throw new Error('the converted M0c request does not reproduce the M0c canonical bytes');
if (canonicalSha256(canonicalBytesFor(accepted.request, accepted.publicKey)) !== old.sha256)
  throw new Error('the converted M0c request does not reproduce the M0c sha256');

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const mutated = (change: (proof: Record<string, any>) => void): unknown => {
  const copy = clone(base) as unknown as Record<string, any>;
  change(copy);
  return copy;
};
const flip = (hex: string, at: number): string => {
  const digit = parseInt(hex[at] ?? '0', 16) ^ 1;
  return `${hex.slice(0, at)}${digit.toString(16)}${hex.slice(at + 1)}`;
};

const vectors = [
  {
    name: 'valid-key-0x01',
    note: 'Signed with the public test key 0x01 repeated.',
    proof: base,
    expectFailing: [],
  },
  {
    name: 'valid-accepted-by-testnet',
    note: 'A proof the Concordium testnet CIS-8 key registry accepted (M0c), converted to the v1 file format. The signature and the canonical bytes are the ones the registry verified.',
    proof: accepted,
    expectFailing: [],
  },
  {
    name: 'valid-registry-index-above-2-pow-32',
    note: 'Checks that the contract index and subindex are written as 64-bit little-endian integers.',
    proof: bigIndex,
    expectFailing: [],
  },
  {
    name: 'label-changed-is-still-valid',
    note: 'The label and createdAt are not signed, so changing them changes no check. A checker must never rely on them.',
    proof: mutated((p) => {
      p['request'].label = 'a different label';
      p['request'].createdAt = '2030-01-01T00:00:00Z';
    }),
    expectFailing: [],
  },
  {
    name: 'tampered-account',
    note: 'The account in the request was changed after signing.',
    proof: mutated((p) => void (p['request'].concordiumAccount = OTHER_ACCOUNT)),
    expectFailing: ['canonical', 'sha256', 'signature'],
  },
  {
    name: 'tampered-genesis-hash',
    note: 'The genesis hash was changed after signing, as if to use the proof on another chain.',
    proof: mutated((p) => void (p['request'].genesisHash = flip(GENESIS, 5))),
    expectFailing: ['canonical', 'sha256', 'signature'],
  },
  {
    name: 'tampered-registry-subindex',
    note: 'The registry was changed after signing.',
    proof: mutated((p) => void (p['request'].keyRegistry.subindex = '1')),
    expectFailing: ['canonical', 'sha256', 'signature'],
  },
  {
    name: 'tampered-public-key',
    note: 'The public key was replaced by another valid key; the address still says the first.',
    proof: mutated((p) => void (p['publicKey'] = signer2.publicKey.slice(2))),
    expectFailing: ['canonical', 'sha256', 'signature', 'address'],
  },
  {
    name: 'tampered-signature',
    note: 'One bit of r was flipped.',
    proof: mutated((p) => void (p['signature'] = `0x${flip(p['signature'].slice(2), 10)}`)),
    expectFailing: ['signature'],
  },
  {
    name: 'tampered-address',
    note: 'The address does not belong to the public key.',
    proof: mutated((p) => void (p['address'] = signer2.address)),
    expectFailing: ['address'],
  },
  {
    name: 'tampered-canonical-hex',
    note: 'The declared canonical bytes differ from what the fields give. The declared sha256 is the one of the genuine bytes.',
    proof: mutated((p) => void (p['canonicalHex'] = flip(p['canonicalHex'], 80))),
    expectFailing: ['canonical'],
  },
  {
    name: 'tampered-sha256',
    note: 'The declared sha256 differs from the sha256 of the canonical bytes.',
    proof: mutated((p) => void (p['sha256'] = flip(p['sha256'], 3))),
    expectFailing: ['sha256'],
  },
  {
    name: 'format-extra-field',
    note: 'A field the format does not have. A proof is refused as a whole.',
    proof: mutated((p) => void (p['message'] = `0x${'ab'.repeat(8)}`)),
    expectFailing: ['format'],
  },
  {
    name: 'format-signature-v-byte',
    note: 'The recovery byte must be 27 or 28 (1b or 1c).',
    proof: mutated((p) => void (p['signature'] = `${p['signature'].slice(0, -2)}00`)),
    expectFailing: ['format'],
  },
  {
    name: 'format-label-with-control-character',
    note: 'A label may not hold control or invisible formatting characters.',
    proof: mutated((p) => void (p['request'].label = 'evil\u001b[2Jlabel')),
    expectFailing: ['format'],
  },
  {
    name: 'format-index-above-2-pow-64',
    note: 'A registry index of 2^64 or more would wrap to a small number in a 64-bit field.',
    proof: mutated((p) => void (p['request'].keyRegistry.index = '18446744073709551616')),
    expectFailing: ['format'],
    schemaCannotExpress: true,
  },
];

const doc = {
  description:
    'Test vectors for binding proof v1 (spec/binding-proof-v1.schema.json). For each vector, a checker recomputes from proof.request and proof.publicKey the canonical bytes, their sha256, the key the signature recovers to and the address, and compares them with the declared fields. The checks are named format, canonical, sha256, signature and address; expectFailing lists exactly the checks that must fail (an empty list means the proof is valid). A vector marked schemaCannotExpress is refused by a checker but not by the JSON Schema alone, because the schema cannot state a numeric limit on a decimal string. Network and registry trust are not part of the vectors: a checker applies its own. The signed vectors use the public test keys 0x01 repeated and 0x02 repeated, which hold nothing.',
  checks: ['format', 'canonical', 'sha256', 'signature', 'address'],
  signedMessage:
    'EIP-191 personal_sign (prefix "\\x19Ethereum Signed Message:\\n" and the decimal length) over the canonical bytes',
  vectors,
};
writeFileSync(target, `${JSON.stringify(doc, null, 2)}\n`);
console.log(`wrote ${vectors.length} vectors to ${target}`);
