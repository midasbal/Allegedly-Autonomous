import { parseArgs } from 'node:util';
import {
  ATTESTATION_KEY,
  ChainReadError,
  NETWORK_CONFIGS,
  attestationNonce,
  badgeShort,
  buildPresentation,
  checkAttestationForToken,
  firstFailure,
  formatAnchor,
  parseAttestationRequirement,
  parseTokenAddress,
  presentationSha256,
  statementsFor,
  ymdOfUnix,
  type AttestationRequirement,
  type ConfiguredNetworkName,
} from '@allegedly-autonomous/core';
import { EXIT, UsageError, readJson, readLimited, type Command } from '../command.js';

const USAGE = `allegedly attest build --token <token> --owner <account> --cred-id <96 hex> --cred-number <n> --identity-index <n>
                       --identity-file <path> --seed-file <path> --requirement-file <path> --out <path>
                       [--identity-provider <n>] [--context-block <hash>] [--network testnet|mainnet] [--json]
allegedly attest check <presentation.json> --token <token> [--requirement-file <path>] [--owner <account>] [--block <hash>]
                       [--network testnet|mainnet] [--json]

An owner attestation proves facts about the owner's own Concordium identity (their age, that their ID document has not expired,
the country they live in) with a verifiable presentation, and anchors the presentation's hash on the agent token (key
${ATTESTATION_KEY}, value v=1;sha256=<64 hex>). A seller that asks for one checks it at the block it pinned for the payment.
It proves that the owner's credential makes the statements and that the owner's account anchored the presentation. It does not
prove a verified human: a testnet identity is self-asserted.

build makes the presentation, headless, on the owner's machine. The nonce is SHA-256 of
allegedly-autonomous/owner-attestation/v1|<token address>|<owner account>, the resource id is the token address, and the context
block is a finalized block (default: the last one). The proof can only be made for true statements: if the identity does not
satisfy one, build says so and writes nothing. The seed and the identity file are read and never printed or written. It does
not send anything to the chain: the owner anchors the printed hash with \`ops attest set\`.

check runs every check the gate runs, at one finalized block, and leaves out only the payment: the hash against the anchor on
the chain, the proof, the credential's status, the account, the nonce and resource id, the context block, its age, and each
required statement. <token> is the token id (16 hex), the badge (Base58) or its CAIP-19 form. Without --requirement-file the
requirement is "an age of 18, an unexpired ID document" with a one-hour context. Exit code 0: it would be accepted. 1: it would
not. 2: bad usage.`;

const DEFAULT_REQUIREMENT: AttestationRequirement = {
  maxAgeSeconds: 3600,
  statements: [{ type: 'minAge', years: 18 }, { type: 'idNotExpired' }],
};
const MAX_PRESENTATION_FILE = 65_536;

function tokenOf(text: string, name: ConfiguredNetworkName): string {
  if (/^[0-9a-f]{16}$/.test(text)) return text;
  const network = NETWORK_CONFIGS[name];
  const named = parseTokenAddress(text);
  if (!named.ok)
    throw new UsageError('the token must be 16 hex characters, a Base58 badge or a CAIP-19 token address');
  const registry = network.registry.agentRegistry;
  if (
    named.contract.index !== String(registry.index) ||
    named.contract.subindex !== String(registry.subindex)
  )
    throw new UsageError(`that badge is for another registry than the ${name} agent registry`);
  return named.tokenId;
}

const networkOf = (value: string | undefined): ConfiguredNetworkName => {
  const name = value ?? 'testnet';
  if (name !== 'testnet' && name !== 'mainnet')
    throw new UsageError('the network must be testnet or mainnet');
  return name;
};
const integer = (value: string | undefined, name: string): number => {
  if (value === undefined || !/^(0|[1-9][0-9]{0,9})$/.test(value))
    throw new UsageError(`${name} must be a whole number`);
  return Number(value);
};

async function requirementOf(
  ctx: Parameters<Command['run']>[1],
  path: string | undefined,
): Promise<AttestationRequirement> {
  if (path === undefined) return DEFAULT_REQUIREMENT;
  const parsed = parseAttestationRequirement(await readJson(ctx, path, 'the requirement file', 4096));
  if (!parsed.ok) throw new UsageError(`the requirement file is not usable: ${parsed.why}`);
  return parsed.requirement;
}

