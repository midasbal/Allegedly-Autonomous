import { parseArgs } from 'node:util';
import {
  MANDATE_KEY,
  MANDATE_MAX_VALUE_BYTES,
  applyMandate,
  assessMandate,
  buildMandate,
  parseMandate,
  type DecodedV2,
  type MandateInput,
  type VerdictV2,
} from '@allegedly-autonomous/core';
import { EXIT, LIMITS, UsageError, readLimited, type Command } from '../command.js';

const USAGE = `allegedly mandate build --owner <account> --net <eip155:chainId> --exp <unix seconds> [--asset <0x token>] [--max <atomic units>] [--payee <0x address>]... [--json]
allegedly mandate check (--mandate <value> | --mandate-file <path>) [--owner <account>] [--at <unix seconds>] [--policy enforce|require]
                        [--network <eip155:chainId> --asset <0x token> --pay-to <0x address> --amount <atomic units>] [--json]

An owner mandate is one metadata entry on the agent token, key ${MANDATE_KEY}, that limits what the gate accepts from the agent's key:
  v=1;owner=<account>;net=<eip155:chainId>;asset=<0x token>;max=<atomic units>;payees=<0x address>|<0x address>;exp=<unix seconds>
v, owner, net and exp are required, and at least one of asset, max and payees. The value is ASCII with no quotes and no
spaces, at most ${MANDATE_MAX_VALUE_BYTES} bytes. It only ever reads or prints: nothing here writes to the chain.

build prints a valid value. --payee can be repeated.

check says what the gate would do with a stored value. --owner is the agent's current on-chain owner: a mandate that names
another owner is stale and is not enforced (without --owner, the mandate's own owner is assumed). --at is the unix time of the
pinned block: on the gate, expiry is judged by the block's slot time, never the local clock; here the default is the local
clock, which is only a stand-in. Give all of --network, --asset, --pay-to and --amount to check a payment against it.
Exit code 0: the gate would accept. 1: it would refuse. 2: bad usage.`;

const fail = (message: string): never => {
  throw new UsageError(message);
};

function build(args: string[], ctx: Parameters<Command['run']>[1]): number {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        owner: { type: 'string' },
        net: { type: 'string' },
        exp: { type: 'string' },
        asset: { type: 'string' },
        max: { type: 'string' },
        payee: { type: 'string', multiple: true },
        json: { type: 'boolean' },
        help: { type: 'boolean' },
      },
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  if (values.help) {
    ctx.stdout(`${USAGE}\n`);
    return EXIT.ok;
  }
  if (positionals.length > 0) return fail('mandate build takes options only');
  if (values.owner === undefined || values.net === undefined || values.exp === undefined)
    return fail('mandate build needs --owner, --net and --exp');
  const input: MandateInput = { owner: values.owner, net: values.net, exp: values.exp };
  if (values.asset !== undefined) input.asset = values.asset;
  if (values.max !== undefined) input.max = values.max;
  if (values.payee !== undefined && values.payee.length > 0) input.payees = values.payee;
  let value: string;
  try {
    value = buildMandate(input);
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  const parsedBack = parseMandate(value);
  if (values.json) {
    ctx.stdout(
      `${JSON.stringify({ key: MANDATE_KEY, value, valueBytes: value.length, keyAndValueBytes: MANDATE_KEY.length + value.length, parsed: parsedBack.ok ? parsedBack.mandate : null }, null, 2)}\n`,
    );
  } else {
    ctx.stdout(`${value}\n`);
  }
  return EXIT.ok;
}

