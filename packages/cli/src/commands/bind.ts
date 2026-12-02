// allegedly bind: the agent-side commands for binding an EVM key to a Concordium account in the CIS-8 key registry.
//
//   bind request   build a binding request file for a Concordium account
//   bind sign      the agent signs a request with its own key and writes a proof file
//   bind verify    the owner checks a proof file independently of any web page
//   bind status    show the key's binding and the agent behind it at the last finalized block
//
// The canonical bytes are always built here, by packages/binding, from the structured request. No command accepts
// bytes or hex to sign, and no command takes a key as an argument or prints one.
import { parseArgs } from 'node:util';
import { privateKeyToAccount, publicKeyToAddress, type PrivateKeyAccount } from 'viem/accounts';
import {
  BindingFormatError,
  buildBindingRequestFile,
  canonicalBytesFor,
  canonicalSha256,
  checkBindingProof,
  isAccountAddress,
  parseBindingProofFile,
  parseBindingRequestFile,
  proofChecksPass,
  signBindingRequest,
  type BindingRequestFile,
  type ProofCheck,
} from '@allegedly-autonomous/binding';
import {
  ChainReadError,
  DEFAULT_POLICY,
  NETWORKS,
  bytesToHex,
  classifyContext,
  compressPublicKey,
  decide,
  hexToBytes,
  readAgentByExternalReference,
  readAgentOf,
  readOwnerOfKey,
  type AgentRecord,
  type ChainReader,
  type Hex,
  type NetworkName,
  type RegistryAddresses,
} from '@allegedly-autonomous/core';
import { EXIT, LIMITS, UsageError, readJson, type Command } from '../command.js';
import type { CliContext } from '../context.js';

const USAGE = `allegedly bind <request|sign|verify|status> [options]

  allegedly bind request --account <concordium account> --label <text> [--network testnet] [--out <request.json>]
      Builds a binding request: which Concordium account the agent's key is to be bound to, on which network, in
      which key registry. The file carries no key. Give it to the agent.

  allegedly bind sign <request.json> --out <proof.json> [--key-file <path>] [--network testnet] [--expect-account <account>] [--yes]
      The agent signs the request with its own EVM key. The key is read from --key-file or AA_AGENT_KEY_FILE (a path,
      never the key itself). It prints a summary and asks for a yes unless --yes is given. A signed proof is
      permanent consent: whoever holds it can bind this key to the account it names, at any time, with no further
      signature. Give it only to the owner of that account.

  allegedly bind verify <proof.json> [--account <concordium account>] [--network testnet] [--chain] [--json]
      The owner's own check of a proof, made independently of any web page: recomputes the canonical bytes, their
      sha256, the key the signature recovers to and the address, and compares the network, the registry, the namespace
      and the scheme. With --chain it also reads the registry at a finalized block and shows the key's current state.

  allegedly bind status (--public-key <hex> | --proof <proof.json> | --key-file <path>) [--prior-token <hex>] [--expect-owner <account>] [--json]
      Shows the key's binding and the agent that stands behind it at the last finalized block. The registry is keyed
      by public key, so an EVM address alone is not enough. When no agent stands behind the key, --prior-token names
      the agent that used to, and the output says whether it was revoked, transferred or unlinked; --expect-owner is the
      owner that relationship referred to (by default the key's current owner).

Exit code 0 means success, 1 means a check failed, 2 means bad usage or unsafe input.`;

const NETWORK_ORDER = Object.keys(NETWORKS).join(', ');
// a run of 64 or more hex digits is a private key or raw bytes. It is never echoed back.
const KEY_SHAPED = /[0-9a-fA-F]{64}/;
const RAW_HEX = /^(0x)?[0-9a-fA-F]{8,}$/;

function usageFrom(error: unknown): UsageError {
  return error instanceof UsageError
    ? error
    : new UsageError(error instanceof Error ? error.message : 'invalid input');
}

function parseOptions<O extends Record<string, { type: 'string' | 'boolean' }>>(args: string[], options: O) {
  try {
    return parseArgs({ args, allowPositionals: true, options: { ...options, help: { type: 'boolean' } } });
  } catch (error) {
    throw usageFrom(error);
  }
}

interface Network {
  name: NetworkName;
  genesisHash: string;
  registry: RegistryAddresses;
}

/** Resolves a network name to its genesis hash and trusted registries, or refuses. The name is never echoed. */
function networkOf(name: string | undefined): Network {
  const wanted = name ?? 'testnet';
  if (Object.hasOwn(NETWORKS, wanted)) {
    const n = NETWORKS[wanted as NetworkName];
    return { name: wanted as NetworkName, genesisHash: n.genesisHash, registry: n.registry };
  }
  if (wanted === 'mainnet')
    throw new UsageError('no trusted registry is deployed on mainnet, so nothing can be bound there');
  throw new UsageError(`unknown network; the networks this build trusts are: ${NETWORK_ORDER}`);
}