async function build(args: string[], ctx: Parameters<Command['run']>[1]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        token: { type: 'string' },
        owner: { type: 'string' },
        'cred-id': { type: 'string' },
        'cred-number': { type: 'string' },
        'identity-index': { type: 'string' },
        'identity-provider': { type: 'string' },
        'identity-file': { type: 'string' },
        'seed-file': { type: 'string' },
        'requirement-file': { type: 'string' },
        'context-block': { type: 'string' },
        out: { type: 'string' },
        network: { type: 'string' },
        json: { type: 'boolean' },
        help: { type: 'boolean' },
      },
    });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const v = parsed.values;
  if (v.help) {
    ctx.stdout(`${USAGE}\n`);
    return EXIT.ok;
  }
  if (parsed.positionals.length > 0) throw new UsageError('attest build takes options only');
  for (const name of [
    'token',
    'owner',
    'cred-id',
    'cred-number',
    'identity-index',
    'identity-file',
    'seed-file',
    'requirement-file',
    'out',
  ] as const)
    if (v[name] === undefined) throw new UsageError(`attest build needs --${name}`);
  const networkName = networkOf(v.network);
  const network = NETWORK_CONFIGS[networkName];
  const token = tokenOf(v.token!, networkName);
  if (!/^[1-9A-HJ-NP-Za-km-z]{50}$/.test(v.owner!))
    throw new UsageError('--owner must be a Concordium account address');
  if (!/^[0-9a-f]{96}$/.test(v['cred-id']!))
    throw new UsageError('--cred-id must be 96 lowercase hex characters');
  if (v['context-block'] !== undefined && !/^[0-9a-f]{64}$/.test(v['context-block']))
    throw new UsageError('--context-block must be a 64 character lowercase hex block hash');
  const credNumber = integer(v['cred-number'], '--cred-number');
  const identityIndex = integer(v['identity-index'], '--identity-index');
  const identityProvider =
    v['identity-provider'] === undefined ? 0 : integer(v['identity-provider'], '--identity-provider');
  const requirement = await requirementOf(ctx, v['requirement-file']);
  const identity = (await readJson(ctx, v['identity-file']!, 'the identity file', 262_144)) as {
    attributeList?: unknown;
  };
  if (typeof identity !== 'object' || identity === null || identity.attributeList === undefined)
    throw new UsageError('the identity file has no attributeList');
  const seedPhrase = await readLimited(ctx, v['seed-file']!, 'the seed file', 4096);

  const reader = ctx.makeReader(ctx.env, networkName);
  let block;
  let parameters;
  try {
    block =
      v['context-block'] === undefined
        ? await reader.finalizedBlock()
        : await reader.blockInfo(v['context-block']);
    if (!block.finalized) throw new UsageError('the context block is not finalized');
    if (reader.cryptographicParameters === undefined)
      throw new UsageError('this reader cannot read the cryptographic parameters');
    parameters = await reader.cryptographicParameters(block.hash);
  } catch (error) {
    if (error instanceof UsageError) throw error;
    ctx.stderr(
      `the chain could not be read: ${error instanceof ChainReadError ? error.kind : 'unknown error'}\n`,
    );
    return EXIT.refused;
  }
  const tokenAddress = badgeShort(network.registry, token);
  const createdYmd = ymdOfUnix(Math.floor(Date.parse(block.slotTime) / 1000));
  let presentation: unknown;
  try {
    presentation = buildPresentation({
      seedPhrase,
      network: networkName === 'mainnet' ? 'Mainnet' : 'Testnet',
      attributeList: identity.attributeList,
      identityProvider,
      identityIndex,
      credNumber,
      credId: v['cred-id']!,
      tokenAddress,
      ownerAccount: v.owner!,
      contextBlockHash: block.hash,
      statements: statementsFor(requirement, createdYmd),
      globalContext: parameters as never,
    });
  } catch (error) {
    // the SDK's own text is not printed: it can name what could not be proved. The statements asked for are the cause.
    void error;
    ctx.stderr(
      'the presentation could not be made: the identity does not satisfy a statement the requirement asks for, or the credential, identity index or seed do not match. Nothing was written\n',
    );
    return EXIT.refused;
  }
  const text = `${JSON.stringify(presentation)}\n`;
  try {
    await ctx.writeText(v.out!, text, { exclusive: true });
  } catch {
    throw new UsageError(`cannot write ${v.out} (it must not exist already)`);
  }
  const sha = presentationSha256(presentation);
  const summary = {
    out: v.out,
    bytes: text.length,
    presentationSha256: sha,
    anchor: { key: ATTESTATION_KEY, value: formatAnchor(sha) },
    token,
    tokenAddress,
    owner: v.owner,
    nonce: attestationNonce(tokenAddress, v.owner!),
    contextBlock: { hash: block.hash, height: block.height, slotTime: block.slotTime },
    requirement,
  };
  if (v.json) ctx.stdout(`${JSON.stringify(summary, null, 2)}\n`);
  else
    ctx.stdout(
      [
        `presentation  ${v.out} (${text.length} bytes)`,
        `sha256        ${sha}`,
        `anchor        ${ATTESTATION_KEY} = ${formatAnchor(sha)}`,
        `agent token   ${token} (${tokenAddress})`,
        `owner         ${v.owner}`,
        `context block height ${block.height}, ${block.hash.slice(0, 12)}..., slot time ${block.slotTime}`,
        'Anchor it with: ops attest set --file <presentation> (it checks the file first).',
        '',
      ].join('\n'),
    );
  return EXIT.ok;
}