async function check(args: string[], ctx: Parameters<Command['run']>[1]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args,
      allowPositionals: true,
      options: {
        mandate: { type: 'string' },
        'mandate-file': { type: 'string' },
        owner: { type: 'string' },
        at: { type: 'string' },
        policy: { type: 'string' },
        network: { type: 'string' },
        asset: { type: 'string' },
        'pay-to': { type: 'string' },
        amount: { type: 'string' },
        json: { type: 'boolean' },
        help: { type: 'boolean' },
      },
    });
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  if (values.help) {
    ctx.stdout(`${USAGE}\n`);
    return EXIT.ok;
  }
  if (positionals.length > 0) return fail('mandate check takes options only');
  if ((values.mandate === undefined) === (values['mandate-file'] === undefined))
    return fail('give exactly one of --mandate and --mandate-file');
  const policy = values.policy ?? 'enforce';
  if (policy !== 'enforce' && policy !== 'require') return fail('--policy must be enforce or require');
  let text = values.mandate;
  if (text === undefined) {
    const raw = await readLimited(ctx, values['mandate-file']!, 'the mandate file', LIMITS.inputBytes);
    // one trailing newline is how a file ends; a newline inside a value would make it malformed
    text = raw.replace(/\r?\n$/, '');
  }
  const noted: string[] = [];
  let slotUnix: number;
  if (values.at !== undefined) {
    if (!/^[1-9][0-9]{0,11}$/.test(values.at)) return fail('--at must be unix seconds');
    slotUnix = Number(values.at);
  } else {
    slotUnix = Math.floor((ctx.now?.() ?? new Date()).getTime() / 1000);
    noted.push(
      `--at not given: using the local clock (${slotUnix}). The gate uses the pinned block's slot time.`,
    );
  }
  const valueHex = text === '' ? '' : Buffer.from(text, 'utf8').toString('hex');
  const preview = parseMandate(text);
  let agentOwner = values.owner;
  if (agentOwner === undefined) {
    agentOwner = preview.ok ? preview.mandate.owner : 'unknown';
    noted.push('--owner not given: assuming the agent is owned by the account the mandate names.');
  }

  const paymentFlags = [values.network, values.asset, values['pay-to'], values.amount];
  const given = paymentFlags.filter((f) => f !== undefined).length;
  if (given !== 0 && given !== 4)
    return fail('give all of --network, --asset, --pay-to and --amount, or none of them');

  const accepted: VerdictV2 = { decision: 'accept', reason: 'accountable' };
  const decoded = { matches: [], selected: null } as unknown as DecodedV2;
  let verdict: VerdictV2;
  let mandateStatus;
  if (given === 4) {
    if (!/^(0|[1-9][0-9]{0,77})$/.test(values.amount!))
      return fail('--amount must be an integer in atomic units');
    const applied = applyMandate({
      verdict: accepted,
      decoded,
      policy,
      valueHex,
      slotUnix,
      agentOwner,
      payment: {
        network: values.network!,
        asset: values.asset!,
        payTo: values['pay-to']!,
        value: values.amount!,
      },
    });
    verdict = applied.verdict;
    mandateStatus = applied.decoded.mandate!;
  } else {
    // no payment to check: the status alone decides, by the same rules as the gate
    mandateStatus = assessMandate({ valueHex, agentOwner, slotUnix });
    const s = mandateStatus.status;
    verdict =
      s === 'malformed' || s === 'expired'
        ? { decision: 'refuse', reason: 'mandate_violation', detail: { field: s } }
        : (s === 'absent' || s === 'stale') && policy === 'require'
          ? { decision: 'refuse', reason: 'mandate_required' }
          : accepted;
  }

  if (values.json) {
    ctx.stdout(
      `${JSON.stringify({ policy, slotUnix, agentOwner, mandate: mandateStatus, verdict, notes: noted }, null, 2)}\n`,
    );
  } else {
    const lines = [`status       ${mandateStatus.status}`];
    if (mandateStatus.parsed) {
      const m = mandateStatus.parsed;
      lines.push(
        `owner        ${m.owner}`,
        `net          ${m.net}`,
        ...(m.asset ? [`asset        ${m.asset}`] : []),
        ...(m.max ? [`max          ${m.max}`] : []),
        ...(m.payees ? [`payees       ${m.payees.join(', ')}`] : []),
        `exp          ${m.exp}`,
      );
    }
    lines.push(
      `verdict      ${verdict.decision === 'accept' ? 'accept' : `refuse ${verdict.reason}${'detail' in verdict && verdict.detail ? `:${(verdict.detail as { field: string }).field}` : ''}`}`,
      ...noted.map((n) => `note         ${n}`),
    );
    ctx.stdout(`${lines.join('\n')}\n`);
  }
  return verdict.decision === 'accept' ? EXIT.ok : EXIT.refused;
}

export const mandateCommand: Command = {
  name: 'mandate',
  summary: 'Build an owner mandate value, or check one against a payment',
  usage: USAGE,
  async run(args, ctx) {
    const [sub, ...rest] = args;
    if (sub === undefined || sub === '--help' || sub === '-h') {
      ctx.stdout(`${USAGE}\n`);
      return sub === undefined ? EXIT.usage : EXIT.ok;
    }
    if (sub === 'build') return build(rest, ctx);
    if (sub === 'check') return check(rest, ctx);
    return fail(`unknown mandate subcommand ${sub.slice(0, 40)}: use build or check`);
  },
};