function accountOption(value: string | undefined, flag: string): string | undefined {
  if (value === undefined) return undefined;
  if (!isAccountAddress(value)) throw new UsageError(`${flag} is not a valid Concordium account address`);
  return value;
}

function requestFrom(value: unknown): BindingRequestFile {
  try {
    return parseBindingRequestFile(value);
  } catch (error) {
    throw error instanceof BindingFormatError ? new UsageError(error.message) : usageFrom(error);
  }
}

/** Refuses a request that is not for this network or names a registry this build does not trust. */
function requireTrusted(request: BindingRequestFile, network: Network): void {
  if (request.genesisHash !== network.genesisHash)
    throw new UsageError(`the request is not for ${network.name}: its genesis hash is a different chain's`);
  const trusted = network.registry.keyRegistry;
  if (
    BigInt(request.keyRegistry.index) !== BigInt(trusted.index) ||
    BigInt(request.keyRegistry.subindex) !== BigInt(trusted.subindex)
  )
    throw new UsageError(
      `the request names the key registry ${request.keyRegistry.index},${request.keyRegistry.subindex}, which is not the trusted ${network.name} registry ${trusted.index},${trusted.subindex}`,
    );
}

/**
 * Loads the agent's EVM key from a file. The key is held only in the returned account. No message produced here ever
 * contains the key or any part of the file.
 */
async function loadAgentAccount(ctx: CliContext, flag: string | undefined): Promise<PrivateKeyAccount> {
  const path = flag ?? ctx.env['AA_AGENT_KEY_FILE'];
  if (!path)
    throw new UsageError('the agent key file is required: pass --key-file <path> or set AA_AGENT_KEY_FILE');
  if (/^(0x)?[0-9a-fA-F]{40,}$/.test(path))
    throw new UsageError(
      'that looks like a key, not a path. Put the key in a private file and give the path of the file; the key is never taken on the command line',
    );
  let text: string;
  try {
    text = (await ctx.readText(path, LIMITS.keyFileBytes)).trim();
  } catch {
    throw new UsageError(
      'the agent key file cannot be read (it must be a regular file of at most 4096 bytes)',
    );
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(text))
    throw new UsageError('the agent key file must contain one 0x-prefixed 32-byte hex key');
  try {
    return privateKeyToAccount(text as Hex);
  } catch {
    throw new UsageError('the agent key file does not hold a valid secp256k1 key');
  }
}

export function formatChecks(checks: readonly ProofCheck[], ok: boolean): string {
  const width = Math.max(...checks.map((c) => c.name.length));
  const lines = checks.map(
    (c) => `  ${c.result.toUpperCase().padEnd(4)}  ${c.name.padEnd(width)}  ${c.detail}`,
  );
  return `${lines.join('\n')}\nresult: ${ok ? 'PASS' : 'FAIL'}\n`;
}

const short = (hex: string): string => `${hex.slice(0, 12)}`;

// ---------------------------------------------------------------------------------------------------------------------

async function requestCommand(args: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseOptions(args, {
    account: { type: 'string' },
    network: { type: 'string' },
    label: { type: 'string' },
    out: { type: 'string' },
  });
  if (values.help) {
    ctx.stdout(`${USAGE}\n`);
    return EXIT.ok;
  }
  if (positionals.length > 0) throw new UsageError('bind request takes options only');
  const network = networkOf(values.network);
  const account = accountOption(values.account, '--account');
  if (account === undefined) throw new UsageError('--account is required');
  if (values.label === undefined)
    throw new UsageError('--label is required (a short name for the owner to recognise)');
  const now = ctx.now?.() ?? new Date();
  let request: BindingRequestFile;
  try {
    request = buildBindingRequestFile({
      concordiumAccount: account,
      genesisHash: network.genesisHash,
      keyRegistry: network.registry.keyRegistry,
      label: values.label,
      createdAt: `${now.toISOString().slice(0, 19)}Z`,
    });
  } catch (error) {
    throw error instanceof BindingFormatError ? new UsageError(error.message) : usageFrom(error);
  }
  const text = `${JSON.stringify(request, null, 2)}\n`;
  if (values.out === undefined) ctx.stdout(text);
  else {
    try {
      await ctx.writeText(values.out, text, { exclusive: true });
    } catch {
      throw new UsageError('cannot write the request file (it must not exist already)');
    }
    ctx.stderr(`wrote the binding request for ${account} on ${network.name} to ${values.out}\n`);
  }
  return EXIT.ok;
}

