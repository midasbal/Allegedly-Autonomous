import {
  BlockHash,
  ConcordiumGRPCWebClient,
  ContractAddress,
  ContractName,
  EntrypointName,
  ModuleReference,
  Parameter,
  ReceiveName,
  deserializeReceiveReturnValue,
  serializeUpdateContractParameters,
} from '@concordium/web-sdk';
import { bytesToHex, hexToBytes } from '../bytes.js';
import type { ContractId } from '../types.js';
import { CallPacer, ChainReadError, classifyChainError, type PacerOptions } from './pacer.js';
import type { BlockInfo, ChainReader, DecodeArgs, EncodeArgs, InvokeArgs } from './reader.js';

export interface GrpcWebReaderOptions {
  /** Node URL without the port. Default: the public Concordium testnet node. */
  baseUrl?: string;
  port?: number;
  /** Pacing, backoff and clock options. Defaults: 100 ms gap, 5 retries, 500 ms base backoff. */
  pacing?: Partial<PacerOptions>;
}

export const DEFAULT_TESTNET_NODE = { baseUrl: 'https://grpc.testnet.concordium.com', port: 20000 } as const;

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
  private readonly schemas = new Map<string, Uint8Array>();
  private genesis: string | undefined;

  constructor(options: GrpcWebReaderOptions = {}) {
    this.client = new ConcordiumGRPCWebClient(
      options.baseUrl ?? DEFAULT_TESTNET_NODE.baseUrl,
      options.port ?? DEFAULT_TESTNET_NODE.port,
    );
    this.pacer = new CallPacer(options.pacing);
  }

  private async guarded<T>(key: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await this.pacer.run(key, fn);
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
      this.genesis = status.genesisBlock.toString();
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
