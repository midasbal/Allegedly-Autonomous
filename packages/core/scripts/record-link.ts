// Read only. Runs the two-way link check of one CIS-8004 agent against the LIVE chains (Concordium testnet, the ERC-8004 registry on
// Base Sepolia, and the open internet for the card), and records every Concordium read, every EVM call and every card fetch as a
// fixture, with the report the live run produced. The link can then be replayed offline. Nothing is sent to a chain.
//
//   node --import tsx scripts/record-link.ts <token> <fixture out.json> [evm rpc url]
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  NETWORK_CONFIGS,
  checkLink,
  createEvmCaller,
  readerFromEnv,
  type CardFetcher,
  type EvmCaller,
} from '../src/index.js';
import { createCardFetcher } from '../src/node.js';
import { RecordingChainReader } from '../test/support/recorded-reader.js';

const [token, out, rpcArg] = process.argv.slice(2);
if (token === undefined || out === undefined) throw new Error('give a token and an output file');
const rpc = rpcArg ?? process.env['AA_EVM_RPC_URL'] ?? 'https://sepolia.base.org';
const network = NETWORK_CONFIGS.testnet;

const recording = new RecordingChainReader(readerFromEnv(process.env, 'testnet'));
const realEvm = createEvmCaller(rpc, 'latest');
const evm = {
  chainId: 0,
  pinned: null as { number: string; hash: string } | null,
  calls: [] as Record<string, unknown>[],
};
const recordingEvm: EvmCaller = {
  async chainId() {
    evm.chainId = await realEvm.chainId();
    return evm.chainId;
  },
  async pinnedBlock() {
    evm.pinned = await realEvm.pinnedBlock();
    return evm.pinned;
  },
  async call(args) {
    try {
      const result = await realEvm.call(args);
      evm.calls.push({ ...args, result });
      return result;
    } catch (error) {
      evm.calls.push({ ...args, reverted: true });
      throw error;
    }
  },
};
const cards: Record<string, unknown> = {};
const real = createCardFetcher();
const recordingFetch: CardFetcher = async (url) => {
  const answer = await real(url);
  cards[url] = answer.ok
    ? {
        ok: true,
        bytesBase64: Buffer.from(answer.bytes).toString('base64'),
        finalUrl: answer.finalUrl,
        redirects: answer.redirects,
      }
    : answer;
  return answer;
};
const nowUnix = Math.floor(Date.now() / 1000);
const report = await checkLink({
  reader: recording,
  network,
  evm: recordingEvm,
  token,
  fetchCard: recordingFetch,
  nowUnix,
});

mkdirSync(dirname(out), { recursive: true });
writeFileSync(
  out,
  `${JSON.stringify(
    {
      recorded:
        'RECORDED from the live Concordium testnet, the ERC-8004 IdentityRegistry on Base Sepolia and the open internet by scripts/record-link.ts. Do not edit by hand.',
      token,
      nowUnix,
      evm,
      cards,
      calls: recording.calls,
      expected: report,
    },
    null,
    1,
  )}\n`,
);
console.log(report.checks.map((c) => `${c.result.toUpperCase().padEnd(4)} ${c.name}`).join('\n'));
console.log(
  `result: ${report.ok ? 'LINKED' : 'NOT LINKED'}; wrote ${out} (${recording.calls.length} Concordium calls, ${evm.calls.length} EVM calls, ${Object.keys(cards).length} card fetches)`,
);
