// Operator functions for the Concordium side of the lifecycle: look up, bind, register and revoke. They need the
// owner's wallet seed, so they are for operators and live tests, not for the seller process. Nothing here prints or
// returns a key, a seed or a passcode.
import { readFileSync } from 'node:fs';
import { credentials } from '@grpc/grpc-js';
import { mnemonicToSeedSync } from '@scure/bip39';
import {
  AccountAddress,
  AccountTransactionType,
  BlockHash,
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
  TESTNET_GENESIS_HASH,
  TESTNET_REGISTRY,
  bytesToHex,
  compressPublicKey,
  hexToBytes,
  namespaceForChain,
  readAgentByExternalReference,
  readOwnerOfKey,
  type AgentRecord,
  type ChainReader,
  type Hex,
  type KeyRecord,
} from '@allegedly-autonomous/core';
import {
  canonicalBindingMessage,
  checkBindingProof,
  parseBindingProofFile,
  registerAgentParameter,
  registerExternalKeyParameter,
  revokeAgentParameter,
  revokeExternalKeyParameter,
  setExternalReferenceParameter,
  toBindingRequest,
} from '@allegedly-autonomous/binding';

export interface OpsConfig {
  /**
   * The path of the file holding the EVM key to act on (0x-prefixed 32-byte hex). Only the operations on the key itself
   * (status, bind, register, revoke) need it. Submitting a proof does not: the owner never holds the agent's key.
   */
  keyFile?: string;
  /** The path of the file holding the owner wallet's seed phrase. Needed to send transactions. */
  seedFile?: string;
  /** The owner's Concordium account address (base58). Needed to send transactions. */
  ownerAccount?: string;
  /** The credential number of that account under the seed. Default 0. */
  ownerCred?: number;
  reader?: ChainReader;
  /** The namespace operations act under unless one is named. Default: eip155:84532. */
  namespace?: string;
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

/** What a simulated update (an invoke from the owner account, not sent) answered. */
export interface DryRunResult {
  dryRun: true;
  outcome: 'success' | 'rejected';
  detail: string;
}

const registry = TESTNET_REGISTRY;

export function createOps(config: OpsConfig) {
  const account =
    config.keyFile === undefined
      ? undefined
      : privateKeyToAccount(readFileSync(config.keyFile, 'utf8').trim() as Hex);
  const reader: ChainReader = config.reader ?? new GrpcWebChainReader();
  /**
   * The namespace the key is bound, registered and looked up under unless a call names another: eip155:<chain id>.
   * The bare legacy eip155 is never the default; it has to be named, and the command line asks for an explicit flag.
   */
  const defaultNamespace = config.namespace ?? namespaceForChain('84532');

  /** The EVM key and its forms. Operations that act on the key call this; submitting a proof does not. */
  function keyed() {
    if (account === undefined) throw new Error('this operation needs the EVM key file (AA_OPS_KEY_FILE)');
    const uncompressed = hexToBytes(account.publicKey);
    return { evm: account, uncompressed, compressedHex: bytesToHex(compressPublicKey(uncompressed)) };
  }

  /** What the registries hold for the key under one namespace (default: eip155:<payment chain id>). */
  async function status(namespace: string = defaultNamespace): Promise<KeyStatus & { namespace: string }> {
    const { evm, compressedHex } = keyed();
    const block = await reader.finalizedBlock();
    const [owner, agent] = await Promise.all([
      readOwnerOfKey(reader, registry, compressedHex, block.hash, namespace),
      readAgentByExternalReference(reader, registry, compressedHex, block.hash, namespace),
    ]);
    return {
      namespace,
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
    dryRun?: false,
  ): Promise<TxResult>;
  async function send(
    contractName: 'CIS-8' | 'CIS-8004',
    entrypoint: string,
    json: unknown,
    dryRun: boolean,
  ): Promise<TxResult | DryRunResult>;
  async function send(
    contractName: 'CIS-8' | 'CIS-8004',
    entrypoint: string,
    json: unknown,
    dryRun = false,
  ): Promise<TxResult | DryRunResult> {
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
    const node = new ConcordiumGRPCNodeClient('grpc.testnet.concordium.com', 20000, credentials.createSsl());
    const sender = AccountAddress.fromBase58(config.ownerAccount);
    if (dryRun) {
      // an update run on the node as the owner account, at the last finalized block: nothing is signed or sent
      const simulated = await node.invokeContract(
        {
          contract: ContractAddress.create(BigInt(contract.index), BigInt(contract.subindex)),
          method: ReceiveName.fromString(`${contractName}.${entrypoint}`),
          parameter: Parameter.fromHexString(parameterHex),
          invoker: sender,
        },
        BlockHash.fromHexString(block.hash),
      );
      if (simulated.tag === 'success')
        return { dryRun: true, outcome: 'success', detail: 'the node would accept it' };
      const why = JSON.stringify(simulated.reason, (_key, value: unknown) =>
        typeof value === 'bigint' ? value.toString() : value,
      );
      return { dryRun: true, outcome: 'rejected', detail: why };
    }
    const seedHex = bytesToHex(mnemonicToSeedSync(readFileSync(config.seedFile, 'utf8').trim()));
    const signingKey = ConcordiumHdWallet.fromHex(seedHex, 'Testnet')
      .getAccountSigningKey(0, 0, config.ownerCred ?? 0)
      .toString('hex');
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
    const { evm, uncompressed } = keyed();
    if (!config.ownerAccount) throw new Error('binding needs the owner account');
    const request = {
      account: config.ownerAccount,
      keyRegistry: registry.keyRegistry,
      genesisHash: await reader.genesisHash(),
      publicKey: uncompressed,
      namespace: defaultNamespace,
    };
    const message = canonicalBindingMessage(request);
    const signature = hexToBytes(await evm.signMessage({ message: { raw: message } }));
    return send('CIS-8', 'registerExternalKey', registerExternalKeyParameter(request, signature));
  }

  /** Registers an agent that carries the key bound under the default namespace as its external reference. */
  function register(): Promise<TxResult> {
    const { uncompressed } = keyed();
    return send(
      'CIS-8004',
      'register',
      registerAgentParameter({
        keyRegistry: registry.keyRegistry,
        publicKey: uncompressed,
        namespace: defaultNamespace,
      }),
    );
  }

  /** Revokes the active agent that stands behind the key. Returns the revoked token. */
  async function revoke(
    reason = 'revoked by the operator',
    namespace: string = defaultNamespace,
  ): Promise<TxResult & { revokedToken: string }> {
    const current = await status(namespace);
    if (current.agent === null || current.agent.status !== 'Active')
      throw new Error('no active agent stands behind this key');
    const result = await send(
      'CIS-8004',
      'revoke',
      revokeAgentParameter({ tokenId: current.agent.tokenId, reason }),
    );
    return { ...result, revokedToken: current.agent.tokenId };
  }

  /**
   * Points an agent at the key bound under `namespace` (CIS-8004.setExternalReference). It is sent from the agent's
   * owner account. Without `tokenId` it acts on the agent that stands behind the key today under `from` (required in
   * that case), and refuses unless that agent is Active, owned by the sending account, and the key is
   * already Active under the target namespace for the same owner, so the move cannot orphan the agent or point it at a
   * key its owner does not hold.
   */
  async function setExternalReference(
    namespace: string,
    options: { tokenId?: string; from?: string } = {},
  ): Promise<TxResult & { token: string; namespace: string }> {
    const { uncompressed } = keyed();
    if (!config.ownerAccount) throw new Error('this operation needs the owner account');
    const target = await status(namespace);
    if (target.key === null || target.key.status !== 'Active' || target.key.owner !== config.ownerAccount)
      throw new Error(
        `the key is not Active under ${namespace} for the owner account, so the agent is not repointed`,
      );
    let tokenId = options.tokenId;
    if (tokenId === undefined) {
      if (options.from === undefined)
        throw new Error(
          'name the agent with a token (--token) or the namespace it stands behind today (--from)',
        );
      const current = await status(options.from);
      if (
        current.agent === null ||
        current.agent.status !== 'Active' ||
        current.agent.owner !== config.ownerAccount
      )
        throw new Error(
          'no Active agent of the owner account stands behind the key under the source namespace',
        );
      tokenId = current.agent.tokenId;
    }
    const result = await send(
      'CIS-8004',
      'setExternalReference',
      setExternalReferenceParameter({
        tokenId,
        keyRegistry: registry.keyRegistry,
        publicKey: uncompressed,
        namespace,
      }),
    );
    return { ...result, token: tokenId, namespace };
  }

  /**
   * Revokes the binding of the key under one namespace (CIS-8.revoke). Other namespaces are separate records and are
   * untouched. It never touches an agent. It refuses unless the key is Active under that namespace for the sending
   * owner account.
   */
  async function revokeKey(
    namespace: string,
    options?: { dryRun?: false },
  ): Promise<TxResult & { namespace: string }>;
  async function revokeKey(
    namespace: string,
    options: { dryRun: boolean },
  ): Promise<(TxResult | DryRunResult) & { namespace: string }>;
  async function revokeKey(
    namespace: string,
    options: { dryRun?: boolean } = {},
  ): Promise<(TxResult | DryRunResult) & { namespace: string }> {
    const { uncompressed } = keyed();
    const current = await status(namespace);
    if (current.key === null || current.key.status !== 'Active')
      throw new Error(`the key is not Active under ${namespace}`);
    if (current.key.owner !== config.ownerAccount)
      throw new Error(`the key under ${namespace} belongs to another account than the owner account`);
    const result = await send(
      'CIS-8',
      'revoke',
      revokeExternalKeyParameter({ publicKey: uncompressed, namespace }),
      options.dryRun === true,
    );
    return { ...result, namespace };
  }

  /**
   * Submits a binding proof the agent signed (the file `allegedly bind sign` writes). It is the owner's side of the
   * binding: the transaction is sent from the owner account, which must be the account the proof names. The proof is
   * checked first, with the same independent checks as `allegedly bind verify`, and nothing is sent unless every one
   * passes. The owner needs no key of the agent's.
   */
  async function submitProof(value: unknown): Promise<TxResult & { boundKeyAddress: string }> {
    if (!config.ownerAccount) throw new Error('submitting a proof needs the owner account');
    const checks = await checkBindingProof(value, {
      genesisHash: TESTNET_GENESIS_HASH,
      keyRegistry: registry.keyRegistry,
      account: config.ownerAccount,
    });
    const failed = checks.filter((c) => c.result === 'fail');
    if (failed.length > 0)
      throw new Error(`the proof does not pass its checks: ${failed.map((c) => c.name).join(', ')}`);
    const proof = parseBindingProofFile(value);
    const request = toBindingRequest(proof.request, proof.publicKey);
    const result = await send(
      'CIS-8',
      'registerExternalKey',
      registerExternalKeyParameter(request, hexToBytes(proof.signature)),
    );
    return { ...result, boundKeyAddress: proof.address };
  }

  return {
    evmAddress: account?.address,
    status,
    bind,
    register,
    revoke,
    setExternalReference,
    revokeKey,
    submitProof,
  };
}
