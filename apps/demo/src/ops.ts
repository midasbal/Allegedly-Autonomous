// Operator functions for the Concordium side of the lifecycle: look up, bind, register and revoke. They need the
// owner's wallet seed, so they are for operators and live tests, not for the seller process. Nothing here prints or
// returns a key, a seed or a passcode.
import { readFileSync, statSync } from 'node:fs';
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
  SequenceNumber,
  Transaction,
  TransactionExpiry,
  buildBasicAccountSigner,
  signTransaction,
} from '@concordium/web-sdk';
import { ConcordiumGRPCNodeClient } from '@concordium/web-sdk/nodejs';
import { privateKeyToAccount } from 'viem/accounts';
import { createCardFetcher } from '@allegedly-autonomous/core/node';
import {
  ATTESTATION_KEY,
  CARD_LIMITS,
  GrpcWebChainReader,
  MANDATE_KEY,
  MAX_PRESENTATION_BYTES,
  TESTNET_GENESIS_HASH,
  TESTNET_REGISTRY,
  anchorText,
  badgeShort,
  buildMandate,
  bytesToHex,
  checkAttestationForToken,
  formatAnchor,
  presentationSha256,
  type AttestationRequirement,
  compressPublicKey,
  hexToBytes,
  namespaceForChain,
  parseAgentCard,
  parseMandate,
  parseTokenAddress,
  sha256Hex,
  readAgentByExternalReference,
  readMetadata,
  readOwnerOfKey,
  type AgentRecord,
  type CardFetcher,
  type ChainReader,
  type ContractId,
  type Hex,
  type KeyRecord,
} from '@allegedly-autonomous/core';
import {
  buildBindingRequestFile,
  canonicalBindingMessage,
  checkBindingProof,
  parseBindingProofFile,
  registerAgentParameter,
  registerExternalKeyParameter,
  revokeAgentParameter,
  revokeExternalKeyParameter,
  setExternalReferenceParameter,
  signBindingRequest,
  toBindingRequest,
} from '@allegedly-autonomous/binding';

