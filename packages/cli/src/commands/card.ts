import { parseArgs } from 'node:util';
import {
  ChainReadError,
  NETWORK_CONFIGS,
  checkAgentCard,
  parseTokenAddress,
  type CardEvidence,
  type ConfiguredNetworkName,
} from '@allegedly-autonomous/core';
import { createCardFetcher } from '@allegedly-autonomous/core/node';
import { EXIT, UsageError, type Command } from '../command.js';

const USAGE = `allegedly card check <token> [--network testnet|mainnet] [--block <hash>] [--json]

Checks the agent card of a CIS-8004 agent, off the payment path. <token> is the token id (16 hex characters), the badge
(the Base58 token address) or its canonical CAIP-19 form. It reads the agent at one finalized block, fetches its agent_uri
(https only, public addresses only, at most 2 redirects, 300 KB, 5 seconds), hashes the raw bytes served and compares them
with the on-chain metadata_hash, reads the card as untrusted input, and says whether the badge holds: the agent is Active, the
hashes match, and the card's badge extension names this token.

The result is evidence from one fetch. It is not reproducible from the chain and it is never an input to a payment verdict.
A valid badge does not mean that anyone has been identity-verified.
Exit code 0 means the badge is valid, 1 that it is not, 2 bad usage.`;

const clip = (text: string | null, max = 100): string =>
  text === null ? '(none)' : text.length > max ? `${text.slice(0, max)}...` : text;

/** The lines a person reads. Card text is untrusted: it has already been refused if it held control or invisible characters. */
export function formatCardEvidence(e: CardEvidence): string {
  const lines = [
    `token         ${e.token}`,
    `badge         ${e.badgeString.short}   (${e.badgeString.caip19})`,
    `block         height ${e.block.height}, hash ${e.block.hash.slice(0, 12)}... (finalized)`,
    `agent         ${e.agentStatus ?? 'not found'}`,
    `agent_uri     ${e.agentUri ?? '(none)'}`,
    `on-chain hash ${e.metadataHash ?? '(none)'}`,
    `served hash   ${e.servedSha256 ?? '(nothing fetched)'}${e.match === null ? '' : e.match ? '   MATCH' : '   DOES NOT MATCH'}`,
    e.fetch.ok
      ? `fetch         ok, ${e.fetch.bytes} bytes, ${e.fetch.redirects} redirect(s)${e.fetch.finalUrl !== e.agentUri ? `, final URL ${e.fetch.finalUrl}` : ''}`
      : `fetch         not done: ${e.fetch.error ?? 'no fetch'} (${e.fetch.detail ?? ''})`,
  ];
  if (e.card !== null) {
    lines.push(
      `card name     ${clip(e.card.name)}`,
      `x402Support   ${e.card.x402Support === null ? '(not stated)' : String(e.card.x402Support)}`,
      `services      ${e.card.services.length === 0 ? '(none)' : e.card.services.map((s) => `${clip(s.name, 30)} ${clip(s.endpoint, 80)}`).join('; ')}`,
      `registrations ${e.card.registrations.length === 0 ? '(none)' : e.card.registrations.map((r) => `${String(r.agentId)} @ ${clip(r.agentRegistry, 60)}`).join('; ')}`,
      `badge in card ${e.card.badge === null ? '(none)' : `${e.card.badge.form} form, names ${clip(e.card.badge.tokenAddress, 80)}`}`,
    );
  }
  for (const issue of e.cardIssues) lines.push(`card issue    ${issue}`);
  lines.push(
    `BADGE         ${e.badge.valid ? 'VALID' : 'NOT VALID'}${e.badge.issues.length === 0 ? '' : `: ${e.badge.issues.join('; ')}`}`,
    '',
    e.notice,
  );
  return `${lines.join('\n')}\n`;
}

export const cardCommand: Command = {
  name: 'card',
  summary: 'Check the agent card and badge of a CIS-8004 agent (off the payment path)',
  usage: USAGE,
  async run(args, ctx) {
    const [sub, ...rest] = args;
    if (sub === undefined || sub === '--help' || sub === '-h') {
      ctx.stdout(`${USAGE}\n`);
      return sub === undefined ? EXIT.usage : EXIT.ok;
    }
    if (sub !== 'check') throw new UsageError(`unknown card subcommand ${sub.slice(0, 40)}: use check`);
    let parsed;
    try {
      parsed = parseArgs({
        args: rest,
        allowPositionals: true,
        options: {
          network: { type: 'string' },
          block: { type: 'string' },
          json: { type: 'boolean' },
          help: { type: 'boolean' },
        },
      });
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
    const { values, positionals } = parsed;
    if (values.help) {
      ctx.stdout(`${USAGE}\n`);
      return EXIT.ok;
    }
    if (positionals.length !== 1) throw new UsageError('give exactly one token');
    const name = values.network ?? 'testnet';
    if (name !== 'testnet' && name !== 'mainnet')
      throw new UsageError('the network must be testnet or mainnet');
    const network = NETWORK_CONFIGS[name as ConfiguredNetworkName];
    if (values.block !== undefined && !/^[0-9a-f]{64}$/.test(values.block))
      throw new UsageError('--block must be a 64 character lowercase hex block hash');

    const text = positionals[0]!;
    let token: string;
    if (/^[0-9a-f]{16}$/.test(text)) token = text;
    else {
      const named = parseTokenAddress(text);
      if (!named.ok)
        throw new UsageError(
          'the token must be 16 hex characters, a Base58 badge or a CAIP-19 token address',
        );
      const registry = network.registry.agentRegistry;
      if (
        named.contract.index !== String(registry.index) ||
        named.contract.subindex !== String(registry.subindex)
      )
        throw new UsageError(
          `that badge is for another registry than the ${name} agent registry ${registry.index},${registry.subindex}`,
        );
      if (named.chain !== null && named.chain !== `ccd:${network.genesisHash.slice(0, 32)}`)
        throw new UsageError(`that badge is for another network than ${name}`);
      token = named.tokenId;
    }

    const reader = ctx.makeReader(ctx.env, network.name);
    const session = reader.session?.();
    let evidence: CardEvidence;
    try {
      evidence = await checkAgentCard({
        reader: session ?? reader,
        registry: network.registry,
        genesisHash: network.genesisHash,
        token,
        ...(values.block !== undefined ? { blockHash: values.block } : {}),
        fetchCard: ctx.fetchCard ?? createCardFetcher(),
        ...(ctx.now ? { nowUnix: Math.floor(ctx.now().getTime() / 1000) } : {}),
      });
    } catch (error) {
      ctx.stderr(
        `the chain could not be read: ${error instanceof ChainReadError ? error.kind : 'unknown error'}\n`,
      );
      return EXIT.refused;
    }
    ctx.stdout(values.json ? `${JSON.stringify(evidence, null, 2)}\n` : formatCardEvidence(evidence));
    return evidence.badge.valid ? EXIT.ok : EXIT.refused;
  },
};
