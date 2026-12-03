// Test support: record real chain responses, and serve them back to the resolver and replay.
// Nothing here is product code. Fixtures built with RecordingChainReader are RECORDED from the live
// Concordium testnet; RecordedChainReader only plays them back.
import { ChainReadError } from '../../src/chain/pacer.js';
import type {
  AccountKeysRecord,
  TransactionRecord,
  BlockInfo,
  ChainReader,
  CredentialAccountRecord,
  CryptographicParametersRecord,
  DecodeArgs,
  EncodeArgs,
  InvokeArgs,
  ReaderSession,
  TokenInfoRecord,
} from '../../src/chain/reader.js';
import type { ContractId } from '../../src/types.js';

export interface RecordedCall {
  method:
    | 'genesisHash'
    | 'finalizedBlock'
    | 'blockInfo'
    | 'moduleRefAt'
    | 'encodeParameter'
    | 'invoke'
    | 'decodeReturn'
    | 'accountByCredId'
    | 'cryptographicParameters'
    | 'accountKeys'
    | 'tokenInfo'
    | 'transactionByHash';
  args: unknown;
  result: unknown;
}

const encode = (value: unknown): string =>
  JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
const keyOf = (method: string, args: unknown): string => `${method}:${encode(args)}`;

/** Wraps a real reader and records every call and its result. */
export class RecordingChainReader implements ChainReader {
  readonly calls: RecordedCall[];
  /** Present when the wrapped reader has sessions, so a multi-node reader still reports its nodes while recorded. */
  session?: () => ReaderSession;
  constructor(
    private readonly inner: ChainReader,
    calls: RecordedCall[] = [],
  ) {
    this.calls = calls;
    const innerSession = inner.session?.bind(inner);
    if (innerSession !== undefined) {
      this.session = () => {
        const s = innerSession();
        return Object.assign(new RecordingChainReader(s, this.calls), {
          confirmBlock: (block: BlockInfo) => s.confirmBlock(block),
          nodes: () => s.nodes(),
        }) as ReaderSession;
      };
    }
  }

  private async record<T>(method: RecordedCall['method'], args: unknown, fn: () => Promise<T>): Promise<T> {
    const result = await fn();
    if (!this.calls.some((c) => keyOf(c.method, c.args) === keyOf(method, args))) {
      this.calls.push({ method, args: JSON.parse(encode(args)), result: JSON.parse(encode(result ?? null)) });
    }
    return result;
  }
  genesisHash = () => this.record('genesisHash', null, () => this.inner.genesisHash());
  finalizedBlock = () => this.record('finalizedBlock', null, () => this.inner.finalizedBlock());
  blockInfo = (hash: string) => this.record('blockInfo', { hash }, () => this.inner.blockInfo(hash));
  moduleRefAt = (contract: ContractId, blockHash: string) =>
    this.record('moduleRefAt', { contract, blockHash }, () => this.inner.moduleRefAt(contract, blockHash));
  encodeParameter = (args: EncodeArgs) =>
    this.record('encodeParameter', args, () => this.inner.encodeParameter(args));
  invoke = (args: InvokeArgs) => this.record('invoke', args, () => this.inner.invoke(args));
  decodeReturn = (args: DecodeArgs) => this.record('decodeReturn', args, () => this.inner.decodeReturn(args));
  // the two reads of an owner attestation: a reader without them fails when they are asked for
  accountByCredId = (credId: string, blockHash: string) =>
    this.record('accountByCredId', { credId, blockHash }, () =>
      this.inner.accountByCredId!(credId, blockHash),
    );
  cryptographicParameters = (blockHash: string) =>
    this.record('cryptographicParameters', { blockHash }, () =>
      this.inner.cryptographicParameters!(blockHash),
    );
  accountKeys = (address: string, blockHash: string) =>
    this.record('accountKeys', { address, blockHash }, () => this.inner.accountKeys!(address, blockHash));
  tokenInfo = (tokenId: string, blockHash: string) =>
    this.record('tokenInfo', { tokenId, blockHash }, () => this.inner.tokenInfo!(tokenId, blockHash));
  transactionByHash = (hash: string) =>
    this.record('transactionByHash', { hash }, () => this.inner.transactionByHash!(hash));
}

/** Plays back recorded calls. A call that was not recorded fails closed, like an unreachable node. */
export class RecordedChainReader implements ChainReader {
  private readonly table = new Map<string, unknown>();
  constructor(calls: readonly RecordedCall[]) {
    for (const c of calls) this.table.set(keyOf(c.method, c.args), c.result);
  }
  private get<T>(method: RecordedCall['method'], args: unknown): Promise<T> {
    const key = keyOf(method, args);
    if (!this.table.has(key))
      return Promise.reject(
        new ChainReadError('block_unavailable', `no recorded response for ${key.slice(0, 120)}`),
      );
    return Promise.resolve(this.table.get(key) as T);
  }
  genesisHash = () => this.get<string>('genesisHash', null);
  finalizedBlock = () => this.get<BlockInfo>('finalizedBlock', null);
  blockInfo = (hash: string) => this.get<BlockInfo>('blockInfo', { hash });
  moduleRefAt = (contract: ContractId, blockHash: string) =>
    this.get<string>('moduleRefAt', { contract, blockHash });
  encodeParameter = (args: EncodeArgs) => this.get<string>('encodeParameter', args);
  invoke = (args: InvokeArgs) => this.get<string>('invoke', args);
  decodeReturn = (args: DecodeArgs) => this.get<unknown>('decodeReturn', args);
  accountByCredId = (credId: string, blockHash: string) =>
    this.get<CredentialAccountRecord | null>('accountByCredId', { credId, blockHash });
  cryptographicParameters = (blockHash: string) =>
    this.get<CryptographicParametersRecord>('cryptographicParameters', { blockHash });
  // the two reads of the native rail
  accountKeys = (address: string, blockHash: string) =>
    this.get<AccountKeysRecord | null>('accountKeys', { address, blockHash });
  tokenInfo = (tokenId: string, blockHash: string) =>
    this.get<TokenInfoRecord | null>('tokenInfo', { tokenId, blockHash });
  transactionByHash = (hash: string) => this.get<TransactionRecord | null>('transactionByHash', { hash });
}