async function signCommand(args: string[], ctx: CliContext): Promise<number> {
  // Before anything is parsed: a key or raw bytes on the command line are refused, and never echoed back.
  if (args.some((a) => KEY_SHAPED.test(a)))
    throw new UsageError(
      'an argument looks like a key or raw bytes. The key is read from a file, and only a structured request is signed; bytes are never accepted',
    );
  const { values, positionals } = parseOptions(args, {
    'key-file': { type: 'string' },
    out: { type: 'string' },
    network: { type: 'string' },
    'expect-account': { type: 'string' },
    yes: { type: 'boolean' },
  });
  if (values.help) {
    ctx.stdout(`${USAGE}\n`);
    return EXIT.ok;
  }
  const path = positionals[0];
  if (path === undefined) throw new UsageError('a request file is required');
  if (positionals.length > 1) throw new UsageError('give exactly one request file');
  if (RAW_HEX.test(path))
    throw new UsageError('raw bytes cannot be signed; give a request file made by bind request');
  if (values.out === undefined) throw new UsageError('--out is required (where to write the proof)');
  const network = networkOf(values.network);
  const expectAccount = accountOption(values['expect-account'], '--expect-account');

  const request = requestFrom(await readJson(ctx, path, 'the request', LIMITS.bindingFileBytes));
  requireTrusted(request, network);
  if (expectAccount !== undefined && request.concordiumAccount !== expectAccount)
    throw new UsageError(
      `the request names ${request.concordiumAccount}, not the expected account ${expectAccount}. Nothing was signed`,
    );
  const account = await loadAgentAccount(ctx, values['key-file']);
  const canonical = canonicalBytesFor(request, account.publicKey.slice(2).toLowerCase());

  ctx.stdout(
    [
      'BINDING SUMMARY (read this before signing)',
      `  agent EVM address     ${account.address}`,
      `  Concordium account    ${request.concordiumAccount}`,
      `  network               ${network.name} (genesis ${short(request.genesisHash)}...)`,
      `  key registry          ${request.keyRegistry.index},${request.keyRegistry.subindex}`,
      `  namespace / scheme    ${request.namespace} / ${request.scheme}`,
      `  label (not signed)    ${request.label}`,
      `  message               ${canonical.length} bytes, sha256 ${canonicalSha256(canonical)}`,
      '  Signing is permanent consent: whoever holds the proof can bind this key to that account at any time.',
      '',
    ].join('\n'),
  );
  if (values.yes !== true) {
    let agreed = false;
    if (ctx.confirm === undefined)
      throw new UsageError('there is no terminal to ask on; pass --yes to sign without asking');
    try {
      agreed = await ctx.confirm('Type "yes" to sign this binding: ');
    } catch {
      throw new UsageError('there is no terminal to ask on; pass --yes to sign without asking');
    }
    if (!agreed) {
      ctx.stderr('not confirmed, nothing was signed\n');
      return EXIT.refused;
    }
  }

  const proof = await signBindingRequest(request, account);
  // The proof is checked by the independent verifier before it is written, so a bug cannot produce a bad file.
  const checks = await checkBindingProof(proof, {
    genesisHash: network.genesisHash,
    keyRegistry: network.registry.keyRegistry,
    account: request.concordiumAccount,
  });
  if (!proofChecksPass(checks))
    throw new Error('the signed proof failed its own check, so it was not written');
  try {
    await ctx.writeText(values.out, `${JSON.stringify(proof, null, 2)}\n`, { exclusive: true });
  } catch {
    throw new UsageError('cannot write the proof file (it must not exist already)');
  }
  ctx.stderr(`wrote the proof to ${values.out}\n`);
  return EXIT.ok;
}

async function readChainState(
  reader: ChainReader,
  network: Network,
  compressedHex: string,
  priorToken?: string,
  expectedOwner?: string,
) {
  const block = await reader.finalizedBlock();
  const [owner, agent] = await Promise.all([
    readOwnerOfKey(reader, network.registry, compressedHex, block.hash),
    readAgentByExternalReference(reader, network.registry, compressedHex, block.hash),
  ]);
  const decision = decide({ key: owner.record, agent: agent.record, policy: DEFAULT_POLICY });
  let explained: AgentRecord | null = agent.record;
  if (decision.verdict.decision === 'refuse' && explained === null && priorToken !== undefined) {
    try {
      explained = (await readAgentOf(reader, network.registry, priorToken, block.hash)).record;
    } catch {
      explained = null;
    }
  }
  const context =
    decision.verdict.decision === 'refuse' && explained !== null
      ? {
          token: explained.tokenId,
          // Which owner the relationship refers to decides between "transferred" and "unlinked": the owner the caller
          // expects, or else the key's current owner.
          classification: classifyContext({
            record: explained,
            referenceOwner: expectedOwner ?? owner.record?.owner ?? null,
          }),
          reason: explained.revocationReason,
        }
      : null;
  return { block, key: owner.record, agent: agent.record, verdict: decision.verdict, context };
}

