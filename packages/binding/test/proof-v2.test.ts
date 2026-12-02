// Binding proof v2: the CAIP-2 namespace. The v1 behaviour is covered by proof.test.ts and the v1 vectors, which this
// version keeps valid (a v1 file is valid under the v2 rules).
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
  isBindingNamespace,
  parseBindingProofFile,
  proofChecksPass,
  registerAgentParameter,
  registerExternalKeyParameter,
  revokeExternalKeyParameter,
  setExternalReferenceParameter,
  signBindingRequest,
} from '../src/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const SPEC = resolve(here, '../../../spec');

interface Validator {
  (data: unknown): boolean;
}
const unwrap = <T>(module: unknown): T => ((module as { default?: unknown }).default ?? module) as T;
const Ajv2020 = unwrap<new (options: object) => { compile(schema: unknown): Validator }>(AjvModule);
const addFormats = unwrap<(ajv: unknown) => void>(addFormatsModule);
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateV2 = ajv.compile(
  JSON.parse(readFileSync(resolve(SPEC, 'binding-proof-v2.schema.json'), 'utf8')),
);

interface Vector {
  name: string;
  proof: unknown;
  expectFailing: string[];
  schemaCannotExpress?: boolean;
}
const vectors = (
  JSON.parse(readFileSync(resolve(SPEC, 'vectors/binding-proof-v2.vectors.json'), 'utf8')) as {
    vectors: Vector[];
  }
).vectors;
const v1Names = (
  JSON.parse(readFileSync(resolve(SPEC, 'vectors/binding-proof-v1.vectors.json'), 'utf8')) as {
    vectors: Vector[];
  }
).vectors.map((v) => v.name);

const GENESIS = '4221332d34e1694168c2a0c0b3fd0f273809612cb13d000d5c2e00e85f50f796';
const ACCOUNT = '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR';
const REGISTRY = { index: '12801', subindex: '0' };
const trusted = { genesisHash: GENESIS, keyRegistry: REGISTRY };
// A fixed, publicly known test key (0x01 repeated). It is not a secret and holds nothing.
const signer = privateKeyToAccount(`0x${'01'.repeat(32)}`);
const publicKey = Uint8Array.from(Buffer.from(signer.publicKey.slice(2), 'hex'));
const build = (namespace: string, version?: 1 | 2) =>
  buildBindingRequestFile({
    concordiumAccount: ACCOUNT,
    genesisHash: GENESIS,
    keyRegistry: REGISTRY,
    label: 'test',
    createdAt: '2026-12-02T09:00:00Z',
    namespace,
    ...(version === undefined ? {} : { version }),
  });
const hexOf = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

