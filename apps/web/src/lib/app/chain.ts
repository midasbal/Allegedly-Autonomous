import {
  AccountAddress,
  BlockHash,
  ConcordiumGRPCWebClient,
  ContractAddress,
  Parameter,
  ReceiveName,
} from '@concordium/web-sdk';
import {
  ChainReadError,
  FailoverChainReader,
  GrpcWebChainReader,
  type ChainReader,
  type EndpointConfig,
} from '@allegedly-autonomous/core';
import { CCD_NODE, RELAY_NAME, TESTNET_GENESIS } from './config';
import { AppError } from './errors';

// The browser's own connection to Concordium testnet: a reader (for the registries, accounts, transactions and the replay) and the
// SDK's grpc-web client (for the two things a reader does not offer: an account's next nonce and a contract dry run). The page
// reads the public node directly first. That node's front end sometimes answers without the CORS headers a browser needs, which
// shows as "Failed to fetch": a read that fails that way is tried through this site's same-origin relay (app/api/[node]/...,
// lib/node-relay.ts), which asks the same node from the server. The reader is the core's failover reader with the testnet genesis
// hash pinned from configuration, so a node (or the relay) that reports another chain is refused.

/** The two nodes of the failover reader: the public node, directly, then this site's relay to it. */
const DIRECT: EndpointConfig = {
  host: CCD_NODE.baseUrl.replace(/^https:\/\//, ''),
  port: CCD_NODE.port,
  transport: 'tls',
};
const RELAY: EndpointConfig = { host: RELAY_NAME, port: CCD_NODE.port, transport: 'tls' };

const DEADLINE_MS = 15_000;

/** What a browser says when a request is blocked or dropped: Chrome, Safari and Firefox word it differently. */
const BROWSER_FETCH_FAILURE = /failed to fetch|load failed|networkerror|network request failed|cors/i;

/** The relay's base URL for the SDK, which appends ":<port>" and the service path. Null outside a browser. */
export function relayBase(): string | null {
  return typeof window === 'undefined' ? null : `${window.location.origin}/api/${RELAY_NAME}`;
}

/** What the relay says when a client is over its limit (HTTP 429, which the transport reports as RESOURCE_EXHAUSTED). */
const RELAY_LIMITED = /429|RESOURCE_EXHAUSTED|too many requests|rate limit/i;
export const RELAY_LIMITED_MESSAGE =
  'the node did not answer: this site’s relay is limiting requests from this browser. Wait a minute and try again';

const asNetworkError = (error: unknown, viaRelay = false): never => {
  // the relay's own limit is not a verdict about anything: it is the node not answering, said in plain words
  if (
    viaRelay &&
    ((error instanceof ChainReadError && error.kind === 'rate_limited') ||
      RELAY_LIMITED.test(error instanceof Error ? error.message : String(error)))
  )
    throw new ChainReadError('network', RELAY_LIMITED_MESSAGE, { cause: error });
  // the core classifies Node's "fetch failed" as a network error, but not a browser's "Failed to fetch": tell it
  if (
    error instanceof ChainReadError &&
    error.kind === 'invoke_failed' &&
    BROWSER_FETCH_FAILURE.test(error.message)
  )
    throw new ChainReadError('network', error.message, { cause: error });
  throw error;
};

/** A reader whose browser fetch failures are network errors (so the failover moves on), and which counts the reads it answered. */
function wrap<T extends object>(reader: T, onAnswered?: () => void, viaRelay = false): T {
  // the reads that check the network's identity before a node is used are not counted: the count is of the reads whose answers
  // the page used
  return new Proxy(reader, {
    get(target, property) {
      const value: unknown = Reflect.get(target, property, target);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        try {
          const result: unknown = value.apply(target, args);
          if (!(result instanceof Promise)) return result;
          return result.then(
            (answer: unknown) => {
              if (property !== 'genesisHash') onAnswered?.();
              return answer;
            },
            (error: unknown) => asNetworkError(error, viaRelay),
          );
        } catch (error) {
          return asNetworkError(error, viaRelay);
        }
      };
    },
  });
}

