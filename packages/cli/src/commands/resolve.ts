import { parseArgs } from 'node:util';
import { privateKeyToAccount } from 'viem/accounts';
import {
  DEFAULT_POLICY,
  finalizeReceipt,
  finalizeReceiptV2,
  parsePolicy,
  parsePolicyV2,
  parseRequirements,
  parseTrustedModules,
  recorderFromAccount,
  resolve,
  resolveV2,
  type Hex,
  type Policy,
  type TrustedModules,
  type Recorder,
  type VerdictV2,
  type X402Requirements,
} from '@allegedly-autonomous/core';
import { EXIT, LIMITS, UsageError, readJson, readLimited, type Command } from '../command.js';
import type { CliContext } from '../context.js';

const USAGE = `allegedly resolve <payment.json> --requirements <requirements.json> [--policy <policy.json>] [--out <receipt.json>] [--prior-token <hex>] [--now <unix seconds>] [--trusted-modules <file>] [--receipt-version 2|1]

Resolves the accountable Concordium agent behind an x402 EVM payment and prints a receipt.
The receipt is version 2 (a draft) unless --receipt-version 1 is given. Version 2 reads every namespace of the policy's
acceptNamespaces (default: eip155:<chain id> and the legacy eip155), checks that each registry runs a trusted module
(policy.modules: "refuse" by default, or "record"), and records which node answered. --trusted-modules <file> replaces
the built-in trusted set (see allegedly modules --help). Version 1 is the frozen legacy format: it reads the legacy
eip155 only and has no module check, and the output says so.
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

/** The detail of a v2 verdict in words, with a leading space, or nothing. */
function describeDetail(verdict: VerdictV2): string {
  if (!('detail' in verdict)) return '';
  const d = verdict.detail;
  if (typeof d === 'string') return ` (${d})`;
  if (verdict.reason === 'binding_conflict' && 'records' in d)
    return ` (${d.records.map((r) => `${r.namespace}: ${r.owner} ${r.status}`).join('; ')})`;
  if (verdict.reason === 'module_untrusted' && 'moduleRef' in d)
    return ` (the ${d.registry} runs module ${d.moduleRef}, which is not in the trusted set)`;
  if ('kind' in d)
    return ` (${d.endpoints[0]} pinned ${d.pinned.slice(0, 12)}, ${d.endpoints[1]} reported ${d.reported?.slice(0, 12) ?? 'nothing for it'})`;
  if (verdict.reason === 'mandate_violation' && 'field' in d)
    return ` (the payment breaks the owner mandate: ${d.field})`;
  if ('field' in d && 'expected' in d) return ` (${d.field}: expected ${d.expected}, got ${d.got})`;
  return '';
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
          'receipt-version': { type: 'string' },
          'trusted-modules': { type: 'string' },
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
    const receiptVersion = values['receipt-version'] ?? '2';
    if (receiptVersion !== '1' && receiptVersion !== '2')
      throw new UsageError('--receipt-version must be 1 or 2');
    if (receiptVersion === '1' && values['trusted-modules'] !== undefined)
      throw new UsageError('--trusted-modules applies to receipt version 2 only');

    const paymentPayload = decodePaymentText(
      await readLimited(ctx, paymentPath, 'the payment', LIMITS.inputBytes),
    );
    let requirements: X402Requirements;
    let policy: Policy;
    try {
      requirements = parseRequirements(
        await readJson(ctx, values.requirements, 'requirements', LIMITS.inputBytes),
      );
      const raw = values.policy
        ? await readJson(ctx, values.policy, 'the policy', LIMITS.inputBytes)
        : undefined;
      // acceptNamespaces belongs to receipt v2: a v1 receipt cannot carry it, so a v1 run rejects it
      policy =
        raw === undefined ? DEFAULT_POLICY : receiptVersion === '2' ? parsePolicyV2(raw) : parsePolicy(raw);
    } catch (error) {
      throw asUsageError(error);
    }
    const recorder = await loadRecorder(ctx);

    if (receiptVersion === '2') {
      let trustedModules: TrustedModules | undefined;
      if (values['trusted-modules'] !== undefined) {
        try {
          trustedModules = parseTrustedModules(
            await readJson(ctx, values['trusted-modules'], 'the trusted modules', LIMITS.inputBytes),
          );
        } catch (error) {
          throw asUsageError(error);
        }
      }
      const resolutionV2 = await resolveV2({
        paymentPayload,
        requirements,
        policy,
        reader: ctx.makeReader(ctx.env),
        ...(trustedModules ? { trustedModules } : {}),
        ...(recorder ? { recorder: { address: recorder.address } } : {}),
        ...(values['prior-token'] !== undefined ? { priorToken: values['prior-token'] } : {}),
        ...(values.now !== undefined ? { nowUnix: Number(values.now) } : {}),
      });
      const receiptV2 = await finalizeReceiptV2(resolutionV2.body, recorder ? { recorder } : {});
      const textV2 = `${JSON.stringify(receiptV2, null, 2)}\n`;
      if (values.out) await ctx.writeText(values.out, textV2);
      else ctx.stdout(textV2);
      const verdict = resolutionV2.verdict;
      const matched = resolutionV2.body.binding.matched;
      const nodes = resolutionV2.body.chain?.nodes;
      ctx.stderr(
        `${verdict.decision}: ${verdict.reason}${describeDetail(verdict)}${matched !== null ? ` (matched ${matched})` : ''}\nreceipt id ${receiptV2.id}, version 2${recorder ? `, signed by ${recorder.address}` : ', unsigned'}${nodes && nodes.length > 0 ? `, read from ${nodes.map((n) => `${n.endpoint} (${n.role})`).join(', ')}` : ''}\n`,
      );
      return verdict.decision === 'accept' ? EXIT.ok : EXIT.refused;
    }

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
      `${v.decision}: ${v.reason}${detail}${block}\nreceipt id ${receipt.id}, version 1 (legacy, chosen with --receipt-version 1; it reads the legacy eip155 only and has no module check)${recorder ? `, signed by ${recorder.address}` : ', unsigned'}\n`,
    );
    return v.decision === 'accept' ? EXIT.ok : EXIT.refused;
  },
};