describe('the v2 vectors, checked by the TypeScript implementation', () => {
  it('are every v1 vector followed by the CAIP-2 cases', () => {
    expect(vectors.slice(0, v1Names.length).map((v) => v.name)).toEqual(v1Names);
    expect(vectors.length).toBeGreaterThan(v1Names.length);
    expect(vectors.map((v) => v.name)).toEqual(
      expect.arrayContaining(['valid-caip2-base-sepolia', 'format-caip2-namespace-in-a-v1-file']),
    );
  });

  describe.each(vectors)('$name', (vector) => {
    it('fails exactly the checks the vector says', async () => {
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

    it('agrees with the v2 JSON Schema about whether the file is well formed', () => {
      const wellFormed = !vector.expectFailing.includes('format') || vector.schemaCannotExpress === true;
      expect(validateV2(vector.proof)).toBe(wellFormed);
    });
  });
});

describe('the namespace', () => {
  it.each([
    ['eip155', true],
    ['eip155:1', true],
    ['eip155:84532', true],
    ['eip155:0', true],
    ['eip155:18446744073709551615', true],
    ['eip155:', false],
    ['eip155:01', false],
    ['eip155:123456789012345678901', false],
    ['eip155:-1', false],
    ['eip155:1:2', false],
    ['EIP155:1', false],
    ['ethereum', false],
    ['solana:mainnet', false],
    ['', false],
  ])('%j is accepted: %s', (value, ok) => {
    expect(isBindingNamespace(value)).toBe(ok);
  });

  it('is part of the signed bytes: the same key and account bind differently under each namespace', async () => {
    const bare = await signBindingRequest(build('eip155'), signer);
    const caip = await signBindingRequest(build('eip155:84532'), signer);
    const other = await signBindingRequest(build('eip155:1'), signer);
    expect(bare.canonicalHex).not.toBe(caip.canonicalHex);
    expect(caip.canonicalHex).not.toBe(other.canonicalHex);
    expect(bare.signature).not.toBe(caip.signature);
    // the namespace appears twice in the bytes, as the standalone field and inside the key id
    const text = Buffer.from(caip.canonicalHex, 'hex').toString('latin1');
    expect(text.split('eip155:84532').length - 1).toBe(2);
  });

  it('a proof for one namespace does not verify as another', async () => {
    const caip = await signBindingRequest(build('eip155:84532'), signer);
    const moved = { ...caip, request: { ...caip.request, namespace: 'eip155:1' } };
    const checks = await checkBindingProof(moved, trusted);
    expect(checks.find((c) => c.name === 'signature')?.result).toBe('fail');
    expect(proofChecksPass(checks)).toBe(false);
  });

  it('is checked against an expected namespace when one is given', async () => {
    const caip = await signBindingRequest(build('eip155:84532'), signer);
    expect(proofChecksPass(await checkBindingProof(caip, { ...trusted, namespace: 'eip155:84532' }))).toBe(
      true,
    );
    const checks = await checkBindingProof(caip, { ...trusted, namespace: 'eip155:1' });
    expect(checks.find((c) => c.name === 'namespace')?.result).toBe('fail');
    expect(checks.find((c) => c.name === 'namespace')?.detail).toContain('not the expected eip155:1');
  });

  it('the legacy bare namespace still verifies, and says it is legacy', async () => {
    const legacy = await signBindingRequest(build('eip155', 1), signer);
    expect(legacy.v).toBe(1);
    const checks = await checkBindingProof(legacy, trusted);
    expect(proofChecksPass(checks)).toBe(true);
    expect(checks.find((c) => c.name === 'namespace')?.detail).toContain('legacy');
  });

  it('a v1 file may not name a CAIP-2 namespace, and its request and proof must share a version', async () => {
    expect(() => build('eip155:84532', 1)).toThrow(BindingFormatError);
    const legacy = await signBindingRequest(build('eip155', 1), signer);
    expect(() => parseBindingProofFile({ ...legacy, v: 2 })).toThrow('same version');
  });

  it('new request files are written as version 2', () => {
    expect(build('eip155:84532').v).toBe(2);
    expect(build('eip155').v).toBe(2);
  });
});

describe('the registry parameters carry the namespace', () => {
  it('registerExternalKeyParameter names the namespace of the proof, and defaults to the legacy one', () => {
    const signature = new Uint8Array(65);
    const named = registerExternalKeyParameter(
      { account: ACCOUNT, keyRegistry: REGISTRY, genesisHash: GENESIS, publicKey, namespace: 'eip155:84532' },
      signature,
    ) as { external_key: { namespace: string } };
    expect(named.external_key.namespace).toBe('eip155:84532');
    const legacy = registerExternalKeyParameter(
      { account: ACCOUNT, keyRegistry: REGISTRY, genesisHash: GENESIS, publicKey },
      signature,
    ) as { external_key: { namespace: string } };
    expect(legacy.external_key.namespace).toBe('eip155');
  });

  it('registerAgentParameter points the agent at the key under the namespace it was bound with', () => {
    const json = registerAgentParameter({ keyRegistry: REGISTRY, publicKey, namespace: 'eip155:84532' }) as {
      external_reference: { Some: { kind: { Cis8: { namespace: string }[] } }[] };
    };
    expect(json.external_reference.Some[0]?.kind.Cis8[0]?.namespace).toBe('eip155:84532');
    expect(() =>
      registerAgentParameter({ keyRegistry: REGISTRY, publicKey, namespace: 'eip155:' }),
    ).toThrow();
  });

  it('setExternalReferenceParameter points an agent at the key under a namespace, for the migration', () => {
    const json = setExternalReferenceParameter({
      tokenId: '4106000000000000',
      keyRegistry: REGISTRY,
      publicKey,
      namespace: 'eip155:84532',
    }) as {
      token_id: string;
      external_reference: {
        Some: {
          contract_address: { index: number };
          kind: { Cis8: { namespace: string; key_type: string; public_key: number[] }[] };
        }[];
      };
    };
    expect(json.token_id).toBe('4106000000000000');
    const reference = json.external_reference.Some[0]!;
    expect(reference.contract_address.index).toBe(Number(REGISTRY.index));
    expect(reference.kind.Cis8[0]).toMatchObject({ namespace: 'eip155:84532' });
    expect(reference.kind.Cis8[0]?.public_key).toEqual([...publicKey]);
    for (const bad of [{ tokenId: 'xyz' }, { namespace: 'eip155:' }, { publicKey: publicKey.slice(1) }])
      expect(() =>
        setExternalReferenceParameter({
          tokenId: '4106000000000000',
          keyRegistry: REGISTRY,
          publicKey,
          namespace: 'eip155',
          ...bad,
        }),
      ).toThrow();
  });

  it('revokeExternalKeyParameter names one key under one namespace only', () => {
    const json = revokeExternalKeyParameter({ publicKey, namespace: 'eip155' }) as {
      identifier: { namespace: string; public_key: number[] };
    };
    expect(json.identifier.namespace).toBe('eip155');
    expect(json.identifier.public_key).toEqual([...publicKey]);
    expect(() => revokeExternalKeyParameter({ publicKey, namespace: 'eip155:01' })).toThrow();
    expect(() =>
      revokeExternalKeyParameter({ publicKey: publicKey.slice(1), namespace: 'eip155' }),
    ).toThrow();
  });

  it('the canonical message refuses a malformed namespace, and an unchanged request still reproduces v1 bytes', () => {
    const base = { account: ACCOUNT, keyRegistry: REGISTRY, genesisHash: GENESIS, publicKey };
    expect(() => canonicalBindingMessage({ ...base, namespace: 'eip155:01' })).toThrow('namespace');
    expect(hexOf(canonicalBindingMessage(base))).toBe(
      hexOf(canonicalBindingMessage({ ...base, namespace: 'eip155' })),
    );
  });
});