async function verifyCommand(args: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseOptions(args, {
    account: { type: 'string' },
    network: { type: 'string' },
    chain: { type: 'boolean' },
    json: { type: 'boolean' },
  });
  if (values.help) {
    ctx.stdout(`${USAGE}\n`);
    return EXIT.ok;
  }
  const path = positionals[0];
  if (path === undefined) throw new UsageError('a proof file is required');
  if (positionals.length > 1) throw new UsageError('give exactly one proof file');
  const network = networkOf(values.network);
  const account = accountOption(values.account, '--account');
  const value = await readJson(ctx, path, 'the proof', LIMITS.bindingFileBytes);

  const checks = await checkBindingProof(value, {
    genesisHash: network.genesisHash,
    keyRegistry: network.registry.keyRegistry,
    ...(account === undefined ? {} : { account }),
  });
  const extra: ProofCheck[] = [];
  let state: Awaited<ReturnType<typeof readChainState>> | undefined;
  if (values.chain === true) {
    let proof;
    try {
      proof = parseBindingProofFile(value);
    } catch {
      proof = undefined;
    }
    if (proof === undefined) {
      extra.push({
        name: 'chain',
        result: 'skip',
        detail: 'the file is not a proof, so there is no key to look up',
      });
    } else {
      const reader = ctx.makeReader(ctx.env);
      try {
        const genesis = await reader.genesisHash();
        extra.push({
          name: 'chain.genesis',
          result: genesis === proof.request.genesisHash ? 'pass' : 'fail',
          detail:
            genesis === proof.request.genesisHash
              ? 'the node is on the network the proof names'
              : 'the node is on a different network than the proof names',
        });
        const compressed = bytesToHex(compressPublicKey(hexToBytes(`0x${proof.publicKey}`)));
        state = await readChainState(reader, network, compressed);
        const at = `at finalized block ${short(state.block.hash)} (height ${state.block.height})`;
        const named = proof.request.concordiumAccount;
        let detail: string;
        let result: ProofCheck['result'] = 'warn';
        if (state.key === null) detail = `the key is not bound ${at}: the proof has not been submitted`;
        else if (state.key.owner !== named)
          detail = `the key is ${state.key.status} and owned by ${state.key.owner}, not the named account ${at}`;
        else if (state.key.status !== 'Active')
          detail = `the key is bound to the named account but ${state.key.status} ${at}`;
        else {
          result = 'pass';
          detail = `the key is bound and Active under the named account ${at}`;
        }
        extra.push({ name: 'chain.binding', result, detail });
      } catch (error) {
        extra.push({
          name: 'chain',
          result: 'fail',
          detail: `the registry could not be read: ${error instanceof ChainReadError ? error.kind : 'unknown'}`,
        });
      }
    }
  }
  const all = [...checks, ...extra];
  const ok = proofChecksPass(all);
  if (values.json) ctx.stdout(`${JSON.stringify({ ok, checks: all }, null, 2)}\n`);
  else ctx.stdout(formatChecks(all, ok));
  return ok ? EXIT.ok : EXIT.refused;
}

/** Reads a public key given as 0x-optional hex: 130 characters (uncompressed) or 66 (compressed). */
function publicKeyOption(text: string): { compressed: string; uncompressed?: string } {
  const hex = text.replace(/^0x/i, '').toLowerCase();
  if (/^[0-9a-f]{40}$/.test(hex))
    throw new UsageError(
      'that is an EVM address. The registry is keyed by public key, and an address does not determine one: give the public key, the proof file or the key file',
    );
  if (/^04[0-9a-f]{128}$/.test(hex))
    return { compressed: bytesToHex(compressPublicKey(hexToBytes(`0x${hex}`))), uncompressed: hex };
  if (/^0[23][0-9a-f]{64}$/.test(hex)) return { compressed: hex };
  throw new UsageError('--public-key must be 66 hex characters (compressed) or 130 (uncompressed)');
}

