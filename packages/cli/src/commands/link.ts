// allegedly link check: the two-way link between a CIS-8004 agent and an ERC-8004 agent. Read only.
import {
  ChainReadError,
  ERC8004_IDENTITY_REGISTRIES,
  NETWORK_CONFIGS,
  checkLink,
  createEvmCaller,
  tokenFromText,
  type ConfiguredNetworkName,
  type LinkReport,
} from '@allegedly-autonomous/core';
import { createCardFetcher } from '@allegedly-autonomous/core/node';
import { EXIT, UsageError, type Command } from '../command.js';
import { parseOptions } from './bind.js';
import { printable, safeJson, safeLines } from '../printable.js';

const DEFAULT_EVM_RPC = 'https://sepolia.base.org';

const USAGE = `allegedly link check <cis8004 token> [--network testnet] [--evm-rpc <url>] [--evm-finality latest|safe|finalized] [--json]

Checks the two-way link between a CIS-8004 agent (Concordium) and the ERC-8004 agent its card lists, in both directions, and
prints both sides:
  1. the CIS-8004 agent is Active and stands behind a CIS-8 key that is bound to its owner (the gate's own check);
  2. its card, whose hash the owner pinned on the Concordium chain, lists an ERC-8004 agent in a registry this software trusts
     (Base Sepolia: ${ERC8004_IDENTITY_REGISTRIES['84532']});
  3. on that registry the ERC-8004 agent's wallet is the address of the same key (the registry only takes a wallet that signed
     for it);
  4. the document at the ERC-8004 agent's tokenURI lists the CIS-8004 agent.
It says nothing about who owns the ERC-8004 agent token. <token> is the token id (16 hex characters), the badge, or its CAIP-19 form.
The Concordium side is read at one finalized block. The EVM side is read at one block of the node, by its hash (--evm-finality, default
finalized: a freshly registered agent is not finalized yet, and --evm-finality safe or latest reads sooner), and that node is trusted.
--evm-rpc defaults to AA_EVM_RPC_URL, then ${DEFAULT_EVM_RPC}.
Exit code 0 means the link holds in both directions, 1 means it does not, 2 means bad usage.`;

export function formatLinkReport(report: LinkReport): string {
  const lines = [
    `token         ${report.token} (${report.network})`,
    '',
    `CIS-8004 side, Concordium ${report.network}, finalized block ${report.cis.block.height} ${report.cis.block.hash.slice(0, 12)}...`,
    `  agent       ${report.cis.status ?? 'not found'}${report.cis.owner === null ? '' : `, owned by ${report.cis.owner}`}`,
    `  card        ${report.cis.agentUri === null ? '(none)' : printable(report.cis.agentUri)}`,
    `  key         ${report.cis.key === null ? '(none)' : `${report.cis.key.namespace}, address ${report.cis.key.address}`}`,
  ];
  if (report.evm !== null) {
    lines.push('', `ERC-8004 side, EVM chain ${report.evm.chainId}, block ${report.evm.block.number}`);
    for (const side of report.erc)
      lines.push(
        `  agent ${side.agentId}  in ${side.registry}`,
        `    owner     ${side.owner ?? '(not found)'}  (the link proves nothing about this account)`,
        `    wallet    ${side.wallet ?? '(none)'}`,
        `    tokenURI  ${side.tokenUri === null ? '(none)' : printable(side.tokenUri)}`,
      );
  }
  const width = Math.max(...report.checks.map((c) => c.name.length));
  lines.push(
    '',
    ...report.checks.map(
      (c) => `  ${c.result.toUpperCase().padEnd(4)}  ${c.name.padEnd(width)}  ${printable(c.detail, 300)}`,
    ),
    `result: ${report.ok ? 'LINKED' : 'NOT LINKED'}`,
    '',
    report.notice,
  );
  return `${lines.join('\n')}\n`;
}

export const linkCommand: Command = {
  name: 'link',
  summary: 'Check the two-way link between a CIS-8004 agent and an ERC-8004 agent (read only)',
  usage: USAGE,
  async run(args, ctx) {
    const [sub, ...rest] = args;
    if (sub === undefined || sub === '--help' || sub === '-h' || sub === 'help') {
      ctx.stdout(`${USAGE}\n`);
      return sub === undefined ? EXIT.usage : EXIT.ok;
    }
    if (sub !== 'check') throw new UsageError(`unknown link subcommand ${printable(sub, 40)}: use check`);
    const { values, positionals } = parseOptions(rest, {
      network: { type: 'string' },
      'evm-rpc': { type: 'string' },
      'evm-finality': { type: 'string' },
      json: { type: 'boolean' },
    });
    if (values.help) {
      ctx.stdout(`${USAGE}\n`);
      return EXIT.ok;
    }
    if (positionals.length !== 1) throw new UsageError('give exactly one CIS-8004 token');
    const networkName = values.network ?? 'testnet';
    if (networkName !== 'testnet')
      throw new UsageError(
        'link check supports testnet only: the trusted ERC-8004 registry is on Base Sepolia',
      );
    const network = NETWORK_CONFIGS[networkName as ConfiguredNetworkName];
    const finality = values['evm-finality'] ?? 'finalized';
    if (finality !== 'latest' && finality !== 'safe' && finality !== 'finalized')
      throw new UsageError('--evm-finality must be latest, safe or finalized');
    const rpc = values['evm-rpc'] ?? (ctx.env['AA_EVM_RPC_URL'] || DEFAULT_EVM_RPC);
    try {
      const url = new URL(rpc);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('protocol');
    } catch {
      throw new UsageError('the EVM RPC endpoint must be an http or https URL');
    }
    const named = tokenFromText(positionals[0]!, network);
    if (!named.ok) throw new UsageError(named.why);

    const reader = ctx.makeReader(ctx.env, network.name);
    let report: LinkReport;
    try {
      report = await checkLink({
        reader: reader.session?.() ?? reader,
        network,
        evm: (ctx.makeEvm ?? createEvmCaller)(rpc, finality),
        token: named.token,
        fetchCard: ctx.fetchCard ?? createCardFetcher(),
        ...(ctx.now ? { nowUnix: Math.floor(ctx.now().getTime() / 1000) } : {}),
      });
    } catch (error) {
      ctx.stderr(
        `a chain could not be read: ${error instanceof ChainReadError ? error.kind : 'unknown error'}\n`,
      );
      return EXIT.refused;
    }
    // every character that reaches the terminal passes the guard, whatever built the line (printable() is only the first layer)
    ctx.stdout(
      values.json ? `${safeJson(JSON.stringify(report, null, 2))}\n` : safeLines(formatLinkReport(report)),
    );
    return report.ok ? EXIT.ok : EXIT.refused;
  },
};
