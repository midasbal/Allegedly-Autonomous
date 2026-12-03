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

/**
 * What the node holds about an account's keys at a block: the threshold of credentials and, for each credential, its own
 * threshold and public keys. It is what a transaction's sender signature is checked against. Numbers stay numbers here
 * because the record is read and hashed, never written into a receipt.
 */
export interface AccountKeysRecord {
  accountAddress: string;
  threshold: number;
  credentials: Record<
    string,
    { threshold: number; keys: Record<string, { schemeId: string; verifyKey: string }> }
  >;
}

/** What a transfer of a protocol-level token must agree with: the decimals its amounts are written in. */
export interface TokenInfoRecord {
  tokenId: string;
  decimals: number;
}

/** The price of one unit of energy in microCCD: `numerator / denominator`, both whole numbers as decimal strings. */
export interface EnergyRateRecord {
  numerator: string;
  denominator: string;
}

/** A transaction of an account as the node reports it once it is in a block: what a settlement check compares with. */
export interface TransactionRecord {
  hash: string;
  /** The hash of the block the transaction is in. */
  blockHash: string;
  finalized: boolean;
  /** Whether it was executed successfully (not rejected). */
  success: boolean;
  /** The sender account. */
  sender: string;
  /** The sponsor account of a sponsored transaction, or null when it was not sponsored. */
  sponsor: string | null;
  /** `transfer` for a CCD transfer, `tokenUpdate` for a protocol-level token transfer, or the node's own name. */
  type: string;
  recipient: string | null;
  /** The amount in atomic units, as a decimal string. */
  amount: string | null;
  /** `CCD`, or the protocol-level token's id. */
  asset: string | null;
  /** The cost of the transaction in microCCD, as a decimal string. */
  cost: string | null;
  /** For a `registerData` transaction: the data it registered, as the node reports it (lowercase hex). Absent for the others. */
  data?: string | null;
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
  /** Optional, needed only for the native Concordium rail. The keys of an account at the given block, or null if there is none. */
  accountKeys?(address: string, blockHash: string): Promise<AccountKeysRecord | null>;
  /**
   * Optional, needed only for a native payment of a protocol-level token. What the chain says about the token at the given
   * block (its decimals), or null when it has no such token there.
   */
  tokenInfo?(tokenId: string, blockHash: string): Promise<TokenInfoRecord | null>;
  /**
   * Optional, needed only to size the sponsor's fee reservation. The price of one unit of energy in microCCD at the given block
   * (default: the last finalized block), as a ratio of two whole numbers.
   */
  energyRate?(blockHash?: string): Promise<EnergyRateRecord>;
  /**
   * Optional, needed only to check a native settlement. The transaction with this hash, once the node has it in a block, or
   * null when the node does not know it. It does not depend on a pinned block: a settlement happens after the pin.
   */
  transactionByHash?(hash: string): Promise<TransactionRecord | null>;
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