async function statusCommand(args: string[], ctx: CliContext): Promise<number> {
  const { values, positionals } = parseOptions(args, {
    'public-key': { type: 'string' },
    proof: { type: 'string' },
    'key-file': { type: 'string' },
    network: { type: 'string' },
    'prior-token': { type: 'string' },
    'expect-owner': { type: 'string' },
    json: { type: 'boolean' },
  });
  if (values.help) {
    ctx.stdout(`${USAGE}\n`);
    return EXIT.ok;
  }
  const expectedOwner = accountOption(values['expect-owner'], '--expect-owner');
  if (positionals.length > 0) {
    // a bare argument is most likely an address: explain why it cannot work, without echoing it
    throw new UsageError(
      'bind status takes the key by --public-key, --proof or --key-file. The registry is keyed by public key, so an EVM address alone cannot be looked up',
    );
  }
  const given = [values['public-key'], values.proof, values['key-file']].filter((v) => v !== undefined);
  if (given.length !== 1) throw new UsageError('give exactly one of --public-key, --proof and --key-file');
  if (values['prior-token'] !== undefined && !/^[0-9a-f]{16}$/.test(values['prior-token']))
    throw new UsageError('--prior-token must be 16 lowercase hex characters');
  const network = networkOf(values.network);

  let key: { compressed: string; uncompressed?: string };
  if (values['public-key'] !== undefined) key = publicKeyOption(values['public-key']);
  else if (values.proof !== undefined) {
    let proof;
    try {
      proof = parseBindingProofFile(await readJson(ctx, values.proof, 'the proof', LIMITS.bindingFileBytes));
    } catch (error) {
      throw usageFrom(error);
    }
    key = publicKeyOption(proof.publicKey);
  } else {
    const account = await loadAgentAccount(ctx, values['key-file']);
    key = publicKeyOption(account.publicKey);
  }
  const address = key.uncompressed === undefined ? null : publicKeyToAddress(`0x${key.uncompressed}`);

  let state: Awaited<ReturnType<typeof readChainState>>;
  try {
    state = await readChainState(
      ctx.makeReader(ctx.env),
      network,
      key.compressed,
      values['prior-token'],
      expectedOwner,
    );
  } catch (error) {
    ctx.stderr(
      `the registry could not be read: ${error instanceof ChainReadError ? error.kind : 'unknown error'}\n`,
    );
    return EXIT.refused;
  }
  const out = {
    network: network.name,
    evmAddress: address,
    publicKeyCompressed: key.compressed,
    block: { height: state.block.height, hash: state.block.hash },
    binding: state.key,
    agent: state.agent,
    verdict: state.verdict,
    context: state.context,
  };
  if (values.json) {
    ctx.stdout(`${JSON.stringify(out, null, 2)}\n`);
    return EXIT.ok;
  }
  const lines = [
    `key          ${address ?? '(address not shown: a compressed key was given)'}  public key ${key.compressed}`,
    `network      ${network.name}`,
    `block        height ${state.block.height}, hash ${short(state.block.hash)}... (last finalized)`,
    `binding      ${state.key === null ? 'not bound' : `${state.key.status}, owned by ${state.key.owner}`}`,
    `agent        ${
      state.agent === null
        ? 'none linked to this key'
        : `token ${state.agent.tokenId}, ${state.agent.status}, owned by ${state.agent.owner}`
    }`,
    `verdict      ${state.verdict.decision}: ${state.verdict.reason}`,
  ];
  if (state.context !== null) {
    lines.push(
      `context      token ${state.context.token} was ${state.context.classification}${state.context.reason ? ` (reason: ${state.context.reason.slice(0, 120)})` : ''}`,
    );
  }
  ctx.stdout(`${lines.join('\n')}\n`);
  return EXIT.ok;
}

const SUBCOMMANDS: Record<string, (args: string[], ctx: CliContext) => Promise<number>> = {
  request: requestCommand,
  sign: signCommand,
  verify: verifyCommand,
  status: statusCommand,
};

export const bindCommand: Command = {
  name: 'bind',
  summary: 'Bind an agent key to a Concordium account: request, sign, verify, status',
  usage: USAGE,
  async run(args, ctx) {
    const [sub, ...rest] = args;
    if (sub === undefined) throw new UsageError('a bind subcommand is required');
    if (sub === '--help' || sub === '-h' || sub === 'help') {
      ctx.stdout(`${USAGE}\n`);
      return EXIT.ok;
    }
    if (!Object.hasOwn(SUBCOMMANDS, sub)) throw new UsageError('unknown bind subcommand');
    return (SUBCOMMANDS[sub] as (args: string[], ctx: CliContext) => Promise<number>)(rest, ctx);
  },
};
