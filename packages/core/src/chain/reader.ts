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

/**
 * What the node holds about one account credential at one block, reduced to the fields a presentation check uses. The values
 * are plain strings and numbers so that a record has one canonical form and a receipt can hold its hash.
 */
export interface CredentialAccountRecord {
  /** The Base58 address of the account the credential belongs to. */
  accountAddress: string;
  /** The credential registration id, 96 lowercase hex characters. */
  credId: string;
  /** The identity provider that issued it. */
  ipIdentity: number;
  /** The first month the credential is valid, as YYYYMM. */
  createdAt: string;
  /** The last month it is valid, as YYYYMM. */
  validTo: string;
  /** The commitments to the attributes, tag to hex. */
  commitments: Record<string, string>;
}

/** The global context a presentation is proved and verified against, as the node reports it at a block. */
export interface CryptographicParametersRecord {
  onChainCommitmentKey: string;
  bulletproofGenerators: string;
  genesisString: string;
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
  /**
   * Optional, needed only for owner attestations. The account credential with this registration id, as the node holds it at
   * the given block, or null when the node knows no such normal credential at that block.
   */
  accountByCredId?(credId: string, blockHash: string): Promise<CredentialAccountRecord | null>;
  /** Optional, needed only for owner attestations. The cryptographic parameters at the given block. */
  cryptographicParameters?(blockHash: string): Promise<CryptographicParametersRecord>;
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
