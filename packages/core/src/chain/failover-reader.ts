import type { NodeTransport, ReceiptNode } from '../types-v2.js';
import type { ContractId } from '../types.js';
import { DEFAULT_DEADLINE_MS, GrpcWebChainReader } from './grpc-web-reader.js';
import { ChainReadError, type PacerOptions } from './pacer.js';
import type {
  AccountKeysRecord,
  EnergyRateRecord,
  TokenInfoRecord,
  BlockInfo,
  ChainReader,
  CredentialAccountRecord,
  CryptographicParametersRecord,
  DecodeArgs,
  EncodeArgs,
  InvokeArgs,
  ReaderSession,
  TransactionRecord,
} from './reader.js';

/** One node a reader may use. */
export interface EndpointConfig {
  /** The host name, without a scheme. */
  host: string;
  port: number;
  /** "tls" talks https. "plaintext" talks http, so anyone on the path can read and change the answers. */
  transport: NodeTransport;
  /** Must be true for a plaintext endpoint. It is never assumed. */
  allowPlaintext?: boolean;
}

export const endpointId = (e: EndpointConfig): string => `${e.host}:${e.port}`;

/** The second node disagreed about the pinned block, or could not confirm it. */
export class CrossCheckError extends ChainReadError {
  readonly endpoints: [string, string];
  readonly pinned: string;
  readonly reported: string | null;
  constructor(endpoints: [string, string], pinned: string, reported: string | null) {
    super(
      'block_unavailable',
      `cross-check failed: ${endpoints[0]} pinned block ${pinned}, ${endpoints[1]} reported ${reported ?? 'nothing for it'}`,
    );
    this.name = 'CrossCheckError';
    this.endpoints = endpoints;
    this.pinned = pinned;
    this.reported = reported;
  }
}

export interface FailoverOptions {
  /** In order of preference. The first one is the primary. */
  endpoints: EndpointConfig[];
  /**
   * The genesis hash of the network this reader is for, 64 lowercase hex characters. It comes from configuration (the
   * configured network's known genesis hash) and never from a node: a node that reports any other genesis is refused,
   * and no node is believed before it has reported this one. There is deliberately no default and no "first answer wins".
   */
  expectedGenesis: string;
  /** Per-call deadline for each node. Default: DEFAULT_DEADLINE_MS. */
  deadlineMs?: number;
  /**
   * How long a node that failed with a network error or a rate limit is left out of the order, so a dead primary does
   * not cost a deadline on every call. It is still tried when every other node has failed. Default 30 seconds.
   */
  cooldownMs?: number;
  /** Off by default. See ReaderSession.confirmBlock. */
  crossCheck?: boolean;
  /** Pacing for each node. Every node has its own pacer with these settings. */
  pacing?: Partial<PacerOptions>;
  /**
   * Whether the code runs on an https page. A browser blocks plaintext requests from such a page, so plaintext
   * endpoints are left out. Default: detected from the page location, false outside a browser.
   */
  secureContext?: boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Builds the reader of one endpoint. Default: a GrpcWebChainReader. For tests. */
  makeReader?: (config: EndpointConfig, deadlineMs: number) => ChainReader;
}

interface Handle {
  config: EndpointConfig;
  id: string;
  index: number;
  reader: ChainReader;
  downUntil: number;
  checked: boolean;
}

interface Tracker {
  served: Set<number>;
  pinnedBy: number | undefined;
  crosscheck: { index: number; agreed: boolean } | undefined;
  /** The one block this session reads at, once it has pinned or been given one. */
  pinned: string | undefined;
}

const HEX64 = /^[0-9a-f]{64}$/;

const FAILOVER_KINDS = new Set(['network', 'rate_limited', 'block_unavailable']);
const DOWN_KINDS = new Set(['network', 'rate_limited']);

const pageIsHttps = (): boolean => {
  const loc = (globalThis as { location?: { protocol?: string } }).location;
  return loc?.protocol === 'https:';
};

