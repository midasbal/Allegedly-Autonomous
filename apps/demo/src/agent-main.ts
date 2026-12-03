import { parseArgs } from 'node:util';
import { runAgent } from './agent.js';

const USAGE = `agent <url> [--json]

Calls a paid URL, pays from the key named by AA_PAYER_KEY_FILE if the seller asks, and prints the outcome and
the receipt id. Base Sepolia only, and never more than 0.01 USDC per call.
When the seller advertises its accountability requirements (the x402 extension "allegedly-autonomous"), the agent first
resolves its own key against them at a finalized block and does not sign if the seller's gate would refuse it.
AA_AGENT_PREFLIGHT=skip turns that off (default auto).
Before it signs, the agent also checks WHO IT PAYS: the seller advertises the agent behind its payTo, and the agent resolves it at a
finalized block. AA_AGENT_PAYEE=off | record | require (default record): record reports what it found and pays anyway, require does
not sign unless the payee is an Active agent of an owner.
AA_AGENT_LOG_FILE names the agent's own append-only, hash-chained log: one entry for every payment attempt, written before the
agent returns. \`allegedly audit --agent-log <file> --seller <origin>\` holds it against the seller's receipts.
If AA_ATTESTATION_FILE names the owner's attestation (a presentation made by \`allegedly attest build\`), the agent uploads it
to the seller's POST /attestations/<token> when the seller asks for one (AA_AGENT_TOKEN names the agent's token), and the
payment names it by its SHA-256.
AA_AGENT_RAIL=ccd pays on Concordium instead, from the agent wallet account (AA_CCD_KEY_FILE, AA_CCD_ADDRESS), as a transaction
the seller's facilitator sponsors; the payment names the agent (AA_AGENT_TOKEN) and the gate accepts it only if that account is
the agent's registered wallet. AA_CCD_ASSET picks the asset (CCD, or a token such as EUDemo).
Exit code 0 means the call succeeded, 1 means it did not, 2 means bad usage.`;

let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: { json: { type: 'boolean' }, help: { type: 'boolean' } },
  });
} catch (error) {
  console.error(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
  process.exit(2);
}
const { values, positionals } = parsed;
if (values.help) {
  console.log(USAGE);
  process.exit(0);
}
const url = positionals[0];
const keyFile = process.env['AA_PAYER_KEY_FILE'];
// AA_AGENT_RAIL=ccd pays natively on Concordium from the agent wallet account: AA_CCD_KEY_FILE and AA_CCD_ADDRESS name it,
// AA_AGENT_TOKEN names the agent (the payment must), AA_CCD_ASSET the asset (CCD by default), AA_CCD_MAX_AMOUNT the cap.
const rail = process.env['AA_AGENT_RAIL'] ?? 'evm';
if (rail !== 'evm' && rail !== 'ccd') {
  console.error('AA_AGENT_RAIL must be evm or ccd');
  process.exit(2);
}
const ccdKeyFile = process.env['AA_CCD_KEY_FILE'];
const ccdAddress = process.env['AA_CCD_ADDRESS'];
if (!url || (rail === 'evm' && !keyFile) || (rail === 'ccd' && (!ccdKeyFile || !ccdAddress))) {
  console.error(
    `a URL and AA_PAYER_KEY_FILE (EVM rail) or AA_CCD_KEY_FILE and AA_CCD_ADDRESS (native rail) are required\n\n${USAGE}`,
  );
  process.exit(2);
}
const ccdMax = process.env['AA_CCD_MAX_AMOUNT'];
if (ccdMax !== undefined && !/^[1-9][0-9]{0,29}$/.test(ccdMax)) {
  console.error('AA_CCD_MAX_AMOUNT must be a positive whole number');
  process.exit(2);
}

const preflightSetting = process.env['AA_AGENT_PREFLIGHT'] ?? 'auto';
if (preflightSetting !== 'auto' && preflightSetting !== 'skip') {
  console.error('AA_AGENT_PREFLIGHT must be auto or skip');
  process.exit(2);
}

const payeeSetting = process.env['AA_AGENT_PAYEE'] ?? 'record';
if (payeeSetting !== 'off' && payeeSetting !== 'record' && payeeSetting !== 'require') {
  console.error('AA_AGENT_PAYEE must be off, record or require');
  process.exit(2);
}

try {
  const outcome = await runAgent({
    url,
    rail,
    payee: payeeSetting,
    // the agent's own hash-chained log: one entry for every payment attempt, written before this returns (see `allegedly audit`)
    ...(process.env['AA_AGENT_LOG_FILE'] ? { logFile: process.env['AA_AGENT_LOG_FILE'] } : {}),
    ...(keyFile ? { keyFile } : {}),
    ...(rail === 'ccd'
      ? {
          ccd: {
            keyFile: ccdKeyFile!,
            address: ccdAddress!,
            ...(process.env['AA_CCD_ASSET'] ? { asset: process.env['AA_CCD_ASSET'] } : {}),
            ...(ccdMax ? { maxAmount: BigInt(ccdMax) } : {}),
          },
        }
      : {}),
    preflight: preflightSetting,
    // the owner's attestation (see `allegedly attest build`): uploaded to the seller if it asks for one, named by hash in the payment
    ...(process.env['AA_ATTESTATION_FILE'] ? { attestationFile: process.env['AA_ATTESTATION_FILE'] } : {}),
    ...(process.env['AA_AGENT_TOKEN'] ? { agentToken: process.env['AA_AGENT_TOKEN'] } : {}),
  });
  if (values.json) {
    console.log(JSON.stringify(outcome, null, 2));
  } else {
    const p = outcome.preflight;
    console.log(
      `preflight   ${p.mode === 'skip' ? 'skipped by policy' : !p.advertised ? 'the seller advertises no requirements' : p.refused ? `REFUSED before signing: ${outcome.body && typeof outcome.body === 'object' ? JSON.stringify((outcome.body as { reason?: string }).reason) : ''}` : p.ran ? 'passed' : `did not run (${p.why ?? 'unknown'})`}`,
    );
    console.log(`status      ${outcome.status}${outcome.ok ? ' (ok)' : ''}`);
    if (outcome.attestation?.sha256)
      console.log(
        `attestation ${outcome.attestation.sent ? 'uploaded and named by hash' : `not sent (${outcome.attestation.why ?? 'unknown'})`}, sha256 ${outcome.attestation.sha256}`,
      );
    console.log(`receipt id  ${outcome.receiptId ?? '(none)'}`);
    if (outcome.settlement)
      console.log(`settlement  ${outcome.settlement.network} ${outcome.settlement.transaction}`);
    console.log(`body        ${JSON.stringify(outcome.body)}`);
  }
  process.exit(outcome.ok ? 0 : 1);
} catch (error) {
  console.error(
    `the agent could not complete the call: ${error instanceof Error ? error.message.slice(0, 300) : 'unknown error'}`,
  );
  process.exit(1);
}
