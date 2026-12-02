// Operator functions for the Concordium side of the lifecycle: look up, bind, register and revoke. They need the
// owner's wallet seed, so they are for operators and live tests, not for the seller process. Nothing here prints or
// returns a key, a seed or a passcode.
import { readFileSync } from 'node:fs';
import { credentials } from '@grpc/grpc-js';
import { mnemonicToSeedSync } from '@scure/bip39';
import {
  AccountAddress,
  AccountTransactionType,
  CcdAmount,
  ConcordiumHdWallet,
  ContractAddress,
  Energy,
  Parameter,
  ReceiveName,
  TransactionExpiry,
  buildBasicAccountSigner,
  signTransaction,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { privateKeyToAccount } from 'viem/accounts';
import {
  GrpcWebChainReader,
  TESTNET_REGISTRY,
  bytesToHex,
  compressPublicKey,
  hexToBytes,
  readAgentByExternalReference,
  readOwnerOfKey,
  type AgentRecord,
  type ChainReader,
  type Hex,
  type KeyRecord,
} from '@allegedly-autonomous/core';
import {
  canonicalBindingMessage,
  registerAgentParameter,
  registerExternalKeyParameter,
  revokeAgentParameter,
} from '@allegedly-autonomous/binding';

export interface OpsConfig {
  /** The path of the file holding the EVM key to act on (0x-prefixed 32-byte hex). */
  keyFile: string;
  /** The path of the file holding the owner wallet's seed phrase. Needed to send transactions. */
  seedFile?: string;
  /** The owner's Concordium account address (base58). Needed to send transactions. */
  ownerAccount?: string;
  /** The credential number of that account under the seed. Default 0. */
  ownerCred?: number;
  reader?: ChainReader;
}

export interface KeyStatus {
  evmAddress: string;
  block: { height: string; hash: string };
  key: KeyRecord | null;
  agent: AgentRecord | null;
}

export interface TxResult {
  transaction: string;
  block: string;
  submitToFinalizedMs: number;
  /** Wall clock (ms since the epoch) just before the transaction was handed to the node. */
  submittedAtMs: number;
  /** Wall clock when this client's wait for finalization returned. */
  finalizedSeenAtMs: number;
}

const registry = TESTNET_REGISTRY;

export function createOps(config: OpsConfig) {
  const evm = privateKeyToAccount(readFileSync(config.keyFile, 'utf8').trim() as Hex);
  const uncompressed = hexToBytes(evm.publicKey);
  const compressedHex = bytesToHex(compressPublicKey(uncompressed));
  const reader: ChainReader = config.reader ?? new GrpcWebChainReader();

  async function status(): Promise<KeyStatus> {
    const block = await reader.finalizedBlock();
    const [owner, agent] = await Promise.all([
      readOwnerOfKey(reader, registry, compressedHex, block.hash),
      readAgentByExternalReference(reader, registry, compressedHex, block.hash),
    ]);
    return {
      evmAddress: evm.address,
      block: { height: block.height, hash: block.hash },
      key: owner.record,
      agent: agent.record,
    };
  }

  async function send(
    contractName: 'CIS-8' | 'CIS-8004',
    entrypoint: string,
    json: unknown,
  ): Promise<TxResult> {
    if (!config.seedFile || !config.ownerAccount)
      throw new Error('sending a transaction needs the seed file and the owner account');
    const contract = contractName === 'CIS-8' ? registry.keyRegistry : registry.agentRegistry;
    const block = await reader.finalizedBlock();
    const moduleRef = await reader.moduleRefAt(contract, block.hash);
    const parameterHex = await reader.encodeParameter({
      moduleRef,
      contractName,
      entrypoint,
      blockHash: block.hash,
      json,
    });
    const seedHex = bytesToHex(mnemonicToSeedSync(readFileSync(config.seedFile, 'utf8').trim()));
    const signingKey = ConcordiumHdWallet.fromHex(seedHex, 'Testnet')
      .getAccountSigningKey(0, 0, config.ownerCred ?? 0)
      .toString('hex');
    const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
    const sender = AccountAddress.fromBase58(config.ownerAccount);
    const nonce = await node.getNextAccountNonce(sender);
    const transaction = {
      type: AccountTransactionType.Update,
      header: { expiry: TransactionExpiry.futureMinutes(10), nonce: nonce.nonce, sender },
      payload: {
        amount: CcdAmount.zero(),
        address: ContractAddress.create(BigInt(contract.index), BigInt(contract.subindex)),
        receiveName: ReceiveName.fromString(`${contractName}.${entrypoint}`),
        message: Parameter.fromHexString(parameterHex),
        maxContractExecutionEnergy: Energy.create(30000),
      },
    };
    const signature = await signTransaction(transaction, buildBasicAccountSigner(signingKey));
    const started = Date.now();
    const hash = await node.sendAccountTransaction(transaction, signature);
    const finalized = await node.waitForTransactionFinalization(hash, 120000);
    const finalizedSeenAtMs = Date.now();
    const summary = finalized.summary;
    if (!summary) throw new Error('the transaction summary is missing');
    if (summary.type === 'accountTransaction' && summary.transactionType === 'failed') {
      const why = JSON.stringify(summary.rejectReason, (_key, value: unknown) =>
        typeof value === 'bigint' ? value.toString() : value,
      );
      throw new Error(`the transaction ${hash.toString()} was rejected: ${why}`);
    }
    return {
      transaction: hash.toString(),
      block: finalized.blockHash.toString(),
      submitToFinalizedMs: finalizedSeenAtMs - started,
      submittedAtMs: started,
      finalizedSeenAtMs,
    };
  }

  /** Binds the EVM key to the owner account in the CIS-8 key registry. */
  async function bind(): Promise<TxResult> {
    if (!config.ownerAccount) throw new Error('binding needs the owner account');
    const request = {
      account: config.ownerAccount,
      keyRegistry: registry.keyRegistry,
      genesisHash: await reader.genesisHash(),
      publicKey: uncompressed,
    };
    const message = canonicalBindingMessage(request);
    const signature = hexToBytes(await evm.signMessage({ message: { raw: message } }));
    return send('CIS-8', 'registerExternalKey', registerExternalKeyParameter(request, signature));
  }

  /** Registers an agent that carries the bound key as its external reference. */
  function register(): Promise<TxResult> {
    return send(
      'CIS-8004',
      'register',
      registerAgentParameter({ keyRegistry: registry.keyRegistry, publicKey: uncompressed }),
    );
  }

  /** Revokes the active agent that stands behind the key. Returns the revoked token. */
  async function revoke(reason = 'revoked by the operator'): Promise<TxResult & { revokedToken: string }> {
    const current = await status();
    if (current.agent === null || current.agent.status !== 'Active')
      throw new Error('no active agent stands behind this key');
    const result = await send(
      'CIS-8004',
      'revoke',
      revokeAgentParameter({ tokenId: current.agent.tokenId, reason }),
    );
    return { ...result, revokedToken: current.agent.tokenId };
  }

  return { evmAddress: evm.address, status, bind, register, revoke };
}
