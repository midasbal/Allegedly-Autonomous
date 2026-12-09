import {
  AccountAddress,
  BlockHash,
  CcdAmount,
  ConcordiumGRPCWebClient,
  ContractAddress,
  ContractName,
  CredentialRegistrationId,
  EntrypointName,
  ModuleReference,
  Parameter,
  ReceiveName,
  TokenId,
  TransactionHash,
  deserializeReceiveReturnValue,
  serializeUpdateContractParameters,
} from '@concordium/web-sdk';
import { bytesToHex, hexToBytes } from '../bytes.js';
import type { ContractId } from '../types.js';
import { CallPacer, ChainReadError, classifyChainError, type PacerOptions } from './pacer.js';
import type {
  AccountKeysRecord,
  BlockInfo,
  ChainReader,
  CredentialAccountRecord,
  CryptographicParametersRecord,
  DecodeArgs,
  EncodeArgs,
  EnergyRateRecord,
  InvokeArgs,
  TokenInfoRecord,
  TransactionRecord,
} from './reader.js';

export interface GrpcWebReaderOptions {
  /** Node URL without the port. Default: the public Concordium testnet node. */
  baseUrl?: string;
  port?: number;
  /** Pacing, backoff and clock options. Defaults: 100 ms gap, 5 retries, 500 ms base backoff. */
  pacing?: Partial<PacerOptions>;
  /**
   * How long one node call may take once it has its pacer slot. A call that has not answered by then fails with a
   * network error, so a caller can move on. Default: DEFAULT_DEADLINE_MS.
   */
  deadlineMs?: number;
  /**
   * The genesis hash this node must report, from configuration. When it is set, no call is made to the node until its
   * genesis matches, and a node that reports another genesis fails every call with a network error.
   */
  expectedGenesis?: string;
}

export const DEFAULT_TESTNET_NODE = { baseUrl: 'https://grpc.testnet.concordium.com', port: 20000 } as const;

/**
 * The default per-call deadline, 5 seconds. A call to the public node takes 7 to 110 ms when it is healthy (measured on
 * 2026-12-02). The same node was seen taking 2 to 8 seconds on other calls that day, and a cold schema fetch took a
 * median of 3.5 to 4 seconds, so a deadline under 4 seconds would cut off working calls and make a reader fail over for
 * nothing. Five seconds covers a cold schema fetch and most of the slow tail, and still bounds a hung node to a few
 * seconds per call instead of the transport's own much longer timeout.
 */
export const DEFAULT_DEADLINE_MS = 5000;

/** Rejects with a network ChainReadError if the promise has not settled within `ms`. */
async function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new ChainReadError('network', `the node did not answer within ${ms} ms (deadline exceeded)`),
            ),
          ms,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** What a node answers (percent-encoded, as its grpc-message is) when it does not know a transaction. */
const TRANSACTION_NOT_FOUND = /transaction(?:%20|\+|\s)+not(?:%20|\+|\s)+found/i;

const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

/**
 * A ChainReader on the SDK's gRPC-web client. It works unchanged in Node and in browsers.
 *
 * Module schemas are cached by module reference, because a module is immutable. Nothing else is
 * cached: block data, instance info and contract results are read again on every call, and every call
 * goes through the pacer (minimum gap, exponential backoff on HTTP 429, de-duplication of concurrent
 * identical calls).
 */
export class GrpcWebChainReader implements ChainReader {
  private readonly client: ConcordiumGRPCWebClient;
  private readonly pacer: CallPacer;
  private readonly deadlineMs: number;
  private readonly expectedGenesis: string | undefined;
  private readonly schemas = new Map<string, Uint8Array>();
  private genesis: string | undefined;

  constructor(options: GrpcWebReaderOptions = {}) {
    this.client = new ConcordiumGRPCWebClient(
      options.baseUrl ?? DEFAULT_TESTNET_NODE.baseUrl,
      options.port ?? DEFAULT_TESTNET_NODE.port,
    );
    this.pacer = new CallPacer(options.pacing);
    this.deadlineMs = options.deadlineMs ?? DEFAULT_DEADLINE_MS;
    this.expectedGenesis = options.expectedGenesis;
    if (!Number.isInteger(this.deadlineMs) || this.deadlineMs < 100)
      throw new Error('deadlineMs must be a whole number of milliseconds, at least 100');
  }

