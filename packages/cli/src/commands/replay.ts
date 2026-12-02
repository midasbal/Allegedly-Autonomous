import { parseArgs } from 'node:util';
import {
  assertAnyReceiptShape,
  createSettlementChecker,
  networkByGenesis,
  parseTrustedModules,
  replay,
  type ReplayReport,
  type TrustedModules,
} from '@allegedly-autonomous/core';
import { EXIT, LIMITS, UsageError, readJson, type Command } from '../command.js';

const USAGE = `allegedly replay <receipt.json> [--evm-rpc <url>] [--json] [--no-recorder-check] [--trusted-modules <file>]

Replays a receipt: recomputes the payment digest and signer, re-reads every chain read at the pinned
finalized block and compares the bytes, checks finality, genesis and module references, re-evaluates the
verdict and the pin, and verifies the recorder signature. For a signed receipt it also resolves the
recorder's own key at the same block (recorder.accountable), which costs a few more reads; skip that with
--no-recorder-check. With --evm-rpc (or AA_EVM_RPC_URL) it also confirms that a settlement addendum used
this authorization's nonce.
For a v2 receipt, modules.trusted compares the module of each registry with this verifier's trusted set (the one built
in for the network, or --trusted-modules <file>). A module outside it is a warning, not a failure, because every read is
still checked byte for byte.
Exit code 0 means no check failed (skipped and warned checks are listed), 1 means a check failed, 2 means bad usage.`;

export function formatReport(report: ReplayReport): string {
  const width = Math.max(...report.checks.map((c) => c.name.length));
  const lines = report.checks.map(
    (c) => `  ${c.result.toUpperCase().padEnd(4)}  ${c.name.padEnd(width)}  ${c.detail}`,
  );
  return (
    [`receipt ${report.receiptId || '(unknown)'}`, ...lines, `result: ${report.ok ? 'PASS' : 'FAIL'}`].join(
      '\n',
    ) + '\n'
  );
}

function httpUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new UsageError('the EVM RPC endpoint must be an http or https URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new UsageError('the EVM RPC endpoint must be an http or https URL');
  }
  return value;
}

export const replayCommand: Command = {
  name: 'replay',
  summary: 'Replay a receipt against the chain and report each check',
  usage: USAGE,
  async run(args, ctx) {
    let parsed;
    try {
      parsed = parseArgs({
        args,
        allowPositionals: true,
        options: {
          'evm-rpc': { type: 'string' },
          json: { type: 'boolean' },
          'no-recorder-check': { type: 'boolean' },
          'trusted-modules': { type: 'string' },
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
    const path = positionals[0];
    if (!path) throw new UsageError('a receipt file is required');
    const receipt = await readJson(ctx, path, 'the receipt', LIMITS.receiptBytes);
    try {
      assertAnyReceiptShape(receipt);
    } catch (error) {
      throw new UsageError(error instanceof Error ? error.message : String(error));
    }
    const rpc = values['evm-rpc'] ?? ctx.env['AA_EVM_RPC_URL'];
    let trustedModules: TrustedModules | undefined;
    if (values['trusted-modules'] !== undefined) {
      try {
        trustedModules = parseTrustedModules(
          await readJson(ctx, values['trusted-modules'], 'the trusted modules', LIMITS.inputBytes),
        );
      } catch (error) {
        throw error instanceof UsageError
          ? error
          : new UsageError(error instanceof Error ? error.message : String(error));
      }
    }
    // the reader talks to the network the receipt names, so a mainnet receipt is replayed against mainnet
    const genesis = (receipt as { body?: { chain?: { genesisHash?: unknown } | null } }).body?.chain
      ?.genesisHash;
    const network = typeof genesis === 'string' ? networkByGenesis(genesis)?.name : undefined;
    const report = await replay(receipt, {
      reader: ctx.makeReader(ctx.env, network),
      recorderAccountability: values['no-recorder-check'] !== true,
      ...(trustedModules ? { trustedModules } : {}),
      ...(rpc ? { settlementChecker: createSettlementChecker(httpUrl(rpc)) } : {}),
    });
    ctx.stdout(values.json ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
    return report.ok ? EXIT.ok : EXIT.refused;
  },
};
