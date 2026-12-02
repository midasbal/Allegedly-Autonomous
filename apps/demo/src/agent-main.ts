import { parseArgs } from 'node:util';
import { runAgent } from './agent.js';

const USAGE = `agent <url> [--json]

Calls a paid URL, pays from the key named by AA_PAYER_KEY_FILE if the seller asks, and prints the outcome and
the receipt id. Base Sepolia only, and never more than 0.01 USDC per call.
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

try {
  const outcome = await runAgent({ url, keyFile });
  if (values.json) {
    console.log(JSON.stringify(outcome, null, 2));
  } else {
    console.log(`status      ${outcome.status}${outcome.ok ? ' (ok)' : ''}`);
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
