// allegedly key status: the state of one EVM public key in the CIS-8 key registry of a network, and the agent behind it, at one
// finalized block, under the trusted modules of that network. Unlike `bind status` it reads mainnet too, pins a block on request,
// and refuses a registry whose module it does not trust.
import {
  ChainReadError,
  NETWORK_CONFIGS,
  readKeyStatus,
  type ConfiguredNetworkName,
  type NamespaceView,
} from '@allegedly-autonomous/core';
import { parseBindingProofFile } from '@allegedly-autonomous/binding';
import { publicKeyToAddress } from 'viem/accounts';
import { EXIT, LIMITS, UsageError, readJson, type Command } from '../command.js';
import { loadAgentAccount, namespacesToCheck, parseOptions, publicKeyOption, usageFrom } from './bind.js';
import { printable, safeJson, safeLines } from '../printable.js';

const USAGE = `allegedly key status (--public-key <hex> | --proof <proof.json> | --key-file <path>) [--network testnet|mainnet] [--namespaces <list> | --chain-id <n>] [--block <hash>] [--prior-token <hex>] [--json]

Shows whether an EVM public key is bound in the CIS-8 key registry of a network, and which agent stands behind it, at one
finalized block, in every namespace it checks (eip155:<chain id>, then the legacy eip155; the chain id defaults to 84532 on
testnet and 1 on mainnet). The module that runs each registry is read at that block and compared with the trusted set built in for the
network: a registry that runs another module is not read from, and the verdict is module_untrusted. --block pins a finalized block.
The registry is keyed by public key: an EVM address alone cannot be looked up. Nothing is sent to a chain.
Exit code 0 means the key is accepted (accountable), 1 means it is not or the chain could not be read, 2 means bad usage.`;

const short = (hex: string): string => hex.slice(0, 12);

