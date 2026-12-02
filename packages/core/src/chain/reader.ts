import type { ContractId } from '../types.js';
import type { ReceiptNode } from '../types-v2.js';

export { ChainReadError } from './pacer.js';

export interface BlockInfo {
  /** Block hash, 64 lowercase hex characters. */
  hash: string;
  /** Block height as a decimal string. */
  height: string;
  /** Slot time as an ISO 8601 string. */
  slotTime: string;
  finalized: boolean;
}

export interface EncodeArgs {
  moduleRef: string;
  contractName: string;
  entrypoint: string;
  /** The block the module schema is read at. */
  blockHash: string;
  json: unknown;
}

export interface InvokeArgs {
  contract: ContractId;
  contractName: string;
  entrypoint: string;
  parameterHex: string;
  blockHash: string;
}

export interface DecodeArgs {
  moduleRef: string;
  contractName: string;
  entrypoint: string;
  blockHash: string;
  returnHex: string;
}

/**
 * Reads from a Concordium node. Every read that depends on chain state takes an explicit block hash.
 * Implementations must fail closed: any failure throws a ChainReadError.
 */
export interface ChainReader {
  /**
   * Optional. A reader that talks to several nodes returns, for one resolution, a view of itself that remembers which
   * node answered each call and can confirm the pinned block with a second node. A resolver uses it when present.
   */
  session?(): ReaderSession;
  /** The genesis block hash of the chain this reader talks to. */
  genesisHash(): Promise<string>;
  /** The last finalized block. */
  finalizedBlock(): Promise<BlockInfo>;
  blockInfo(hash: string): Promise<BlockInfo>;
  /** The module reference the contract instance ran at the given block. */
  moduleRefAt(contract: ContractId, blockHash: string): Promise<string>;
  encodeParameter(args: EncodeArgs): Promise<string>;
  /** Invokes a contract entrypoint at the given block and returns the raw return value as lowercase hex. */
  invoke(args: InvokeArgs): Promise<string>;
  decodeReturn(args: DecodeArgs): Promise<unknown>;
}

/** One resolution's view of a multi-node reader. Not shared between resolutions. */
export interface ReaderSession extends ChainReader {
  /**
   * With the cross-check on and a second node up, asks that node for the pinned block and requires the same hash.
   * Throws a CrossCheckError if it disagrees. Without a second node, or with the cross-check off, it does nothing.
   */
  confirmBlock(block: BlockInfo): Promise<void>;
  /** The nodes that took part so far, in the form a receipt records them. */
  nodes(): ReceiptNode[];
}