/**
 * Parses a list such as "tls://grpc.testnet.concordium.com:20000,plaintext://node.testnet.concordium.com:20000". A
 * plaintext entry is accepted only when `allowPlaintext` is true.
 */
export function parseEndpointList(text: string, allowPlaintext: boolean): EndpointConfig[] {
  const entries = text
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (entries.length === 0 || entries.length > 8) throw new Error('give 1 to 8 endpoints');
  return entries.map((entry) => {
    const match = /^(tls|plaintext):\/\/([A-Za-z0-9.-]{1,253}):([0-9]{1,5})$/.exec(entry);
    const port = Number(match?.[3]);
    if (match === null || !Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error('an endpoint must be tls://host:port or plaintext://host:port');
    const transport = match[1] as NodeTransport;
    if (transport === 'plaintext' && !allowPlaintext)
      throw new Error(
        `the endpoint ${match[2]}:${port} is plaintext, which needs the allow-plaintext flag to be set`,
      );
    return {
      host: match[2] as string,
      port,
      transport,
      ...(transport === 'plaintext' ? { allowPlaintext: true } : {}),
    };
  });
}

/**
 * A ChainReader over an ordered list of nodes. Each node has its own pacer and deadline. A call that fails on a node
 * with a network error, a timeout, a rate limit or an unknown block is tried on the next node, with the same
 * arguments, so a resolution that pinned one block keeps asking about that block hash whichever node answers. A call
 * that fails because the contract rejected it, or because the answer had an unexpected shape, is not retried
 * elsewhere: another node would give the same answer.
 *
 * It never caches an answer. It remembers only which nodes recently failed, to order its attempts.
 *
 * The browser: the gRPC-web client works on a page, but a page on https cannot call a plaintext endpoint, so on such a
 * page plaintext endpoints are left out (see `skipped`).
 */
export class FailoverChainReader implements ChainReader {
  private readonly handles: Handle[];
  private readonly crossCheck: boolean;
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly expectedGenesis: string;
  /** Endpoints that were configured but are not used, with the reason. */
  readonly skipped: { endpoint: string; reason: string }[] = [];

  constructor(options: FailoverOptions) {
    if (options.endpoints.length === 0) throw new Error('at least one endpoint is needed');
    // A missing or malformed genesis is a configuration error found here, never something to fill in from a node.
    if (typeof options.expectedGenesis !== 'string' || !HEX64.test(options.expectedGenesis))
      throw new Error(
        'expectedGenesis must be the configured network genesis hash, 64 lowercase hex characters',
      );
    this.expectedGenesis = options.expectedGenesis;
    const secure = options.secureContext ?? pageIsHttps();
    const deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
    // With a second node to go to, a rate-limited node is retried once after the first backoff step and then left to the
    // next node, instead of being retried for about 15 seconds. A reader with one node keeps the full backoff.
    const pacing: Partial<PacerOptions> = {
      ...(options.endpoints.length > 1 ? { maxRetries: 1 } : {}),
      ...options.pacing,
    };
    const make =
      options.makeReader ??
      ((config: EndpointConfig, deadline: number): ChainReader =>
        new GrpcWebChainReader({
          baseUrl: `${config.transport === 'tls' ? 'https' : 'http'}://${config.host}`,
          port: config.port,
          deadlineMs: deadline,
          expectedGenesis: options.expectedGenesis,
          pacing,
        }));
    const seen = new Set<string>();
    const handles: Handle[] = [];
    for (const config of options.endpoints) {
      const id = endpointId(config);
      if (seen.has(id)) throw new Error(`the endpoint ${id} is listed twice`);
      seen.add(id);
      if (config.transport === 'plaintext' && config.allowPlaintext !== true)
        throw new Error(`the endpoint ${id} is plaintext, which needs allowPlaintext to be set to true`);
      if (config.transport === 'plaintext' && secure) {
        this.skipped.push({ endpoint: id, reason: 'a page on https cannot call a plaintext endpoint' });
        continue;
      }
      handles.push({
        config,
        id,
        index: handles.length,
        reader: make(config, deadlineMs),
        downUntil: 0,
        checked: false,
      });
    }
    if (handles.length === 0)
      throw new Error('no usable endpoint is left: on an https page only tls endpoints can be used');
    this.handles = handles;
    this.crossCheck = options.crossCheck ?? false;
    this.cooldownMs = options.cooldownMs ?? 30_000;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  /** The endpoints in use, in order. */
  get endpoints(): { endpoint: string; transport: NodeTransport }[] {
    return this.handles.map((h) => ({ endpoint: h.id, transport: h.config.transport }));
  }

  session(): ReaderSession {
    return this.bind({ served: new Set(), pinnedBy: undefined, crosscheck: undefined, pinned: undefined });
  }

  genesisHash(): Promise<string> {
    return this.session().genesisHash();
  }
  finalizedBlock(): Promise<BlockInfo> {
    return this.session().finalizedBlock();
  }
  blockInfo(hash: string): Promise<BlockInfo> {
    return this.session().blockInfo(hash);
  }
  moduleRefAt(contract: ContractId, blockHash: string): Promise<string> {
    return this.session().moduleRefAt(contract, blockHash);
  }
  encodeParameter(args: EncodeArgs): Promise<string> {
    return this.session().encodeParameter(args);
  }
  invoke(args: InvokeArgs): Promise<string> {
    return this.session().invoke(args);
  }
  decodeReturn(args: DecodeArgs): Promise<unknown> {
    return this.session().decodeReturn(args);
  }
  accountByCredId(credId: string, blockHash: string): Promise<CredentialAccountRecord | null> {
    return this.session().accountByCredId!(credId, blockHash);
  }
  cryptographicParameters(blockHash: string): Promise<CryptographicParametersRecord> {
    return this.session().cryptographicParameters!(blockHash);
  }
  accountKeys(address: string, blockHash: string): Promise<AccountKeysRecord | null> {
    return this.session().accountKeys!(address, blockHash);
  }
  transactionByHash(hash: string): Promise<TransactionRecord | null> {
    return this.session().transactionByHash!(hash);
  }
  tokenInfo(tokenId: string, blockHash: string): Promise<TokenInfoRecord | null> {
    return this.session().tokenInfo!(tokenId, blockHash);
  }
  energyRate(blockHash?: string): Promise<EnergyRateRecord> {
    return this.session().energyRate!(blockHash);
  }

  /** Nodes not cooling down first, in configured order, then the cooling ones as a last resort. */
  private order(): Handle[] {
    const now = this.now();
    return [
      ...this.handles.filter((h) => h.downUntil <= now),
      ...this.handles.filter((h) => h.downUntil > now),
    ];
  }

  /**
   * A node must report the configured genesis before it is believed. Checked before a node's first use. A node that
   * reports another genesis is refused and left out for the cooldown, then asked again: nothing is ever locked in from
   * what a node said, so a lying node cannot lock out an honest one by being the first to answer.
   */
  private async verifyNetwork(handle: Handle): Promise<void> {
    if (handle.checked) return;
    const genesis = await handle.reader.genesisHash();
    if (genesis !== this.expectedGenesis) {
      throw new ChainReadError(
        'network',
        `the endpoint ${handle.id} reports genesis ${String(genesis).slice(0, 12)}, not the configured network's ${this.expectedGenesis.slice(0, 12)}`,
      );
    }
    handle.checked = true;
  }

  /** A session reads at one block. The first block it pins or is given is the only one it will read at. */
  private pin(tracker: Tracker, hash: string): void {
    if (tracker.pinned === undefined) tracker.pinned = hash;
    else if (tracker.pinned !== hash)
      throw new ChainReadError(
        'unexpected_shape',
        `this resolution pinned block ${tracker.pinned.slice(0, 12)} and will not read at block ${hash.slice(0, 12)}`,
      );
  }

  private sameBlock(tracker: Tracker, hash: string): void {
    if (tracker.pinned !== undefined && tracker.pinned !== hash)
      throw new ChainReadError(
        'unexpected_shape',
        `this resolution pinned block ${tracker.pinned.slice(0, 12)} and will not read at block ${hash.slice(0, 12)}`,
      );
  }

  private async route<T>(
    tracker: Tracker,
    fn: (reader: ChainReader) => Promise<T>,
    after?: (handle: Handle, result: T) => void,
    /** A result that means "this node does not know it": the next node is asked, and the miss is returned if none knows it. */
    isMiss?: (result: T) => boolean,
  ): Promise<T> {
    let last: unknown;
    let miss: { result: T } | undefined;
    for (const handle of this.order()) {
      try {
        await this.verifyNetwork(handle);
        const result = await fn(handle.reader);
        handle.downUntil = 0;
        tracker.served.add(handle.index);
        after?.(handle, result);
        if (isMiss?.(result) === true) {
          miss = { result };
          continue;
        }
        return result;
      } catch (error) {
        last = error;
        const kind = error instanceof ChainReadError ? error.kind : undefined;
        if (kind === undefined || !FAILOVER_KINDS.has(kind)) throw error;
        if (DOWN_KINDS.has(kind)) handle.downUntil = this.now() + this.cooldownMs;
      }
    }
    // a node that answered "not known" is an answer; a node that failed is not, and does not turn it into a failure
    if (miss !== undefined) return miss.result;
    throw last;
  }

  private bind(tracker: Tracker): ReaderSession {
    return {
      genesisHash: () => this.route(tracker, (r) => r.genesisHash()),
      finalizedBlock: async () => {
        const block = await this.route(
          tracker,
          (r) => r.finalizedBlock(),
          (handle) => void (tracker.pinnedBy = handle.index),
        );
        this.pin(tracker, block.hash);
        return block;
      },
      blockInfo: (hash) => this.route(tracker, (r) => r.blockInfo(hash)),
      // async, so that a refused read is a rejected promise like every other failure, never a throw before the promise
      moduleRefAt: async (contract, blockHash) => {
        this.sameBlock(tracker, blockHash);
        return this.route(tracker, (r) => r.moduleRefAt(contract, blockHash));
      },
      encodeParameter: async (args) => {
        this.sameBlock(tracker, args.blockHash);
        return this.route(tracker, (r) => r.encodeParameter(args));
      },
      invoke: async (args) => {
        this.sameBlock(tracker, args.blockHash);
        return this.route(tracker, (r) => r.invoke(args));
      },
      decodeReturn: async (args) => {
        this.sameBlock(tracker, args.blockHash);
        return this.route(tracker, (r) => r.decodeReturn(args));
      },
      // the two reads an owner attestation needs, at the pinned block only. A node that does not have them fails the read.
      accountByCredId: async (credId, blockHash) => {
        this.sameBlock(tracker, blockHash);
        return this.route(tracker, (r) => {
          if (r.accountByCredId === undefined)
            throw new ChainReadError('unexpected_shape', 'this node reader cannot read account credentials');
          return r.accountByCredId(credId, blockHash);
        });
      },
      // the two reads of the native rail: an account's keys at the pinned block only, and a transaction by hash (a settlement
      // happens after the pin, so it is not tied to it)
      accountKeys: async (address, blockHash) => {
        this.sameBlock(tracker, blockHash);
        return this.route(tracker, (r) => {
          if (r.accountKeys === undefined)
            throw new ChainReadError('unexpected_shape', 'this node reader cannot read account keys');
          return r.accountKeys(address, blockHash);
        });
      },
      // a transaction one node does not know yet may be known to another (null is a miss, so the next node is asked)
      transactionByHash: async (hash) =>
        this.route(
          tracker,
          (r) => {
            if (r.transactionByHash === undefined)
              throw new ChainReadError('unexpected_shape', 'this node reader cannot read transactions');
            return r.transactionByHash(hash);
          },
          undefined,
          (result) => result === null,
        ),
      // a token's decimals at the pinned block only; the price of energy is not tied to a resolution
      tokenInfo: async (tokenId, blockHash) => {
        this.sameBlock(tracker, blockHash);
        return this.route(tracker, (r) => {
          if (r.tokenInfo === undefined)
            throw new ChainReadError('unexpected_shape', 'this node reader cannot read token information');
          return r.tokenInfo(tokenId, blockHash);
        });
      },
      energyRate: async (blockHash) =>
        this.route(tracker, (r) => {
          if (r.energyRate === undefined)
            throw new ChainReadError('unexpected_shape', 'this node reader cannot read the energy rate');
          return r.energyRate(blockHash);
        }),
      cryptographicParameters: async (blockHash) => {
        this.sameBlock(tracker, blockHash);
        return this.route(tracker, (r) => {
          if (r.cryptographicParameters === undefined)
            throw new ChainReadError(
              'unexpected_shape',
              'this node reader cannot read cryptographic parameters',
            );
          return r.cryptographicParameters(blockHash);
        });
      },
      confirmBlock: (block) => this.confirm(tracker, block),
      nodes: () => this.nodesOf(tracker),
    };
  }

  private async confirm(tracker: Tracker, block: BlockInfo): Promise<void> {
    // a block the caller hands in is the block this session reads at, with the cross-check on or off
    this.pin(tracker, block.hash);
    if (!this.crossCheck) return;
    const pinnedBy = tracker.pinnedBy ?? [...tracker.served][0] ?? 0;
    const first = this.handles[pinnedBy];
    if (first === undefined) return;
    const now = this.now();
    // "when two endpoints are up": only nodes that are not cooling down are asked
    for (const handle of this.handles) {
      if (handle.index === pinnedBy || handle.downUntil > now) continue;
      let info: BlockInfo | undefined;
      for (let attempt = 0; ; attempt++) {
        try {
          await this.verifyNetwork(handle);
          info = await handle.reader.blockInfo(block.hash);
          break;
        } catch (error) {
          const kind = error instanceof ChainReadError ? error.kind : undefined;
          // A second node a moment behind the first does not know the block yet. Give it two short chances.
          if (kind === 'block_unavailable' && attempt < 2) {
            await this.sleep(400);
            continue;
          }
          if (kind === 'block_unavailable') {
            tracker.crosscheck = { index: handle.index, agreed: false };
            throw new CrossCheckError([first.id, handle.id], block.hash, null);
          }
          if (kind !== undefined && DOWN_KINDS.has(kind)) handle.downUntil = this.now() + this.cooldownMs;
          else if (kind === undefined) throw error;
          break;
        }
      }
      if (info === undefined) continue;
      const agreed = info.hash === block.hash && info.finalized && info.height === block.height;
      tracker.crosscheck = { index: handle.index, agreed };
      if (!agreed)
        throw new CrossCheckError(
          [first.id, handle.id],
          block.hash,
          info.hash === block.hash ? null : info.hash,
        );
      return;
    }
  }

  private nodesOf(tracker: Tracker): ReceiptNode[] {
    const nodes: ReceiptNode[] = [...tracker.served]
      .sort((a, b) => a - b)
      .map((index) => {
        const handle = this.handles[index] as Handle;
        return {
          endpoint: handle.id,
          transport: handle.config.transport,
          role: index === 0 ? 'primary' : 'failover',
        };
      });
    if (tracker.crosscheck !== undefined) {
      const handle = this.handles[tracker.crosscheck.index] as Handle;
      nodes.push({
        endpoint: handle.id,
        transport: handle.config.transport,
        role: 'crosscheck',
        agreed: tracker.crosscheck.agreed,
      });
    }
    return nodes;
  }
}
