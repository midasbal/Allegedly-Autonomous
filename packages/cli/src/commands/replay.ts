import { parseArgs } from 'node:util';
import {
  assertAnyReceiptShape,
  createSettlementChecker,
  replay,
  type ReplayReport,
} from '@allegedly-autonomous/core';
import { EXIT, LIMITS, UsageError, readJson, type Command } from '../command.js';

const USAGE = `allegedly replay <receipt.json> [--evm-rpc <url>] [--json] [--no-recorder-check]

Replays a receipt: recomputes the payment digest and signer, re-reads every chain read at the pinned
finalized block and compares the bytes, checks finality, genesis and module references, re-evaluates the
verdict and the pin, and verifies the recorder signature. For a signed receipt it also resolves the
recorder's own key at the same block (recorder.accountable), which costs a few more reads; skip that with
--no-recorder-check. With --evm-rpc (or AA_EVM_RPC_URL) it also confirms that a settlement addendum used
this authorization's nonce.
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
    const report = await replay(receipt, {
      reader: ctx.makeReader(ctx.env),
      recorderAccountability: values['no-recorder-check'] !== true,
      ...(rpc ? { settlementChecker: createSettlementChecker(httpUrl(rpc)) } : {}),
    });
    ctx.stdout(values.json ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
    return report.ok ? EXIT.ok : EXIT.refused;
  },
};
