// The one receipt the evidence card shows, and the numbers beside it. Each value has its source in the repository, and
// apps/web/test/site-facts.test.ts checks every one of them against that file. Change them there, not by hand.

import generated from './docs/facts.generated.json';
import { REPO_FILE_BASE } from './site';

export const RECEIPT_SOURCE = 'evidence/key-binding/caip2-binding/c-settle-receipt.json';
export const RECEIPT_SOURCE_URL = `${REPO_FILE_BASE}/${RECEIPT_SOURCE}`;

export const RECEIPT = {
  id: '6bf248b1301f347d79e4f56bdb061864bf6da67687d76f6d969f0fc4b37de0a5',
  verdict: 'accountable',
  /** the amount as signed, in the smallest unit of the token */
  amountRaw: '1000',
  amountDisplay: '0.001 USDC',
  rail: 'x402 exact, Base Sepolia (eip155:84532)',
  payerAddress: '0x999cC0E436d368FA77126eb5c956996FF060eDC0',
  ownerAccount: '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR',
  agentToken: '6b06000000000000',
  blockHeight: '51592523',
  blockSlotTime: '2026-12-02T20:42:48.605Z',
  settlementTx: '0x1998c028bbb7cb7acbba0a270423c99b902184e7dcc5428467c252f88dd0cb8d',
  /** the key that signed the receipt (the receipt file carries its signature) */
  recorder: '0xde14d2E731dD2a0d06270dC89D7280be0C9eA1d6',
  network: 'eip155:84532',
} as const;

export const SETTLEMENT_URL = `https://sepolia.basescan.org/tx/${RECEIPT.settlementTx}`;

/**
 * The x402 payment as it arrived, from the same receipt file (`body.payment`: `accepted`, `authorization`, `signature`).
 * The signature is shortened here to its first 12 and last 8 characters; the test checks both ends against the file.
 */
export const PAYMENT = {
  scheme: 'exact',
  network: 'eip155:84532',
  asset: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
  amount: '1000',
  payTo: '0xBf7020fBd4AB35d800ecE4ab240c0e7B59C38F5f',
  from: '0x999cC0E436d368FA77126eb5c956996FF060eDC0',
  signatureHead: '0xcc8defe637',
  signatureTail: '62b21b1b',
} as const;

export type Fact = {
  value: string;
  label: string;
  /** the file the number comes from */
  source: string;
  /** a short note on how to read it */
  note: string;
};

// The four numbers are read from the docs' facts snapshot (docs/facts.generated.json), which `node apps/web/scripts/docs-facts.mjs`
// writes from the repository and which docs.test.ts recomputes and compares. So the landing page and the docs show the same
// numbers, and none of them is typed here: a new recorded test run changes them when the snapshot is regenerated.
const { evidence, tests, threatModel } = generated;
const count = (n: number): string => n.toLocaleString('en-US');
const transactions = evidence.transactions.baseSepolia + evidence.transactions.concordiumTestnet;

export const FACTS: readonly Fact[] = [
  {
    value: count(evidence.receipts),
    label: 'receipts in evidence/, each one replayed offline',
    source: 'evidence/ and packages/core/test/evidence.test.ts',
    note: 'The test recomputes every id and checks every recorder signature.',
  },
  {
    value: count(transactions),
    label: `recorded transactions: ${evidence.transactions.baseSepolia} on Base Sepolia, ${evidence.transactions.concordiumTestnet} on Concordium testnet`,
    source: 'evidence/README.md, Transactions',
    note: 'Each row has an explorer link. None is on mainnet.',
  },
  {
    value: count(tests.total),
    label: `tests in the last full run recorded, ${tests.failed} failing, ${tests.skipped} skipped`,
    source: 'evidence/test-runs/summary.md',
    note: 'They run offline, over recorded chain reads.',
  },
  {
    value: count(threatModel.invariants),
    label: 'numbered invariants in the threat model',
    source: 'spec/threat-model.md',
    note: 'Invariant 1: no accept without an Active key and an Active agent with the same owner.',
  },
];
