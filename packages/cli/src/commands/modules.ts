import { parseArgs } from 'node:util';
import {
  ChainReadError,
  NETWORK_CONFIGS,
  type BlockInfo,
  type ChainReader,
  isTrustedModule,
  parseTrustedModules,
  type ConfiguredNetworkName,
  type RegistryRole,
  type TrustedModules,
} from '@allegedly-autonomous/core';
import { EXIT, LIMITS, UsageError, readJson, type Command } from '../command.js';

const USAGE = `allegedly modules [--network testnet|mainnet] [--trusted-modules <file>] [--json]

Prints the module reference each registry runs now on a network (read at the last finalized block), and whether it is in
the trusted set. Use it to review a contract upgrade before adding the new reference to the trusted set. It only reads.
The trusted set is the one built in for the network, or the JSON file given with --trusted-modules (the same format as
AA_TRUSTED_MODULES_FILE: {"keyRegistry": [{"moduleRef": "<64 hex>", "note": "<where it came from>"}], "agentRegistry": [...]}).
Exit code 0 means every registry runs a trusted module, 1 means at least one does not, or the network is not the one the
node reports, 2 means bad usage.`;

const NAMES: Record<RegistryRole, string> = {
  keyRegistry: 'CIS-8 key registry',
  agentRegistry: 'CIS-8004 agent registry',
};

export const modulesCommand: Command = {
  name: 'modules',
  summary: 'Print the module each registry runs, and whether it is trusted',
  usage: USAGE,
  async run(args, ctx) {
    let parsed;
    try {
      parsed = parseArgs({
        args,
        allowPositionals: true,
        options: {
          network: { type: 'string' },
          'trusted-modules': { type: 'string' },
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
    if (positionals.length > 0) throw new UsageError('modules takes options only');
    const name = values.network ?? 'testnet';
    if (name !== 'testnet' && name !== 'mainnet')
      throw new UsageError('the network must be testnet or mainnet');
    const network = NETWORK_CONFIGS[name as ConfiguredNetworkName];
    let trusted: TrustedModules = network.trustedModules;
    if (values['trusted-modules'] !== undefined) {
      try {
        trusted = parseTrustedModules(
          await readJson(ctx, values['trusted-modules'], 'the trusted modules', LIMITS.inputBytes),
        );
      } catch (error) {
        throw error instanceof UsageError
          ? error
          : new UsageError(error instanceof Error ? error.message : String(error));
      }
    }

    const reader = ctx.makeReader(ctx.env, network.name);
    const session = reader.session?.();
    const source: ChainReader = session ?? reader;
    let rows: {
      role: RegistryRole;
      contract: string;
      moduleRef: string;
      trusted: boolean;
      note: string | null;
    }[];
    let block: BlockInfo;
    let genesis: string;
    try {
      genesis = await source.genesisHash();
      const pinned = await source.finalizedBlock();
      block = pinned;
      rows = await Promise.all(
        (['keyRegistry', 'agentRegistry'] as const).map(async (role) => {
          const contract = network.registry[role];
          const moduleRef = await source.moduleRefAt(contract, pinned.hash);
          const entry = trusted[role].find((m) => m.moduleRef === moduleRef);
          return {
            role,
            contract: `${contract.index},${contract.subindex}`,
            moduleRef,
            trusted: isTrustedModule(trusted, role, moduleRef),
            note: entry?.note ?? null,
          };
        }),
      );
    } catch (error) {
      ctx.stderr(
        `the node could not be read: ${error instanceof ChainReadError ? error.kind : 'unknown error'}\n`,
      );
      return EXIT.refused;
    }
    const nodes = session?.nodes() ?? [];
    const rightNetwork = genesis === network.genesisHash;

    if (values.json) {
      ctx.stdout(
        `${JSON.stringify({ network: network.name, genesisHash: genesis, expectedGenesisHash: network.genesisHash, block, nodes, registries: rows }, null, 2)}\n`,
      );
    } else {
      const lines = [
        `network      ${network.name}${rightNetwork ? '' : `  (the node reports genesis ${genesis}, not ${network.genesisHash}: this is not ${network.name})`}`,
        `block        height ${block.height}, hash ${block.hash.slice(0, 12)}... (last finalized)`,
        ...(nodes.length > 0
          ? [`node         ${nodes.map((n) => `${n.endpoint} (${n.transport})`).join(', ')}`]
          : []),
      ];
      for (const row of rows) {
        lines.push(
          `${NAMES[row.role]} ${row.contract}`,
          `  module     ${row.moduleRef}`,
          `  trusted    ${row.trusted ? `yes. ${row.note ?? ''}` : 'NO: not in the trusted set. Review the upgrade before adding it'}`,
        );
      }
      ctx.stdout(`${lines.join('\n')}\n`);
    }
    return rightNetwork && rows.every((r) => r.trusted) ? EXIT.ok : EXIT.refused;
  },
};