async function check(args: string[], ctx: Parameters<Command['run']>[1]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        token: { type: 'string' },
        owner: { type: 'string' },
        'requirement-file': { type: 'string' },
        block: { type: 'string' },
        network: { type: 'string' },
        json: { type: 'boolean' },
        help: { type: 'boolean' },
      },
    });
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  const v = parsed.values;
  if (v.help) {
    ctx.stdout(`${USAGE}\n`);
    return EXIT.ok;
  }
  if (parsed.positionals.length !== 1) throw new UsageError('give exactly one presentation file');
  if (v.token === undefined) throw new UsageError('attest check needs --token');
  if (v.block !== undefined && !/^[0-9a-f]{64}$/.test(v.block))
    throw new UsageError('--block must be a 64 character lowercase hex block hash');
  if (v.owner !== undefined && !/^[1-9A-HJ-NP-Za-km-z]{50}$/.test(v.owner))
    throw new UsageError('--owner must be a Concordium account address');
  const networkName = networkOf(v.network);
  const network = NETWORK_CONFIGS[networkName];
  const token = tokenOf(v.token, networkName);
  const requirement = await requirementOf(ctx, v['requirement-file']);
  const presentation = await readJson(ctx, parsed.positionals[0]!, 'the presentation', MAX_PRESENTATION_FILE);

  const reader = ctx.makeReader(ctx.env, networkName);
  let result;
  try {
    result = await checkAttestationForToken({
      reader,
      registry: network.registry,
      network: networkName === 'mainnet' ? 'Mainnet' : 'Testnet',
      token,
      presentation,
      requirement,
      ...(v.block !== undefined ? { blockHash: v.block } : {}),
      ...(v.owner !== undefined ? { owner: v.owner } : {}),
    });
  } catch (error) {
    ctx.stderr(
      `the chain could not be read: ${error instanceof ChainReadError ? error.kind : 'unknown error'}\n`,
    );
    return EXIT.refused;
  }
  const d = result.decoded;
  if (v.json) ctx.stdout(`${JSON.stringify(result, null, 2)}\n`);
  else {
    const lines = [
      `agent token   ${token} (${result.tokenAddress}), ${result.agentStatus ?? 'not found'}`,
      `owner         ${result.owner ?? '(none)'}`,
      `block         height ${result.block.height}, ${result.block.hash.slice(0, 12)}... (finalized), slot time ${result.block.slotTime}`,
      `anchor        ${result.anchor ?? '(none)'}   (${result.anchorSource})`,
      `presentation  ${d.presentationSha256 ?? '(none)'}`,
      ...d.checks.map(
        (c) =>
          `  ${c.name.padEnd(24)} ${c.result.toUpperCase()}${c.detail === undefined ? '' : `  (${c.detail})`}`,
      ),
      `ATTESTATION   ${d.status.toUpperCase()}${d.status === 'invalid' ? ` (first failure: ${firstFailure(d)})` : ''}`,
      '',
    ];
    ctx.stdout(lines.join('\n'));
  }
  return d.status === 'valid' ? EXIT.ok : EXIT.refused;
}

export const attestCommand: Command = {
  name: 'attest',
  summary: 'build or check an owner attribute attestation (age, ID document, country)',
  usage: USAGE,
  async run(args, ctx) {
    const [sub, ...rest] = args;
    if (sub === undefined || sub === '--help') {
      ctx.stdout(`${USAGE}\n`);
      return sub === undefined ? EXIT.usage : EXIT.ok;
    }
    if (sub === 'build') return build(rest, ctx);
    if (sub === 'check') return check(rest, ctx);
    throw new UsageError('attest takes build or check');
  },
};
