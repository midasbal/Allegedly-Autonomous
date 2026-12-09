import {
  AccountAddress,
  BlockHash,
  ConcordiumGRPCWebClient,
  ContractAddress,
  ModuleReference,
  Parameter,
  ReceiveName,
} from '@concordium/web-sdk';
import { GrpcWebChainReader } from '@allegedly-autonomous/core';
import { CCD_NODE, TESTNET_GENESIS } from './config';
import { AppError } from './errors';

// The browser's own connection to Concordium testnet: a reader (for the registries, accounts, transactions and the replay) and the
// SDK's grpc-web client (for the three things a reader does not offer: an account's next nonce, a contract dry run and a module's
// embedded schema). No call goes through our service: the page reads the chain itself.

export function makeReader(): GrpcWebChainReader {
  return new GrpcWebChainReader({
    baseUrl: CCD_NODE.baseUrl,
    port: CCD_NODE.port,
    expectedGenesis: TESTNET_GENESIS,
    // the command line tool's 5 s deadline is too short for a browser's first calls (a cold module schema, a cold connection):
    // a slow answer is better than a failed step, and a node that does not answer in 20 s is reported as unreachable
    deadlineMs: 20_000,
  });
}

export function makeClient(): ConcordiumGRPCWebClient {
  return new ConcordiumGRPCWebClient(CCD_NODE.baseUrl, CCD_NODE.port);
}

export interface NodeFacts {
  nextNonce(account: string): Promise<bigint>;
  /** The energy a dry run of the call used, as the node reports it. Throws an AppError with would_fail when it would fail. */
  dryRunEnergy(call: {
    contract: { index: string; subindex: string };
    receiveName: string;
    parameterHex: string;
    invoker: string;
    blockHash: string;
  }): Promise<number>;
  /** The registries' module schema in the form the wallet takes, or undefined when the node has none embedded. */
  schemaFor(
    moduleRef: string,
    blockHash: string,
  ): Promise<{ type: 'ModuleSchema'; value: string; version?: number } | undefined>;
}

const toBase64 = (buffer: ArrayBuffer): string => {
  let text = '';
  for (const byte of new Uint8Array(buffer)) text += String.fromCharCode(byte);
  return btoa(text);
};

/**
 * A read that goes straight to the node (the reader paces and retries its own). The public node sometimes drops a connection when
 * several calls arrive together, so a failed call is tried again, twice, after a short wait; the last failure is reported with its
 * real cause so that it can be told apart from a network that is down.
 */
async function withRetry<T>(work: () => Promise<T>, attempts = 3): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      return await work();
    } catch (error) {
      last = error;
      await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
    }
  }
  throw new AppError(
    'node_unreachable',
    last instanceof Error ? `${last.name}: ${last.message}`.slice(0, 200) : undefined,
  );
}

export function nodeFacts(client: ConcordiumGRPCWebClient = makeClient()): NodeFacts {
  return {
    async nextNonce(account) {
      return withRetry(
        async () => (await client.getNextAccountNonce(AccountAddress.fromBase58(account))).nonce.value,
      );
    },
    async dryRunEnergy(call) {
      const outcome = await withRetry(() =>
        client.invokeContract(
          {
            contract: ContractAddress.create(BigInt(call.contract.index), BigInt(call.contract.subindex)),
            method: ReceiveName.fromString(call.receiveName),
            parameter: Parameter.fromHexString(call.parameterHex),
            invoker: AccountAddress.fromBase58(call.invoker),
          },
          BlockHash.fromHexString(call.blockHash),
        ),
      );
      if (outcome.tag !== 'success')
        throw new AppError(
          'would_fail',
          JSON.stringify(outcome.reason, (_k, v: unknown) =>
            typeof v === 'bigint' ? v.toString() : v,
          ).slice(0, 200),
        );
      return Number(outcome.usedEnergy.value);
    },
    async schemaFor(moduleRef, blockHash) {
      try {
        const raw = await client.getEmbeddedSchema(
          ModuleReference.fromHexString(moduleRef),
          BlockHash.fromHexString(blockHash),
        );
        if (raw === undefined) return undefined;
        return raw.type === 'versioned'
          ? { type: 'ModuleSchema', value: toBase64(raw.buffer) }
          : { type: 'ModuleSchema', value: toBase64(raw.buffer), version: raw.version };
      } catch {
        return undefined;
      }
    },
  };
}