  private async guarded<T>(key: string, fn: () => Promise<T>): Promise<T> {
    try {
      // with a configured genesis, nothing else is asked of a node before it has proved to be on that network
      if (this.expectedGenesis !== undefined && this.genesis === undefined && key !== 'consensusStatus')
        await this.genesisHash();
      // the deadline starts when the call gets its pacer slot, so time spent waiting in line does not count against it
      return await this.pacer.run(key, () => withDeadline(fn(), this.deadlineMs));
    } catch (error) {
      if (error instanceof ChainReadError) throw error;
      throw new ChainReadError(
        classifyChainError(error),
        error instanceof Error ? error.message : String(error),
        {
          cause: error,
        },
      );
    }
  }

  async genesisHash(): Promise<string> {
    if (this.genesis === undefined) {
      const status = await this.guarded('consensusStatus', () => this.client.getConsensusStatus());
      const reported = status.genesisBlock.toString();
      if (this.expectedGenesis !== undefined && reported !== this.expectedGenesis)
        throw new ChainReadError(
          'network',
          `the node reports genesis ${reported.slice(0, 12)}, not the configured network's ${this.expectedGenesis.slice(0, 12)}`,
        );
      this.genesis = reported;
    }
    return this.genesis;
  }

  async finalizedBlock(): Promise<BlockInfo> {
    const info = await this.guarded('blockInfo:lastFinal', () => this.client.getBlockInfo());
    return this.mapBlock(info);
  }

  async blockInfo(hash: string): Promise<BlockInfo> {
    const info = await this.guarded(`blockInfo:${hash}`, () =>
      this.client.getBlockInfo(BlockHash.fromHexString(hash)),
    );
    return this.mapBlock(info);
  }

  private mapBlock(info: {
    blockHash: BlockHash.Type;
    blockHeight: bigint;
    blockSlotTime: Date;
    finalized: boolean;
  }): BlockInfo {
    return {
      hash: info.blockHash.toString(),
      height: info.blockHeight.toString(),
      slotTime: info.blockSlotTime.toISOString(),
      finalized: info.finalized,
    };
  }

  async moduleRefAt(contract: ContractId, blockHash: string): Promise<string> {
    const info = await this.guarded(`instance:${contract.index}:${contract.subindex}:${blockHash}`, () =>
      this.client.getInstanceInfo(
        ContractAddress.create(BigInt(contract.index), BigInt(contract.subindex)),
        BlockHash.fromHexString(blockHash),
      ),
    );
    return info.sourceModule.moduleRef;
  }

  private async schemaFor(moduleRef: string, blockHash: string): Promise<Uint8Array> {
    const cached = this.schemas.get(moduleRef);
    if (cached) return cached;
    const embedded = await this.guarded(`schema:${moduleRef}`, () =>
      this.client.getEmbeddedSchema(
        ModuleReference.fromHexString(moduleRef),
        BlockHash.fromHexString(blockHash),
      ),
    );
    if (!embedded)
      throw new ChainReadError('schema_unavailable', `module ${moduleRef} has no embedded schema`);
    const schema = new Uint8Array(embedded.buffer);
    this.schemas.set(moduleRef, schema);
    return schema;
  }

  async encodeParameter(args: EncodeArgs): Promise<string> {
    const schema = await this.schemaFor(args.moduleRef, args.blockHash);
    try {
      const parameter = serializeUpdateContractParameters(
        ContractName.fromString(args.contractName),
        EntrypointName.fromString(args.entrypoint),
        args.json,
        toArrayBuffer(schema),
      );
      return bytesToHex(new Uint8Array(parameter.buffer));
    } catch (error) {
      throw new ChainReadError('unexpected_shape', `could not encode parameter for ${args.entrypoint}`, {
        cause: error,
      });
    }
  }

  async invoke(args: InvokeArgs): Promise<string> {
    const key = `invoke:${args.contract.index}:${args.contract.subindex}:${args.entrypoint}:${args.parameterHex}:${args.blockHash}`;
    const result = await this.guarded(key, () =>
      this.client.invokeContract(
        {
          contract: ContractAddress.create(BigInt(args.contract.index), BigInt(args.contract.subindex)),
          method: ReceiveName.create(
            ContractName.fromString(args.contractName),
            EntrypointName.fromString(args.entrypoint),
          ),
          parameter: Parameter.fromHexString(args.parameterHex),
        },
        BlockHash.fromHexString(args.blockHash),
      ),
    );
    if (!result) throw new ChainReadError('block_unavailable', `block ${args.blockHash} could not be read`);
    if (result.tag !== 'success')
      throw new ChainReadError('invoke_failed', `${args.entrypoint} was rejected`);
    return result.returnValue ? bytesToHex(new Uint8Array(result.returnValue.buffer)) : '';
  }

