// Test support for owner attestations. A fixture of ONE real presentation and the public chain data it is judged against
// (recorded by scripts/record-attestation-fixture.ts), and a reader that answers the attestation's reads from it.
//
// The presentation is real: its proof is verified by the SDK's WASM verifier in every test that uses it. What is constructed
// is the answers of the node, so that each check can be failed on its own: the credential's months, the account it belongs
// to, which blocks exist and whether they are finalized, and what is stored at aa/attestation.
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  BlockInfo,
  ChainReader,
  CredentialAccountRecord,
  CryptographicParametersRecord,
} from '../../src/chain/reader.js';
import { ChainReadError } from '../../src/chain/pacer.js';
import { formatAnchor, type AttestationRequirement } from '../../src/attestation.js';

export interface AttestationFixture {
  token: string;
  tokenAddress: string;
  owner: string;
  requirement: AttestationRequirement;
  pinned: BlockInfo;
  contextBlock: BlockInfo;
  credId: string;
  account: CredentialAccountRecord;
  parameters: CryptographicParametersRecord;
  presentation: Record<string, unknown>;
  presentationSha256: string;
}

const here = dirname(fileURLToPath(import.meta.url));

export const loadAttestationFixture = (): AttestationFixture =>
  JSON.parse(
    readFileSync(resolve(here, '../fixtures/attestation/fixture.json'), 'utf8'),
  ) as AttestationFixture;

/** A presentation with the right nonce for the fixture's agent and owner and another resource id (made offline, no transaction). */
export interface WrongResourceFixture {
  token: string;
  tokenAddress: string;
  owner: string;
  nonce: string;
  resourceId: string;
  presentation: Record<string, unknown>;
  presentationSha256: string;
}
export const loadWrongResourceFixture = (): WrongResourceFixture =>
  JSON.parse(
    readFileSync(resolve(here, '../fixtures/attestation/wrong-resource.json'), 'utf8'),
  ) as WrongResourceFixture;

export const hexOf = (text: string): string => Buffer.from(text, 'utf8').toString('hex');

/** What the node is made to say. Every field has the recorded value by default. */
export interface AttestationWorld {
  /** The text at aa/attestation. null: no entry. */
  anchor: string | null;
  /** The credential as the node holds it. null: the node knows none. */
  account: CredentialAccountRecord | null;
  parameters: CryptographicParametersRecord;
  /** The blocks the node knows, by hash. A hash that is not here is a block the node does not know. */
  blocks: Record<string, BlockInfo>;
}

export const worldOf = (fx: AttestationFixture, over: Partial<AttestationWorld> = {}): AttestationWorld => ({
  anchor: formatAnchor(fx.presentationSha256),
  account: fx.account,
  parameters: fx.parameters,
  blocks: { [fx.contextBlock.hash]: fx.contextBlock, [fx.pinned.hash]: fx.pinned },
  ...over,
});

export interface WorldReader extends ChainReader {
  /** The attestation reads made, by name, in order. */
  calls: string[];
}

/**
 * A reader that answers the attestation's reads from `world` and everything else from `base`. getMetadata is answered for
 * the key aa/attestation from the world, and for any other key as an absent entry. The parameter is the JSON of the
 * arguments in hex and the return is a Some or None byte string, as in support/mandate-reader.ts.
 */
export function withWorld(base: ChainReader, world: AttestationWorld): WorldReader {
  const calls: string[] = [];
  const keyOf = (parameterHex: string): string =>
    (JSON.parse(Buffer.from(parameterHex, 'hex').toString('utf8')) as { key: string }).key;
  return {
    calls,
    genesisHash: () => base.genesisHash(),
    finalizedBlock: () => base.finalizedBlock(),
    blockInfo: (hash) => {
      calls.push('blockInfo');
      const known = world.blocks[hash];
      if (known !== undefined) return Promise.resolve(known);
      return base.blockInfo(hash);
    },
    moduleRefAt: (contract, blockHash) => base.moduleRefAt(contract, blockHash),
    encodeParameter: (args) =>
      args.entrypoint === 'getMetadata'
        ? Promise.resolve(hexOf(JSON.stringify(args.json)))
        : base.encodeParameter(args),
    invoke: (args) => {
      if (args.entrypoint !== 'getMetadata') return base.invoke(args);
      calls.push(`getMetadata:${keyOf(args.parameterHex)}`);
      if (keyOf(args.parameterHex) !== 'aa/attestation' || world.anchor === null)
        return Promise.resolve('00');
      return Promise.resolve(`01${hexOf(world.anchor)}`);
    },
    decodeReturn: (args) => {
      if (args.entrypoint !== 'getMetadata') return base.decodeReturn(args);
      if (args.returnHex === '00') return Promise.resolve({ None: [] });
      const bytes = (args.returnHex.slice(2).match(/../g) ?? []).map((b) => BigInt(parseInt(b, 16)));
      return Promise.resolve({ Some: [bytes] });
    },
    accountByCredId: (credId, blockHash) => {
      calls.push('accountByCredId');
      void blockHash;
      return Promise.resolve(
        world.account !== null && world.account.credId === credId ? world.account : null,
      );
    },
    cryptographicParameters: () => {
      calls.push('cryptographicParameters');
      return Promise.resolve(world.parameters);
    },
  };
}

/** A reader with only the three reads an attestation check needs, for tests that do not touch the registry. */
export function bareWorldReader(world: AttestationWorld, genesis = '0'.repeat(64)): WorldReader {
  const refuse = (what: string): never => {
    throw new ChainReadError('unexpected_shape', `${what} is not part of this test`);
  };
  return withWorld(
    {
      genesisHash: () => Promise.resolve(genesis),
      finalizedBlock: () => refuse('finalizedBlock'),
      blockInfo: () => Promise.reject(new ChainReadError('block_unavailable', 'unknown block')),
      moduleRefAt: () => refuse('moduleRefAt'),
      encodeParameter: () => refuse('encodeParameter'),
      invoke: () => refuse('invoke'),
      decodeReturn: () => refuse('decodeReturn'),
    },
    world,
  );
}
