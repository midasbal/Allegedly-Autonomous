import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import AjvModule from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { describe, expect, it } from 'vitest';
import { privateKeyToAccount } from 'viem/accounts';
import {
  BindingFormatError,
  buildBindingRequestFile,
  canonicalBindingMessage,
  checkBindingProof,
  isSafeLabel,
  parseBindingProofFile,
  parseBindingRequestFile,
  proofChecksPass,
  signBindingRequest,
  type BindingProofFile,
} from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const SPEC = resolve(here, '../../../spec');

interface Validator {
  (data: unknown): boolean;
  errors?: { instancePath: string; message?: string }[] | null;
}
const unwrap = <T>(module: unknown): T => ((module as { default?: unknown }).default ?? module) as T;
const Ajv2020 = unwrap<new (options: object) => { compile(schema: unknown): Validator }>(AjvModule);
const addFormats = unwrap<(ajv: unknown) => void>(addFormatsModule);
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const schema = JSON.parse(readFileSync(resolve(SPEC, 'binding-proof-v1.schema.json'), 'utf8')) as {
  $defs: { request: unknown };
};
const validateProof = ajv.compile(schema);

interface Vector {
  name: string;
  proof: unknown;
  expectFailing: string[];
  schemaCannotExpress?: boolean;
}
const vectors = (
  JSON.parse(readFileSync(resolve(SPEC, 'vectors/binding-proof-v1.vectors.json'), 'utf8')) as {
    vectors: Vector[];
  }
).vectors;

const GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const ACCOUNT = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
const REGISTRY = { index: '12801', subindex: '0' };
// A fixed, publicly known test key (0x01 repeated). It is not a secret and holds nothing.
const signer = privateKeyToAccount(`0x${'01'.repeat(32)}`);
const request = buildBindingRequestFile({
  concordiumAccount: ACCOUNT,
  genesisHash: GENESIS,
  keyRegistry: REGISTRY,
  label: 'test',
  createdAt: '2026-12-02T09:00:00Z',
  namespace: 'eip155',
  version: 1, // this file tests the version 1 behaviour; proof-v2.test.ts covers version 2
});
const trusted = { genesisHash: GENESIS, keyRegistry: REGISTRY };

describe('the published vectors, checked by the TypeScript implementation', () => {
  it('has the vectors the Python verifier also reads', () => {
    expect(vectors.length).toBeGreaterThanOrEqual(16);
    expect(vectors.map((v) => v.name)).toContain('valid-accepted-by-testnet-in-m0c');
  });

  describe.each(vectors)('$name', (vector) => {
    it('fails exactly the checks the vector says', async () => {
      // network, registry and account are the checker's own trust, so they are taken from the vector's own request here
      let expectations = trusted;
      try {
        const parsed = parseBindingProofFile(vector.proof);
        expectations = { genesisHash: parsed.request.genesisHash, keyRegistry: parsed.request.keyRegistry };
      } catch {
        // a file that is not a proof fails `format` whatever is expected
      }
      const checks = await checkBindingProof(vector.proof, expectations);
      const failed = checks.filter((c) => c.result === 'fail').map((c) => c.name);
      expect([...failed].sort()).toEqual([...vector.expectFailing].sort());
    });

    it('agrees with the JSON Schema about whether the file is well formed', () => {
      // one vector holds a number the schema cannot bound (2^64): there the checker is stricter than the schema
      const wellFormed = !vector.expectFailing.includes('format') || vector.schemaCannotExpress === true;
      expect(validateProof(vector.proof)).toBe(wellFormed);
    });
  });
});

describe('golden: the proof the testnet key registry accepted in M0c', () => {
  const accepted = vectors.find((v) => v.name === 'valid-accepted-by-testnet-in-m0c')!
    .proof as BindingProofFile;

  it('reproduces the canonical bytes, the sha256 and the signer, byte for byte', async () => {
    // RECORDED from the M0c run: these values are what the registry verified when it accepted the binding.
    expect(accepted.sha256).toBe('0dc09c4894c35163c592d459922142786e117a6378f53d807598f28c69bb49ce');
    expect(accepted.address).toBe('0xcF0e8342f14eF2B5263fb989786A6F3566cB762c');
    expect(accepted.canonicalHex).toBe(
      '4349532d382f76312f63616e6f6e6963616ca08ab629d73c2e58b44939fc21c7b2c52268e84ff5e2decc9a1567a1dba0f936013200000000000000000000000000004221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796060000006569703135350600000065697031353516000000736563703235366b312d756e636f6d707265737365644100000004dda79df55fb9043ec41da66be105c0513e763b2cb654ac070c764cbceebd8146b4ee67318ef1986870bbec7b70b6509180ca4633c0ba414044ce652220145f6016000000657468657265756d2d706572736f6e616c2d7369676e',
    );
    const checks = await checkBindingProof(accepted, { ...trusted, account: ACCOUNT });
    expect(proofChecksPass(checks)).toBe(true);
    expect(checks.map((c) => c.result)).toEqual(Array(checks.length).fill('pass'));
  });

  it('is rejected on another network and on another registry', async () => {
    const wrongNetwork = await checkBindingProof(accepted, { ...trusted, genesisHash: 'ab'.repeat(32) });
    expect(wrongNetwork.find((c) => c.name === 'network')?.result).toBe('fail');
    const wrongRegistry = await checkBindingProof(accepted, {
      ...trusted,
      keyRegistry: { index: '12802', subindex: '0' },
    });
    expect(wrongRegistry.find((c) => c.name === 'registry')?.result).toBe('fail');
  });
});

