// The one receipt the evidence card shows, and the numbers beside it. Each value has its source in the repository, and
// apps/web/test/site-facts.test.ts checks every one of them against that file. Change them there, not by hand.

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
} as const;

export const SETTLEMENT_URL = `https://sepolia.basescan.org/tx/${RECEIPT.settlementTx}`;

export type Fact = {
  value: string;
  label: string;
  /** the file the number comes from */
  source: string;
  /** a short note on how to read it */
  note: string;
};

export const FACTS: readonly Fact[] = [
  {
    value: '141',
    label: 'receipts in evidence/, each one replayed offline',
    source: 'evidence/ and packages/core/test/evidence.test.ts',
    note: 'The test recomputes every id and checks every recorder signature.',
  },
  {
    value: '47',
    label: 'recorded transactions: 16 on Base Sepolia, 31 on Concordium testnet',
    source: 'evidence/README.md, Transactions',
    note: 'Each row has an explorer link. None is on mainnet.',
  },
  {
    value: '2,924',
    label: 'tests in the last full run recorded, 0 failing, 7 skipped',
    source: 'evidence/test-runs/summary.md',
    note: 'They run offline, over recorded chain reads.',
  },
  {
    value: '67',
    label: 'numbered invariants in the threat model',
    source: 'spec/threat-model.md',
    note: 'Invariant 1: no accept without an Active key and an Active agent with the same owner.',
  },
];