export interface OpsConfig {
  /**
   * The path of the file holding the EVM key to act on (0x-prefixed 32-byte hex). Only the operations on the key itself
   * (status, bind, register, revoke) need it. Submitting a proof does not: the owner never holds the agent's key.
   */
  keyFile?: string;
  /**
   * The key's uncompressed public key (65 bytes, hex). Registering an agent needs only this, never the key itself: a seller's
   * payTo key signs one binding proof offline and is not loaded again. Ignored when keyFile is given.
   */
  publicKeyHex?: string;
  /**
   * The base URL of an owner sponsor service (GET /sponsor/info, POST /sponsor/owner-transaction). With it, every transaction
   * the operations send is a sponsored one: the owner signs, the sponsor co-signs and pays the fee, and the owner account needs
   * no CCD. The node is still asked first.
   */
  sponsorUrl?: string;
  /** The path of the file holding the owner wallet's seed phrase. Needed to send transactions. */
  seedFile?: string;
  /** The owner's Concordium account address (base58). Needed to send transactions. */
  ownerAccount?: string;
  /** The credential number of that account under the seed. Default 0. */
  ownerCred?: number;
  /** The identity index of that account under the seed. Default 0. */
  ownerIdentity?: number;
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
    const rejection = (): string =>
      JSON.stringify(simulated.tag === 'failure' ? simulated.reason : null, (_key, value: unknown) =>
        typeof value === 'bigint' ? value.toString() : value,
      );
    if (dryRun) {
      return simulated.tag === 'success'
        ? {
            dryRun: true,
            outcome: 'success',
            detail: `the node would accept it (${simulated.usedEnergy.value.toString()} energy used)`,
          }
        : { dryRun: true, outcome: 'rejected', detail: rejection() };
    }
    // Every transaction is asked of the node first, whoever calls: one the node would reject is never sent, and the energy
    // limit is the measured use with room to spare, so a value larger than usual does not run out of energy.
    if (simulated.tag !== 'success')
      throw new Error(
        `the node would reject ${contractName}.${entrypoint}: ${rejection()}. Nothing was sent`,
      );
    const seedHex = bytesToHex(mnemonicToSeedSync(readFileSync(config.seedFile, 'utf8').trim()));
    const signingKey = ConcordiumHdWallet.fromHex(seedHex, 'Testnet')
      .getAccountSigningKey(0, config.ownerIdentity ?? 0, config.ownerCred ?? 0)
      .toString('hex');
    const nonce = await node.getNextAccountNonce(sender);
    if (config.sponsorUrl !== undefined) {
      // The sponsor pays: the owner signs a version 1 transaction that NAMES the sponsor (so the sponsor is fixed before anyone
      // signs), sends it to the sponsor service, which checks it against its allow-list and adds its own signature.
      return sendSponsored({
        url: config.sponsorUrl,
        contractName,
        entrypoint,
        contract,
        parameterHex,
        usedEnergy: Number(simulated.usedEnergy.value),
        sender,
        nonce: nonce.nonce,
        signingKey,
        started: Date.now(),
      });
    }
    const energy = Energy.create(BigInt(Math.max(30000, Math.ceil(Number(simulated.usedEnergy.value) * 2))));
    const transaction = {
      type: AccountTransactionType.Update,
      header: { expiry: TransactionExpiry.futureMinutes(10), nonce: nonce.nonce, sender },
      payload: {
        amount: CcdAmount.zero(),
        address: ContractAddress.create(BigInt(contract.index), BigInt(contract.subindex)),
        receiveName: ReceiveName.fromString(`${contractName}.${entrypoint}`),
        message: Parameter.fromHexString(parameterHex),
        maxContractExecutionEnergy: energy,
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

  /**
   * One owner call whose fee a sponsor pays. The signed execution energy is twice what the dry run used, within the cap the
   * service tells (GET /sponsor/info): a tight limit keeps the sponsor's worst case, and so its reservation, small.
   */
  async function sendSponsored(call: {
    url: string;
    contractName: 'CIS-8' | 'CIS-8004';
    entrypoint: string;
    contract: ContractId;
    parameterHex: string;
    usedEnergy: number;
    sender: AccountAddress.Type;
    nonce: SequenceNumber.Type;
    signingKey: string;
    started: number;
  }): Promise<TxResult & { sponsored: { feeMicroCcd: string | null; worstCaseMicroCcd: string } }> {
    const base = call.url.replace(/\/+$/, '');
    const info = (await (await fetch(`${base}/sponsor/info`, { redirect: 'error' })).json()) as {
      sponsor: string;
      calls: Record<string, { maxExecutionEnergy: number }>;
    };
    const cap = info.calls[`${call.contractName}.${call.entrypoint}`]?.maxExecutionEnergy;
    if (cap === undefined)
      throw new Error(`the sponsor does not sponsor ${call.contractName}.${call.entrypoint}`);
    const execution = Math.min(cap, Math.max(1000, Math.ceil(call.usedEnergy * 2)));
    const built = Transaction.updateContract(
      {
        amount: CcdAmount.zero(),
        address: ContractAddress.create(BigInt(call.contract.index), BigInt(call.contract.subindex)),
        receiveName: ReceiveName.fromString(`${call.contractName}.${call.entrypoint}`),
        message: Parameter.fromHexString(call.parameterHex),
      },
      Energy.create(BigInt(execution)),
    )
      .addMetadata({ sender: call.sender, nonce: call.nonce, expiry: TransactionExpiry.futureMinutes(5) })
      .addSponsor(AccountAddress.fromBase58(info.sponsor), 1)
      .build();
    const signed = await Transaction.sign(built, buildBasicAccountSigner(call.signingKey));
    const response = await fetch(`${base}/sponsor/owner-transaction`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      redirect: 'error',
      body: JSON.stringify({
        transaction: JSON.parse(
          JSON.stringify(Transaction.toJSON(signed as never), (_k, v: unknown) =>
            typeof v === 'bigint' ? v.toString() : v,
          ),
        ),
      }),
    });
    const answer = (await response.json()) as {
      transaction?: string;
      block?: string;
      feeMicroCcd?: string | null;
      worstCaseMicroCcd?: string;
      error?: string;
      reason?: string;
    };
    if (!response.ok || answer.transaction === undefined)
      throw new Error(
        `the sponsor did not sponsor ${call.contractName}.${call.entrypoint}: ${answer.error ?? response.status}${answer.reason ? ` (${answer.reason})` : ''}`,
      );
    const done = Date.now();
    return {
      transaction: answer.transaction,
      block: answer.block ?? '',
      submitToFinalizedMs: done - call.started,
      submittedAtMs: call.started,
      finalizedSeenAtMs: done,
      sponsored: {
        feeMicroCcd: answer.feeMicroCcd ?? null,
        worstCaseMicroCcd: answer.worstCaseMicroCcd ?? '',
      },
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
  function register(options?: { dryRun?: false }): Promise<TxResult>;
  function register(options: { dryRun: boolean }): Promise<TxResult | DryRunResult>;
  function register(options: { dryRun?: boolean } = {}): Promise<TxResult | DryRunResult> {
    const uncompressed =
      account === undefined && config.publicKeyHex !== undefined
        ? hexToBytes(config.publicKeyHex)
        : keyed().uncompressed;
    return send(
      'CIS-8004',
      'register',
      registerAgentParameter({
        keyRegistry: registry.keyRegistry,
        publicKey: uncompressed,
        namespace: defaultNamespace,
      }),
      options.dryRun === true,
    );
  }

  /** Revokes the active agent that stands behind the key. Returns the revoked token. */
  async function revoke(
    reason?: string,
    namespace?: string,
    options?: { dryRun?: false },
  ): Promise<TxResult & { revokedToken: string }>;
  async function revoke(
    reason: string | undefined,
    namespace: string | undefined,
    options: { dryRun: boolean },
  ): Promise<(TxResult | DryRunResult) & { revokedToken: string }>;
  async function revoke(
    reason = 'revoked by the operator',
    namespace: string = defaultNamespace,
    options: { dryRun?: boolean } = {},
  ): Promise<(TxResult | DryRunResult) & { revokedToken: string }> {
    const current = await status(namespace);
    if (current.agent === null || current.agent.status !== 'Active')
      throw new Error('no active agent stands behind this key');
    const result = await send(
      'CIS-8004',
      'revoke',
      revokeAgentParameter({ tokenId: current.agent.tokenId, reason }),
      options.dryRun === true,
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
    options?: { tokenId?: string; from?: string; dryRun?: false },
  ): Promise<TxResult & { token: string; namespace: string }>;
  async function setExternalReference(
    namespace: string,
    options: { tokenId?: string; from?: string; dryRun: boolean },
  ): Promise<(TxResult | DryRunResult) & { token: string; namespace: string }>;
  async function setExternalReference(
    namespace: string,
    options: { tokenId?: string; from?: string; dryRun?: boolean } = {},
  ): Promise<(TxResult | DryRunResult) & { token: string; namespace: string }> {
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
      options.dryRun === true,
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
  async function submitProof(
    value: unknown,
    options?: { dryRun?: false },
  ): Promise<TxResult & { boundKeyAddress: string }>;
  async function submitProof(
    value: unknown,
    options: { dryRun: boolean },
  ): Promise<(TxResult | DryRunResult) & { boundKeyAddress: string }>;
  async function submitProof(
    value: unknown,
    options: { dryRun?: boolean } = {},
  ): Promise<(TxResult | DryRunResult) & { boundKeyAddress: string }> {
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
      options.dryRun === true,
    );
    return { ...result, boundKeyAddress: proof.address };
  }

  /**
   * The binding proof this key signs for the owner account under a namespace, made by the same functions `allegedly bind
   * request` and `allegedly bind sign` use. It sends nothing. The owner submits it with submitProof.
   */
  async function signProof(
    namespace: string = defaultNamespace,
    label = 'key rotation',
  ): Promise<ReturnType<typeof signBindingRequest>> {
    const { evm } = keyed();
    if (!config.ownerAccount) throw new Error('a binding proof names the owner account');
    const request = buildBindingRequestFile({
      concordiumAccount: config.ownerAccount,
      genesisHash: TESTNET_GENESIS_HASH,
      keyRegistry: registry.keyRegistry,
      label,
      createdAt: `${new Date().toISOString().slice(0, 19)}Z`,
      namespace,
    });
    return signBindingRequest(request, evm);
  }

  // ----- the owner mandate -----

  /** The agent a mandate is about: named by token, or the Active agent of the owner account behind this key. */
  async function mandateToken(tokenId: string | undefined): Promise<string> {
    if (tokenId !== undefined) return tokenId;
    const current = await status();
    if (
      current.agent === null ||
      current.agent.status !== 'Active' ||
      current.agent.owner !== config.ownerAccount
    )
      throw new Error(
        'no Active agent of the owner account stands behind this key: name the agent with --token',
      );
    return current.agent.tokenId;
  }

  /** The mandate value stored on an agent now (read at the last finalized block), as text, or null when there is none. */
  async function mandateOf(tokenId?: string): Promise<{
    token: string;
    block: { height: string; hash: string };
    value: string | null;
    valueHex: string | null;
  }> {
    const token = await mandateToken(tokenId);
    const block = await reader.finalizedBlock();
    const { record } = await readMetadata(reader, registry, token, MANDATE_KEY, block.hash);
    const valueHex = record.valueHex;
    return {
      token,
      block: { height: block.height, hash: block.hash },
      value: valueHex === null ? null : Buffer.from(valueHex, 'hex').toString('latin1'),
      valueHex,
    };
  }

  function setMetadata(
    token: string,
    bytes: Uint8Array,
    dryRun: boolean,
    key: string = MANDATE_KEY,
  ): Promise<TxResult | DryRunResult> {
    return send('CIS-8004', 'setMetadata', { token_id: token, key, value: [...bytes] }, dryRun);
  }

  /**
   * Anchors an owner attestation: writes `v=1;sha256=<hash of the presentation>` at aa/attestation on the agent token, from
   * the owner account. Nothing is sent unless the presentation passes every check the gate would make for this token and this
   * owner, run now at the last finalized block with the candidate anchor in place of the stored one: the proof, the
   * credential's status, that the credential belongs to the owner account, the nonce and resource id, the context block and
   * its age, and the required statements. The agent must exist and be owned by the owner account that sends this.
   */
  async function setAttestation(options: {
    file: string;
    tokenId?: string;
    /** What the presentation must show, as the seller would ask. Default: age 18 and an unexpired ID document, within an hour. */
    requirement?: AttestationRequirement;
    dryRun?: boolean;
  }): Promise<(TxResult | DryRunResult) & { token: string; value: string; presentationSha256: string }> {
    if (!config.ownerAccount) throw new Error('anchoring an attestation needs the owner account');
    const info = statSync(options.file);
    if (!info.isFile() || info.size > MAX_PRESENTATION_BYTES * 2)
      throw new Error(
        `the presentation file must be a regular file of at most ${MAX_PRESENTATION_BYTES * 2} bytes`,
      );
    let presentation: unknown;
    try {
      presentation = JSON.parse(readFileSync(options.file, 'utf8'));
    } catch {
      throw new Error('the presentation file is not valid JSON');
    }
    const sha = presentationSha256(presentation);
    const value = formatAnchor(sha);
    const token = await mandateToken(options.tokenId);
    const checked = await checkAttestationForToken({
      reader,
      registry,
      network: 'Testnet',
      token,
      presentation,
      requirement: options.requirement ?? {
        maxAgeSeconds: 3600,
        statements: [{ type: 'minAge', years: 18 }, { type: 'idNotExpired' }],
      },
      anchor: value,
      owner: config.ownerAccount,
    });
    if (checked.agentStatus !== 'Active' || checked.agentOwner !== config.ownerAccount)
      throw new Error(
        'the agent is not an Active agent of the owner account that sends this: nothing was sent',
      );
    if (checked.decoded.status !== 'valid') {
      const failed = checked.decoded.checks
        .filter((c) => c.result === 'fail')
        .map((c) => `${c.name}${c.detail === undefined ? '' : ` (${c.detail})`}`);
      throw new Error(
        `the presentation does not pass attest check: ${failed.join(', ') || 'no presentation'}. Nothing was sent`,
      );
    }
    const result = await setMetadata(
      token,
      Uint8Array.from(Buffer.from(value, 'latin1')),
      options.dryRun === true,
      ATTESTATION_KEY,
    );
    return { ...result, token, value, presentationSha256: sha };
  }

  /** The attestation anchor stored on an agent now (read at the last finalized block), as text, or null when there is none. */
  async function attestationOf(tokenId?: string): Promise<{
    token: string;
    block: { height: string; hash: string };
    value: string | null;
  }> {
    const token = await mandateToken(tokenId);
    const block = await reader.finalizedBlock();
    const { record } = await readMetadata(reader, registry, token, ATTESTATION_KEY, block.hash);
    return { token, block: { height: block.height, hash: block.hash }, value: anchorText(record.valueHex) };
  }

  /**
   * Writes an owner mandate on the agent token. The value must parse, and must name the owner account that sends it: a
   * mandate that names anyone else would never be enforced (the gate reads it as stale), so it is refused here.
   */
  async function setMandate(options: {
    value: string;
    tokenId?: string;
    dryRun?: boolean;
  }): Promise<(TxResult | DryRunResult) & { token: string; value: string }> {
    const parsed = parseMandate(options.value);
    if (!parsed.ok) throw new Error(`not a valid mandate: ${parsed.why}`);
    if (parsed.mandate.owner !== config.ownerAccount)
      throw new Error('the mandate names another owner than the owner account that sends it');
    const token = await mandateToken(options.tokenId);
    const result = await setMetadata(
      token,
      Uint8Array.from(Buffer.from(options.value, 'latin1')),
      options.dryRun === true,
    );
    return { ...result, token, value: options.value };
  }

  /**
   * Clears the mandate. The agent registry has no entrypoint that removes a metadata entry (observed: its entrypoints
   * are register, setMetadata, setExternalReference, revoke and the reads), but it accepts an empty value, and the gate
   * reads an empty value as no mandate. With `expired`, an explicitly expired mandate is written instead (it is read as
   * expired and refused under "enforce", so it is not the same as no constraint).
   */
  async function clearMandate(
    options: { tokenId?: string; dryRun?: boolean; expired?: boolean } = {},
  ): Promise<(TxResult | DryRunResult) & { token: string; value: string }> {
    if (!config.ownerAccount) throw new Error('clearing a mandate needs the owner account');
    const value =
      options.expired === true
        ? buildMandate({ owner: config.ownerAccount, net: defaultNamespace, max: 0, exp: 1 })
        : '';
    const token = await mandateToken(options.tokenId);
    const result = await setMetadata(
      token,
      Uint8Array.from(Buffer.from(value, 'latin1')),
      options.dryRun === true,
    );
    return { ...result, token, value };
  }

  /**
   * Sets the agent's card: `agent_uri` and `metadata_hash`, in ONE transaction (CIS-8004.setAgentURI replaces both). The
   * hash is the SHA-256 of the card file's bytes. Nothing is sent unless the bytes the URL serves right now hash to the same
   * value (fetched with every limit of the card fetcher: https only, public addresses only, at most 2 redirects, 300 KB, 5
   * seconds), because a hash that the served card does not match makes the badge fail from the first moment. It also refuses
   * a card that is not a JSON object, or whose badge extension does not name this token. The node is asked first, always.
   */
  async function setCard(options: {
    uri: string;
    file: string;
    tokenId?: string;
    dryRun?: boolean;
    fetchCard?: CardFetcher;
  }): Promise<(TxResult | DryRunResult) & { token: string; uri: string; metadataHash: string }> {
    if (new TextEncoder().encode(options.uri).length > 4096)
      throw new Error('the agent_uri may not exceed 4096 bytes');
    const info = statSync(options.file);
    if (!info.isFile() || info.size > CARD_LIMITS.maxBytes)
      throw new Error(`the card file must be a regular file of at most ${CARD_LIMITS.maxBytes} bytes`);
    const fileBytes = new Uint8Array(readFileSync(options.file));
    const metadataHash = sha256Hex(fileBytes);
    const token = await mandateToken(options.tokenId);

    const parsed = parseAgentCard(fileBytes);
    if (!parsed.ok) throw new Error(`the card file is not usable: ${parsed.why}`);
    const named = parsed.fields.badge?.tokenAddress;
    const expected = badgeShort(registry, token);
    const namedToken = named === undefined || named === null ? null : parseTokenAddress(named);
    if (namedToken === null || !namedToken.ok || namedToken.short !== expected)
      throw new Error(
        `the card's badge extension does not name this token (${expected}): the badge would fail, so nothing was sent`,
      );

    const got = await (options.fetchCard ?? createCardFetcher())(options.uri);
    if (!got.ok)
      throw new Error(
        `the card could not be fetched from ${options.uri} (${got.error}: ${got.detail}). Publish it first. Nothing was sent`,
      );
    const served = sha256Hex(got.bytes);
    if (served !== metadataHash)
      throw new Error(
        `the bytes served at ${options.uri} hash to ${served}, not to the file's ${metadataHash}. Host the file exactly as it is, byte for byte. Nothing was sent`,
      );

    const hashBytes = (metadataHash.match(/../g) ?? []).map((h) => parseInt(h, 16));
    const result = await send(
      'CIS-8004',
      'setAgentURI',
      { token_id: token, agent_uri: { Some: [options.uri] }, metadata_hash: { Some: [hashBytes] } },
      options.dryRun === true,
    );
    return { ...result, token, uri: options.uri, metadataHash };
  }

  /**
   * Rotates the agent from this key to a new one, owner continuity kept, in four steps, each one asked of the node as a
   * dry run first and then sent. It stops at the first dry run that is rejected and at the first transaction that fails. Between the steps the agent is resolvable under
   * one of the two keys:
   *   1. the new key signs a binding proof for the owner (nothing is sent)
   *   2. the owner submits it: both keys are now bound, the agent still stands behind the old key
   *   3. the agent is repointed at the new key (setExternalReference)
   *   4. the old key's binding is revoked
   * `afterStep` is called after every step, with its name, so the caller can print the state and the gate's verdicts.
   */
  async function rotate(options: {
    newKeyFile: string;
    namespace?: string;
    afterStep?: (step: RotationStep) => Promise<void>;
  }): Promise<RotationReport> {
    keyed();
    if (!config.ownerAccount) throw new Error('rotating needs the owner account');
    const namespace = options.namespace ?? defaultNamespace;
    const next = createOps({ ...config, keyFile: options.newKeyFile, namespace });
    const report: RotationReport = {
      namespace,
      oldKey: account!.address,
      newKey: next.evmAddress!,
      steps: [],
    };
    const done = async (step: RotationStep): Promise<void> => {
      report.steps.push(step);
      await options.afterStep?.(step);
    };
    const refuseUnless = (result: TxResult | DryRunResult, what: string): void => {
      if ('dryRun' in result && result.outcome !== 'success')
        throw new Error(`the node would reject ${what}: ${result.detail}. Nothing was sent for it`);
    };

    // before anything: the state the rotation starts from
    const before = await status(namespace);
    if (before.key === null || before.key.status !== 'Active' || before.key.owner !== config.ownerAccount)
      throw new Error(`the old key is not Active under ${namespace} for the owner account`);
    if (
      before.agent === null ||
      before.agent.status !== 'Active' ||
      before.agent.owner !== config.ownerAccount
    )
      throw new Error('no Active agent of the owner account stands behind the old key');
    const token = before.agent.tokenId;
    const target = await next.status(namespace);
    const alreadyBound =
      target.key !== null && target.key.status === 'Active' && target.key.owner === config.ownerAccount;
    if (target.key !== null && !alreadyBound)
      throw new Error(
        `the new key is already bound under ${namespace}, but not Active for the owner account`,
      );
    report.token = token;

    // 1 and 2: the proof and its submission (skipped when the owner already holds the new key Active)
    if (alreadyBound) {
      await done({ step: 'proof', note: 'skipped: the new key is already Active for the owner account' });
      await done({ step: 'submit', note: 'skipped: the new key is already Active for the owner account' });
    } else {
      const proof = await next.signProof(namespace);
      await done({
        step: 'proof',
        note: 'the new key signed a binding proof for the owner account; nothing was sent',
      });
      const dry = await submitProof(proof, { dryRun: true });
      refuseUnless(dry, 'the binding of the new key');
      await done({ step: 'submit-dry-run', dryRun: dry });
      const sent = await submitProof(proof);
      await done({ step: 'submit', tx: sent });
    }

    // 3: the agent points at the new key
    const dry3 = await next.setExternalReference(namespace, { tokenId: token, dryRun: true });
    refuseUnless(dry3, 'repointing the agent');
    await done({ step: 'repoint-dry-run', dryRun: dry3 });
    const sent3 = await next.setExternalReference(namespace, { tokenId: token });
    await done({ step: 'repoint', tx: sent3 });

    // 4: the old key's binding is revoked
    const dry4 = await revokeKey(namespace, { dryRun: true });
    refuseUnless(dry4, 'revoking the old key');
    await done({ step: 'revoke-dry-run', dryRun: dry4 });
    const sent4 = await revokeKey(namespace);
    await done({ step: 'revoke', tx: sent4 });
    return report;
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
    signProof,
    mandateOf,
    setMandate,
    clearMandate,
    setCard,
    setAttestation,
    attestationOf,
    rotate,
  };
}

/** One step of a rotation, as reported to the caller. A step with `dryRun` only asked the node; one with `tx` was sent. */
export interface RotationStep {
  step: 'proof' | 'submit-dry-run' | 'submit' | 'repoint-dry-run' | 'repoint' | 'revoke-dry-run' | 'revoke';
  note?: string;
  dryRun?: DryRunResult | TxResult;
  tx?: TxResult;
}

export interface RotationReport {
  namespace: string;
  oldKey: string;
  newKey: string;
  token?: string;
  steps: RotationStep[];
}