const relayReads = new WeakMap<object, { reads: number }>();

/** How many reads of this reader were answered through the relay (0 when the public node answered everything). */
export const relayReadsOf = (reader: object): number => relayReads.get(reader)?.reads ?? 0;

/**
 * The failover reader over the public node and, when there is a relay (`hasRelay`), this site's relay to it. `make` builds the
 * reader of one of them; the browser's fetch failures are made network errors so that the failover moves on to the relay, and the
 * relay's answered reads are counted. The genesis hash is the configured testnet's for both, so neither can switch chains.
 * (Exported for the tests, which build it over fake readers.)
 */
export function assembleReader(
  hasRelay: boolean,
  make: (viaRelay: boolean, deadlineMs: number) => ChainReader,
): ChainReader {
  const counter = { reads: 0 };
  const reader = new FailoverChainReader({
    endpoints: hasRelay ? [DIRECT, RELAY] : [DIRECT],
    expectedGenesis: TESTNET_GENESIS,
    deadlineMs: DEADLINE_MS,
    makeReader: (config, deadline) => {
      const viaRelay = config.host === RELAY.host;
      return wrap(make(viaRelay, deadline), viaRelay ? () => void (counter.reads += 1) : undefined, viaRelay);
    },
  });
  relayReads.set(reader, counter);
  return reader;
}

export function makeReader(): ChainReader {
  const base = relayBase();
  return assembleReader(
    base !== null,
    (viaRelay, deadlineMs) =>
      new GrpcWebChainReader({
        baseUrl: viaRelay && base !== null ? base : CCD_NODE.baseUrl,
        port: CCD_NODE.port,
        deadlineMs,
        expectedGenesis: TESTNET_GENESIS,
        pacing: { maxRetries: 1 },
      }),
  );
}

export function makeClient(): ConcordiumGRPCWebClient {
  return new ConcordiumGRPCWebClient(CCD_NODE.baseUrl, CCD_NODE.port);
}

/** The same client, through the relay. Null outside a browser. */
export function makeRelayClient(): ConcordiumGRPCWebClient | null {
  const base = relayBase();
  return base === null ? null : new ConcordiumGRPCWebClient(base, CCD_NODE.port);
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
}

/**
 * A read that goes straight to the node, not through the reader. Tried on the public node, then through the relay, then on the
 * public node once more, after short waits (the node sometimes drops a connection when several calls arrive together). The last
 * failure is reported with its real cause so that it can be told apart from a network that is down.
 */
async function withFallback<T>(
  clients: { direct: ConcordiumGRPCWebClient; relay: ConcordiumGRPCWebClient | null },
  work: (client: ConcordiumGRPCWebClient) => Promise<T>,
): Promise<T> {
  const order = [clients.direct, clients.relay ?? clients.direct, clients.direct];
  let last: unknown;
  let relayLimited = false;
  for (const [attempt, client] of order.entries()) {
    try {
      return await work(client);
    } catch (error) {
      last = error;
      // the relay's own limit is told apart from the node's: only an answer of the relay's counts
      if (
        client === clients.relay &&
        RELAY_LIMITED.test(error instanceof Error ? error.message : String(error))
      )
        relayLimited = true;
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  throw new AppError(
    'node_unreachable',
    relayLimited
      ? RELAY_LIMITED_MESSAGE
      : last instanceof Error
        ? `${last.name}: ${last.message}`.slice(0, 200)
        : undefined,
  );
}

export function nodeFacts(
  direct: ConcordiumGRPCWebClient = makeClient(),
  relay: ConcordiumGRPCWebClient | null = makeRelayClient(),
): NodeFacts {
  const clients = { direct, relay };
  return {
    async nextNonce(account) {
      return withFallback(
        clients,
        async (client) => (await client.getNextAccountNonce(AccountAddress.fromBase58(account))).nonce.value,
      );
    },
    async dryRunEnergy(call) {
      const outcome = await withFallback(clients, (client) =>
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
  };
}