  async accountByCredId(credId: string, blockHash: string): Promise<CredentialAccountRecord | null> {
    let info;
    try {
      info = await this.guarded(`account:${credId}:${blockHash}`, () =>
        this.client.getAccountInfo(
          CredentialRegistrationId.fromHexString(credId),
          BlockHash.fromHexString(blockHash),
        ),
      );
    } catch (error) {
      // the block is the one this resolution pinned, so "not found" here is the account: no such credential at that block
      if (error instanceof ChainReadError && error.kind === 'block_unavailable') return null;
      throw error;
    }
    const entry = Object.values(info.accountCredentials).find((c) => {
      const id = c.value.type === 'initial' ? c.value.contents.regId : c.value.contents.credId;
      return id === credId;
    });
    // an initial credential carries no commitments and cannot be used in a presentation
    if (entry === undefined || entry.value.type === 'initial') return null;
    const contents = entry.value.contents;
    return {
      accountAddress: info.accountAddress.address,
      credId,
      ipIdentity: contents.ipIdentity,
      createdAt: contents.policy.createdAt,
      validTo: contents.policy.validTo,
      commitments: Object.fromEntries(
        Object.entries(contents.commitments.cmmAttributes).map(([tag, value]) => [tag, String(value)]),
      ),
    };
  }

  async accountKeys(address: string, blockHash: string): Promise<AccountKeysRecord | null> {
    let info;
    try {
      info = await this.guarded(`accountKeys:${address}:${blockHash}`, () =>
        this.client.getAccountInfo(AccountAddress.fromBase58(address), BlockHash.fromHexString(blockHash)),
      );
    } catch (error) {
      // the block is the one this resolution pinned, so "not found" is the account: no such account at that block
      if (error instanceof ChainReadError && error.kind === 'block_unavailable') return null;
      throw error;
    }
    const credentials: AccountKeysRecord['credentials'] = {};
    for (const [index, credential] of Object.entries(info.accountCredentials)) {
      // a normal and an initial credential both hold the account's signing keys under this name
      const holder = (
        credential.value.contents as {
          credentialPublicKeys: {
            threshold: number;
            keys: Record<string, { schemeId: string; verifyKey: string } | null | undefined>;
          };
        }
      ).credentialPublicKeys;
      credentials[index] = {
        threshold: holder.threshold,
        keys: Object.fromEntries(
          Object.entries(holder.keys).flatMap(([keyIndex, key]) =>
            key === null || key === undefined
              ? []
              : [[keyIndex, { schemeId: key.schemeId, verifyKey: key.verifyKey }]],
          ),
        ),
      };
    }
    return { accountAddress: info.accountAddress.address, threshold: info.accountThreshold, credentials };
  }

  async tokenInfo(tokenId: string, blockHash: string): Promise<TokenInfoRecord | null> {
    try {
      const info = await this.guarded(`tokenInfo:${tokenId}:${blockHash}`, () =>
        this.client.getTokenInfo(TokenId.fromString(tokenId), BlockHash.fromHexString(blockHash)),
      );
      return { tokenId: String(info.id), decimals: info.state.decimals };
    } catch (error) {
      // a token the node does not know is a null answer; the pinned block being unavailable is not
      if (error instanceof ChainReadError && error.kind === 'block_unavailable') return null;
      throw error;
    }
  }

  async energyRate(blockHash?: string): Promise<EnergyRateRecord> {
    const parameters = (await this.guarded(`energyRate:${blockHash ?? 'last'}`, () =>
      this.client.getBlockChainParameters(
        blockHash === undefined ? undefined : BlockHash.fromHexString(blockHash),
      ),
    )) as unknown as {
      euroPerEnergy: { numerator: bigint; denominator: bigint };
      microGTUPerEuro: { numerator: bigint; denominator: bigint };
    };
    // microCCD per energy = (euro per energy) x (microCCD per euro)
    return {
      numerator: (parameters.euroPerEnergy.numerator * parameters.microGTUPerEuro.numerator).toString(),
      denominator: (parameters.euroPerEnergy.denominator * parameters.microGTUPerEuro.denominator).toString(),
    };
  }

