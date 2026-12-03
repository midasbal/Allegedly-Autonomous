import { parseArgs } from 'node:util';
import { runAgent } from './agent.js';

const USAGE = `agent <url> [--json]

Calls a paid URL, pays from the key named by AA_PAYER_KEY_FILE if the seller asks, and prints the outcome and
the receipt id. Base Sepolia only, and never more than 0.01 USDC per call.
When the seller advertises its accountability requirements (the x402 extension "allegedly-autonomous"), the agent first
resolves its own key against them at a finalized block and does not sign if the seller's gate would refuse it.
AA_AGENT_PREFLIGHT=skip turns that off (default auto).
If AA_ATTESTATION_FILE names the owner's attestation (a presentation made by \`allegedly attest build\`), the agent uploads it
to the seller's POST /attestations when the seller asks for one, and the payment names it by its SHA-256.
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
if (!url || !keyFile) {
  console.error(`a URL and AA_PAYER_KEY_FILE are required\n\n${USAGE}`);
  process.exit(2);
}

const preflightSetting = process.env['AA_AGENT_PREFLIGHT'] ?? 'auto';
if (preflightSetting !== 'auto' && preflightSetting !== 'skip') {
  console.error('AA_AGENT_PREFLIGHT must be auto or skip');
  process.exit(2);
}

try {
  const outcome = await runAgent({
    url,
    keyFile,
    preflight: preflightSetting,
    // the owner's attestation (see `allegedly attest build`): uploaded to the seller if it asks for one, named by hash in the payment
    ...(process.env['AA_ATTESTATION_FILE'] ? { attestationFile: process.env['AA_ATTESTATION_FILE'] } : {}),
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
