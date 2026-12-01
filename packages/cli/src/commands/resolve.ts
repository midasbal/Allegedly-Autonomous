import { parseArgs } from 'node:util';
import { privateKeyToAccount } from 'viem/accounts';
import {
  DEFAULT_POLICY,
  finalizeReceipt,
  parsePolicy,
  parseRequirements,
  recorderFromAccount,
  resolve,
  type Hex,
  type Policy,
  type Recorder,
  type X402Requirements,
} from '@allegedly-autonomous/core';
import { EXIT, LIMITS, UsageError, readJson, readLimited, type Command } from '../command.js';
import type { CliContext } from '../context.js';

const USAGE = `allegedly resolve <payment.json> --requirements <requirements.json> [--policy <policy.json>] [--out <receipt.json>] [--prior-token <hex>] [--now <unix seconds>]

Resolves the accountable Concordium agent behind an x402 EVM payment and prints a receipt.
payment.json is the decoded x402 PaymentPayload, or the base64 PAYMENT-SIGNATURE header text.
If AA_RECORDER_KEY_FILE names a key file, the receipt is signed by that recorder key.
Exit code 0 means accepted, 1 means refused, 2 means bad usage.`;

/** Accepts a PaymentPayload as JSON, or the base64 form carried in the PAYMENT-SIGNATURE header. */
export function decodePaymentText(text: string): unknown {
  const trimmed = text.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // fall through to base64
  }
  try {
    return JSON.parse(Buffer.from(trimmed, 'base64').toString('utf8'));
  } catch {
    throw new UsageError('the payment file is neither JSON nor a base64 encoded JSON payload');
  }
}

/**
 * Loads the recorder key from the file named by AA_RECORDER_KEY_FILE. The key is held only in this
 * function's scope and is never logged. Errors never include the key or any part of the file.
 */
async function loadRecorder(ctx: CliContext): Promise<Recorder | undefined> {
  const keyFile = ctx.env['AA_RECORDER_KEY_FILE'];
  if (!keyFile) return undefined;
  let key: string;
  try {
    key = (await ctx.readText(keyFile, LIMITS.keyFileBytes)).trim();
  } catch {
    throw new UsageError('AA_RECORDER_KEY_FILE is set but the file cannot be read');
  }
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new UsageError('the recorder key file must contain one 0x-prefixed 32-byte hex key');
  }
  try {
    return recorderFromAccount(privateKeyToAccount(key as Hex));
  } catch {
    throw new UsageError('the recorder key file does not hold a valid secp256k1 key');
  }
}

function asUsageError(error: unknown): UsageError {
  return error instanceof UsageError
    ? error
    : new UsageError(error instanceof Error ? error.message : String(error));
}

export const resolveCommand: Command = {
  name: 'resolve',
  summary: 'Resolve the accountable agent behind an x402 payment and print a receipt',
  usage: USAGE,
  async run(args, ctx) {
    let parsed;
    try {
      parsed = parseArgs({
        args,
        allowPositionals: true,
        options: {
          requirements: { type: 'string' },
          policy: { type: 'string' },
          out: { type: 'string' },
          'prior-token': { type: 'string' },
          now: { type: 'string' },
          help: { type: 'boolean' },
        },
      });
    } catch (error) {
      throw asUsageError(error);
    }
    const { values, positionals } = parsed;
    if (values.help) {
      ctx.stdout(`${USAGE}\n`);
      return EXIT.ok;
    }
    const paymentPath = positionals[0];
    if (!paymentPath || !values.requirements)
      throw new UsageError('a payment file and --requirements are required');
    if (values['prior-token'] !== undefined && !/^[0-9a-f]{16}$/.test(values['prior-token'])) {
      throw new UsageError('--prior-token must be 16 lowercase hex characters');
    }
    if (values.now !== undefined && !/^[0-9]{1,15}$/.test(values.now)) {
      throw new UsageError('--now must be unix seconds (up to 15 digits)');
    }

    const paymentPayload = decodePaymentText(
      await readLimited(ctx, paymentPath, 'the payment', LIMITS.inputBytes),
    );
    let requirements: X402Requirements;
    let policy: Policy;
    try {
      requirements = parseRequirements(
        await readJson(ctx, values.requirements, 'requirements', LIMITS.inputBytes),
      );
      policy = values.policy
        ? parsePolicy(await readJson(ctx, values.policy, 'the policy', LIMITS.inputBytes))
        : DEFAULT_POLICY;
    } catch (error) {
      throw asUsageError(error);
    }
    const recorder = await loadRecorder(ctx);

    const resolution = await resolve({
      paymentPayload,
      requirements,
      policy,
      reader: ctx.makeReader(ctx.env),
      ...(recorder ? { recorder: { address: recorder.address } } : {}),
      ...(values['prior-token'] !== undefined ? { priorToken: values['prior-token'] } : {}),
      ...(values.now !== undefined ? { nowUnix: Number(values.now) } : {}),
    });
    const receipt = await finalizeReceipt(resolution.body, recorder ? { recorder } : {});

    const text = `${JSON.stringify(receipt, null, 2)}\n`;
    if (values.out) await ctx.writeText(values.out, text);
    else ctx.stdout(text);

    const v = resolution.verdict;
    const detail =
      'detail' in v
        ? ` (${typeof v.detail === 'string' ? v.detail : `${v.detail.field}: expected ${v.detail.expected}, got ${v.detail.got}`})`
        : '';
    const block = resolution.body.chain
      ? ` at finalized block ${resolution.body.chain.block.hash.slice(0, 12)}`
      : '';
    ctx.stderr(
      `${v.decision}: ${v.reason}${detail}${block}\nreceipt id ${receipt.id}${recorder ? `, signed by ${recorder.address}` : ', unsigned'}\n`,
    );
    return v.decision === 'accept' ? EXIT.ok : EXIT.refused;
  },
};