describe('signBindingRequest', () => {
  it('builds the canonical bytes itself and signs them with a standard personal sign', async () => {
    const proof = await signBindingRequest(request, signer);
    expect(proof.canonicalHex).toBe(
      Buffer.from(
        canonicalBindingMessage({
          account: ACCOUNT,
          keyRegistry: REGISTRY,
          genesisHash: GENESIS,
          publicKey: Uint8Array.from(Buffer.from(signer.publicKey.slice(2), 'hex')),
        }),
      ).toString('hex'),
    );
    expect(proof.address).toBe(signer.address);
    expect(proofChecksPass(await checkBindingProof(proof, { ...trusted, account: ACCOUNT }))).toBe(true);
  });

  it('is deterministic: the same request and key give the same proof', async () => {
    expect(await signBindingRequest(request, signer)).toEqual(await signBindingRequest(request, signer));
  });

  it('does not sign a request that is not in the exact form', async () => {
    await expect(signBindingRequest({ ...request, scheme: 'raw' as never }, signer)).rejects.toThrow(
      BindingFormatError,
    );
    await expect(signBindingRequest({ ...request, extra: 1 } as never, signer)).rejects.toThrow(
      BindingFormatError,
    );
  });
});

describe('the request format', () => {
  it('is strict: every field, no others, each in its exact form', () => {
    expect(parseBindingRequestFile(request)).toEqual(request);
    const bad: unknown[] = [
      { ...request, v: 3 },
      { ...request, v: 1, namespace: 'eip155:84532' },
      { ...request, namespace: 'eip155:' },
      { ...request, namespace: 'eip155:0123' },
      { ...request, namespace: 'eip155:123456789012345678901' },
      { ...request, namespace: 'solana:mainnet' },
      { ...request, concordiumAccount: 'not-an-account' },
      { ...request, genesisHash: GENESIS.toUpperCase() },
      { ...request, keyRegistry: { index: '12801x', subindex: '0' } },
      { ...request, keyRegistry: { index: '18446744073709551616', subindex: '0' } },
      { ...request, keyRegistry: { index: '12801', subindex: '0', extra: '1' } },
      { ...request, namespace: 'eip156' },
      { ...request, createdAt: '2026-12-02T09:00:00+00:00' },
      { ...request, createdAt: '2026-13-45T25:61:61Z' },
      { ...request, message: '0xdeadbeef' },
      [],
      null,
      'text',
    ];
    for (const value of bad) expect(() => parseBindingRequestFile(value)).toThrow(BindingFormatError);
    const missing: Record<string, unknown> = { ...request };
    delete missing['label'];
    expect(() => parseBindingRequestFile(missing)).toThrow('missing');
  });

  it('validates under the schema definition of a request', () => {
    const validateRequest = ajv.compile({ ...(schema.$defs.request as object), $defs: schema.$defs });
    expect(validateRequest(request)).toBe(true);
    expect(validateRequest({ ...request, message: '0x' })).toBe(false);
  });

  it.each([
    ['plain text', 'My agent, prod', true],
    ['an escape sequence', 'a\u001b[2Jb', false],
    ['a newline', 'a\nb', false],
    ['a right-to-left override', 'a‮b', false],
    ['a zero width space', 'a​b', false],
    ['a line separator', 'a b', false],
    ['leading space', ' a', false],
    ['empty', '', false],
    ['81 characters', 'x'.repeat(81), false],
    ['80 characters', 'x'.repeat(80), true],
  ])('label: %s', (_name, label, ok) => {
    expect(isSafeLabel(label)).toBe(ok);
  });
});

describe('what the signature does and does not cover', () => {
  it('the label and createdAt are not signed: changing them keeps the proof valid', async () => {
    const proof = await signBindingRequest(request, signer);
    const edited = {
      ...proof,
      request: { ...proof.request, label: 'something else', createdAt: '2031-01-01T00:00:00Z' },
    };
    expect(proofChecksPass(await checkBindingProof(edited, trusted))).toBe(true);
  });

  it('the account, the registry, the genesis hash and the key are signed: changing any one breaks the proof', async () => {
    const proof = await signBindingRequest(request, signer);
    const edits: Record<string, BindingProofFile> = {
      account: {
        ...proof,
        request: {
          ...proof.request,
          concordiumAccount: '3kBx2h5Y2veb4hZgAJWPrr8RyQESKm5TjzF3ti1QQ4VSYLwK1G',
        },
      },
      registry: { ...proof, request: { ...proof.request, keyRegistry: { index: '12802', subindex: '0' } } },
      genesis: { ...proof, request: { ...proof.request, genesisHash: 'ab'.repeat(32) } },
    };
    for (const [name, edited] of Object.entries(edits)) {
      const checks = await checkBindingProof(edited, edited.request);
      expect(checks.find((c) => c.name === 'signature')?.result, name).toBe('fail');
    }
  });

  it('a file that is not a proof fails as one `format` check and never throws', async () => {
    for (const value of [null, 42, 'x', [], {}, { v: 1 }]) {
      const checks = await checkBindingProof(value, trusted);
      expect(checks).toHaveLength(1);
      expect(checks[0]).toMatchObject({ name: 'format', result: 'fail' });
    }
  });
});