export const keyCommand: Command = {
  name: 'key',
  summary: 'Look up an EVM public key in the CIS-8 key registry (testnet or mainnet, read only)',
  usage: USAGE,
  async run(args, ctx) {
    const [sub, ...rest] = args;
    if (sub === undefined || sub === '--help' || sub === '-h' || sub === 'help') {
      ctx.stdout(`${USAGE}\n`);
      return sub === undefined ? EXIT.usage : EXIT.ok;
    }
    if (sub !== 'status') throw new UsageError(`unknown key subcommand ${printable(sub, 40)}: use status`);
    const { values, positionals } = parseOptions(rest, {
      'public-key': { type: 'string' },
      proof: { type: 'string' },
      'key-file': { type: 'string' },
      network: { type: 'string' },
      namespaces: { type: 'string' },
      'chain-id': { type: 'string' },
      block: { type: 'string' },
      'prior-token': { type: 'string' },
      json: { type: 'boolean' },
    });
    if (values.help) {
      ctx.stdout(`${USAGE}\n`);
      return EXIT.ok;
    }
    if (positionals.length > 0)
      throw new UsageError(
        'key status takes the key by --public-key, --proof or --key-file. The registry is keyed by public key, so an EVM address alone cannot be looked up',
      );
    const given = [values['public-key'], values.proof, values['key-file']].filter((v) => v !== undefined);
    if (given.length !== 1) throw new UsageError('give exactly one of --public-key, --proof and --key-file');
    const networkName = values.network ?? 'testnet';
    if (networkName !== 'testnet' && networkName !== 'mainnet')
      throw new UsageError('the network must be testnet or mainnet');
    const network = NETWORK_CONFIGS[networkName as ConfiguredNetworkName];
    if (values['prior-token'] !== undefined && !/^[0-9a-f]{16}$/.test(values['prior-token']))
      throw new UsageError('--prior-token must be 16 lowercase hex characters');
    if (values.block !== undefined && !/^[0-9a-f]{64}$/.test(values.block))
      throw new UsageError('--block must be a 64 character lowercase hex block hash');

    let key: { compressed: string; uncompressed?: string };
    let proofNamespace: string | undefined;
    if (values['public-key'] !== undefined) key = publicKeyOption(values['public-key']);
    else if (values.proof !== undefined) {
      let proof;
      try {
        proof = parseBindingProofFile(
          await readJson(ctx, values.proof, 'the proof', LIMITS.bindingFileBytes),
        );
      } catch (error) {
        throw usageFrom(error);
      }
      key = publicKeyOption(proof.publicKey);
      proofNamespace = proof.request.namespace;
    } else {
      const account = await loadAgentAccount(ctx, values['key-file']);
      key = publicKeyOption(account.publicKey);
    }
    const address = key.uncompressed === undefined ? null : publicKeyToAddress(`0x${key.uncompressed}`);
    // the chain id defaults to the network's: Base Sepolia on testnet, Ethereum on mainnet
    const withDefault =
      values.namespaces === undefined && values['chain-id'] === undefined && networkName === 'mainnet'
        ? { ...values, 'chain-id': '1' }
        : values;
    const namespaces = namespacesToCheck(withDefault, ctx.env, proofNamespace);

    const reader = ctx.makeReader(ctx.env, network.name);
    let status;
    try {
      const block = values.block === undefined ? undefined : await reader.blockInfo(values.block);
      if (block !== undefined && !block.finalized) {
        ctx.stderr('that block is not finalized: only a finalized block can be pinned\n');
        return EXIT.refused;
      }
      status = await readKeyStatus({
        reader,
        registry: network.registry,
        publicKey: key.compressed,
        namespaces,
        trustedModules: network.trustedModules,
        ...(block !== undefined ? { block } : {}),
        ...(values['prior-token'] !== undefined ? { priorToken: values['prior-token'] } : {}),
      });
    } catch (error) {
      ctx.stderr(
        `the registry could not be read: ${error instanceof ChainReadError ? error.kind : 'unknown error'}\n`,
      );
      return EXIT.refused;
    }
    const accepted = status.verdict.decision === 'accept';
    if (values.json) {
      ctx.stdout(
        `${safeJson(
          JSON.stringify(
            {
              network: network.name,
              evmAddress: address,
              publicKeyCompressed: key.compressed,
              block: { height: status.block.height, hash: status.block.hash },
              modules: status.modules,
              namespaces,
              views: status.views,
              selected: status.decoded?.selected ?? null,
              verdict: status.verdict,
              context: status.context,
            },
            null,
            2,
          ),
        )}\n`,
      );
      return accepted ? EXIT.ok : EXIT.refused;
    }
    const describe = (v: NamespaceView): string => {
      const binding = v.key === null ? 'not bound' : `${v.key.status}, owned by ${v.key.owner}`;
      const agent =
        v.agent === null
          ? 'no agent linked'
          : `agent token ${v.agent.tokenId}, ${v.agent.status}, owned by ${v.agent.owner}`;
      return `${binding}; ${agent}`;
    };
    const width = Math.max(...namespaces.map((n) => n.length));
    const lines = [
      `key          ${address ?? '(address not shown: a compressed key was given)'}  public key ${key.compressed}`,
      `network      ${network.name}`,
      `block        height ${status.block.height}, hash ${short(status.block.hash)}... (finalized${values.block === undefined ? ', the last one' : ', pinned'})`,
      ...(status.modules ?? []).map(
        (m) =>
          `module       ${m.registry} runs ${short(m.moduleRef)}...  ${m.trusted ? 'trusted' : 'NOT in the trusted set'}`,
      ),
      ...status.views.map((v) => `  ${v.namespace.padEnd(width)}  ${describe(v)}`),
      `selected     ${status.decoded?.selected == null ? 'none' : `${status.decoded.selected.namespace}, token ${status.decoded.selected.tokenId}, owner ${status.decoded.selected.keyOwner}`}`,
      `verdict      ${status.verdict.decision}: ${status.verdict.reason}`,
    ];
    if (status.verdict.reason === 'binding_conflict')
      lines.push(
        `conflict     ${status.verdict.detail.records.map((r) => `${r.namespace}: ${r.owner} (${r.status})`).join('; ')}`,
      );
    if (status.context !== null)
      lines.push(
        `context      token ${status.context.token} was ${status.context.classification}${status.context.reason ? ` (reason: ${printable(status.context.reason, 120)})` : ''}`,
      );
    // every character that reaches the terminal passes the guard, whatever built the line (printable() is only the first layer)
    ctx.stdout(safeLines(`${lines.join('\n')}\n`));
    return accepted ? EXIT.ok : EXIT.refused;
  },
};