  /**
   * The transaction with this hash once the node has it in a block (`finalized` says whether that block is final), or null when
   * the node does not know it yet or has only received it. Both are ordinary states right after a transaction is submitted (to
   * another node, as a browser wallet does), so neither is a failure: a node that answers NOT_FOUND for a transaction is an
   * answer of "not known here", and a transaction that is committed to a block but not finalized has its summary under
   * `outcomes`, not `outcome`.
   */
  async transactionByHash(hash: string): Promise<TransactionRecord | null> {
    let status;
    try {
      status = await this.guarded(`transaction:${hash}`, () =>
        this.client.getBlockItemStatus(TransactionHash.fromHexString(hash)),
      );
    } catch (error) {
      if (
        error instanceof ChainReadError &&
        error.kind === 'block_unavailable' &&
        TRANSACTION_NOT_FOUND.test(error.message)
      )
        return null;
      throw error;
    }
    if (status === undefined || status === null) return null;
    if (status.status === 'received') return null;
    type InBlock = { blockHash: BlockHash.Type; summary: Record<string, any> };
    // finalized: one outcome. committed: the outcomes in the blocks that hold it (the same transaction, so the first will do).
    const outcome: InBlock | undefined =
      status.status === 'finalized'
        ? (status as unknown as { outcome: InBlock }).outcome
        : (status as unknown as { outcomes?: InBlock[] }).outcomes?.[0];
    if (
      outcome === undefined ||
      outcome === null ||
      outcome.summary === undefined ||
      outcome.summary === null
    )
      return null;
    const summary = outcome.summary;
    if (summary['type'] !== 'accountTransaction') return null;
    const kind = String(summary['transactionType']);
    const base = {
      hash,
      blockHash: outcome.blockHash.toString(),
      finalized: status.status === 'finalized',
      sender: summary['sender'].address as string,
      sponsor: summary['sponsor'] === undefined ? null : (summary['sponsor'].sponsor.address as string),
      // a sponsored transaction's cost is the sponsor's; an unsponsored one's is the sender's
      cost: String(
        summary['sponsor'] === undefined ? summary['cost'] : CcdAmount.toMicroCcd(summary['sponsor'].cost),
      ),
    };
    if (kind === 'failed')
      return { ...base, success: false, type: 'failed', recipient: null, amount: null, asset: null };
    if ((kind === 'transfer' || kind === 'transferWithMemo') && summary['transfer'] !== undefined) {
      return {
        ...base,
        success: true,
        type: kind,
        recipient: summary['transfer'].to.address as string,
        amount: CcdAmount.toMicroCcd(summary['transfer'].amount).toString(),
        asset: 'CCD',
      };
    }
    if (kind === 'tokenUpdate' && Array.isArray(summary['events'])) {
      const event = summary['events'].find((e: Record<string, any>) => e['tag'] === 'TokenTransfer');
      if (event !== undefined)
        return {
          ...base,
          success: true,
          type: kind,
          recipient: event['to']?.address?.address ?? null,
          amount: event['amount']?.value === undefined ? null : String(event['amount'].value),
          asset: event['tokenId']?.value ?? null,
        };
    }
    if (kind === 'registerData' && summary['dataRegistered'] !== undefined) {
      return {
        ...base,
        success: true,
        type: kind,
        recipient: null,
        amount: null,
        asset: null,
        data: String(summary['dataRegistered'].data).toLowerCase(),
      };
    }
    return { ...base, success: true, type: kind, recipient: null, amount: null, asset: null };
  }

  async cryptographicParameters(blockHash: string): Promise<CryptographicParametersRecord> {
    const versioned = await this.guarded(`cryptographicParameters:${blockHash}`, () =>
      this.client.getCryptographicParameters(BlockHash.fromHexString(blockHash)),
    );
    const params = (versioned as { value?: unknown }).value ?? versioned;
    const p = params as Partial<CryptographicParametersRecord>;
    if (
      typeof p.onChainCommitmentKey !== 'string' ||
      typeof p.bulletproofGenerators !== 'string' ||
      typeof p.genesisString !== 'string'
    )
      throw new ChainReadError('unexpected_shape', 'the cryptographic parameters have an unexpected shape');
    return {
      onChainCommitmentKey: p.onChainCommitmentKey,
      bulletproofGenerators: p.bulletproofGenerators,
      genesisString: p.genesisString,
    };
  }

  async decodeReturn(args: DecodeArgs): Promise<unknown> {
    const schema = await this.schemaFor(args.moduleRef, args.blockHash);
    try {
      return deserializeReceiveReturnValue(
        toArrayBuffer(hexToBytes(args.returnHex)),
        toArrayBuffer(schema),
        ContractName.fromString(args.contractName),
        EntrypointName.fromString(args.entrypoint),
      );
    } catch (error) {
      throw new ChainReadError(
        'unexpected_shape',
        `could not decode the return value of ${args.entrypoint}`,
        { cause: error },
      );
    }
  }
}
