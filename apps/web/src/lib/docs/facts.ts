// Every number and table the docs show comes from here. Two sources, and nothing typed by hand:
//  - the repository, read by scripts/docs-facts.mjs into facts.generated.json (the site is built without the repository around it;
//    a test fails if the snapshot is stale);
//  - the constants of the site's own code (the relay's limits and allow-list, the refusal table, the app's steps and price).
// A page writes `${f.n.receipts}`, never "143". A test fails on a bare number in a page's prose that is not one of these.

import generated from './facts.generated.json';
import samples from '../../../public/samples/index.json';
import { CCD_NODE, PAYMENT_AMOUNT } from '../app/config';
import { STEPS } from '../app/journey';
import { DEFAULT_TIMEOUT_MS, MAX_REQUEST_BYTES, PAID_TIMEOUT_MS, ROUTES } from '../forward';
import { KNOWN_REASONS } from '../app/refusals';
import {
  MAX_RELAY_REQUEST_BYTES,
  MAX_RELAY_RESPONSE_BYTES,
  RELAY_BURST,
  RELAY_MAX_CLIENTS,
  RELAY_METHODS,
  RELAY_REFILL_PER_SECOND,
  RELAY_TIMEOUT_MS,
} from '../node-relay';

export interface NetworkFact {
  name: string;
  genesisHash: string;
  keyRegistry: { index: string; subindex: string };
  agentRegistry: { index: string; subindex: string };
  trustedKeyModules: string[];
  trustedAgentModules: string[];
  endpoints: string[];
  defaultEvmChain: string;
}

/** 2924 becomes "2,924". */
export const fmt = (n: number): string => n.toLocaleString('en-US');

export interface DocsFacts {
  /** the numbers, as numbers (a page writes them with `fmt` where it wants a thousands separator) */
  n: {
    receipts: number;
    receiptsOlder: number;
    receiptsFrozen: number;
    evidenceFiles: number;
    evidenceFolders: number;
    txBase: number;
    txCcd: number;
    txTotal: number;
    tests: number;
    testsPassed: number;
    testsFailed: number;
    testsSkipped: number;
    testFiles: number;
    invariants: number;
    actors: number;
    liveChecks: number;
    liveChecksPass: number;
    liveChecksSkip: number;
    cliCommands: number;
    mcpTools: number;
    relayMethods: number;
    forwardedCalls: number;
    forwardBodyBytes: number;
    relayBurst: number;
    relayRate: number;
    relayClients: number;
    relayRequestBytes: number;
    relayTimeoutSeconds: number;
    refusalCodes: number;
    appSteps: number;
    nodePort: number;
    // the public service's limits and budgets (defaults in its source)
    reqClientPerMinute: number;
    reqAccountPerMinute: number;
    sponsoredAccountPerDay: number;
    sponsoredClientPerDay: number;
    sponsoredGlobalPerDay: number;
    challengeTtl: number;
    challengesMaxOpen: number;
    challengesMaxPerAccount: number;
    sponsorDailyCcd: number;
    maxPaymentAtomic: number;
    maxOwnerExpiry: number;
    sponsoredCalls: number;
    /** the verifier's samples (public/samples/index.json) */
    samples: number;
    receiptVectors: number;
    verdictReasons: number;
    mcpInFlight: number;
    mcpDeadlineSeconds: number;
    fwdTimeoutSeconds: number;
    fwdTransactionTimeoutSeconds: number;
    fwdPaidTimeoutSeconds: number;
  };
  /** the gate's default limits (token buckets and the concurrency cap) */
  gateLimits: {
    client: { capacity: number; refillPerSecond: number; maxKeys: number };
    payer: { capacity: number; refillPerSecond: number; maxKeys: number };
    throttleReceipt: { capacity: number; refillPerSecond: number; maxKeys: number };
    cheapRefusalReceipt: { capacity: number; refillPerSecond: number; maxKeys: number };
    maxConcurrentResolves: number;
  };
  /** the recorded output of `allegedly replay` on the two live receipts, exactly as on disk */
  replayTexts: { payment: string; refusal: string };
  frozen: string;
  schemaSha256: string;
  verdictReasons: readonly string[];
  /** the daily gas budget in ETH, as text ("0.005") */
  gasDailyEth: string;
  sponsoredCallList: readonly { name: string; registry: string; maxEnergy: number }[];
  testsDate: string;
  testsName: string;
  /** "0.001" */
  priceUsdc: string;
  olderFormat: readonly { path: string; family: 'native' | 'attestation' }[];
  networks: readonly NetworkFact[];
  commands: readonly { name: string; summary: string }[];
  mcpTools: readonly string[];
  relayMethods: readonly string[];
  node: string;
}

export function getDocsFacts(): DocsFacts {
  const g = generated;
  const live = g.evidence.liveReplay;
  const older = g.evidence.olderFormat.length;
  return {
    n: {
      receipts: g.evidence.receipts,
      receiptsOlder: older,
      receiptsFrozen: g.evidence.receipts - older,
      evidenceFiles: g.evidence.files,
      evidenceFolders: g.evidence.folders,
      txBase: g.evidence.transactions.baseSepolia,
      txCcd: g.evidence.transactions.concordiumTestnet,
      txTotal: g.evidence.transactions.baseSepolia + g.evidence.transactions.concordiumTestnet,
      tests: g.tests.total,
      testsPassed: g.tests.passed,
      testsFailed: g.tests.failed,
      testsSkipped: g.tests.skipped,
      testFiles: g.tests.files,
      invariants: g.threatModel.invariants,
      actors: g.threatModel.actors,
      liveChecks: live.pass + live.skip + live.warn + live.fail,
      liveChecksPass: live.pass,
      liveChecksSkip: live.skip,
      cliCommands: g.cli.commands.length,
      mcpTools: g.mcp.tools.length,
      relayMethods: RELAY_METHODS.length,
      forwardedCalls: ROUTES.length,
      forwardBodyBytes: MAX_REQUEST_BYTES,
      relayBurst: RELAY_BURST,
      relayRate: RELAY_REFILL_PER_SECOND,
      relayClients: RELAY_MAX_CLIENTS,
      relayRequestBytes: MAX_RELAY_REQUEST_BYTES,
      relayTimeoutSeconds: RELAY_TIMEOUT_MS / 1000,
      refusalCodes: KNOWN_REASONS.length,
      appSteps: STEPS.length,
      nodePort: CCD_NODE.port,
      reqClientPerMinute: g.service.requestsPerMinute.client,
      reqAccountPerMinute: g.service.requestsPerMinute.account,
      sponsoredAccountPerDay: g.service.sponsoredPerDay.account,
      sponsoredClientPerDay: g.service.sponsoredPerDay.client,
      sponsoredGlobalPerDay: g.service.sponsoredPerDay.global,
      challengeTtl: g.service.challengeTtlSeconds,
      challengesMaxOpen: g.service.challengesMaxOpen,
      challengesMaxPerAccount: g.service.challengesMaxPerAccount,
      sponsorDailyCcd: g.service.sponsorDailyCcd,
      maxPaymentAtomic: g.service.maxPaymentAtomic,
      maxOwnerExpiry: g.service.maxOwnerExpirySeconds,
      sponsoredCalls: g.service.sponsoredCalls.length,
      samples: samples.length,
      receiptVectors: g.receiptFormat.vectors,
      verdictReasons: g.receiptFormat.verdictReasons.length,
      mcpInFlight: g.mcpLimits.inFlight,
      mcpDeadlineSeconds: g.mcpLimits.deadlineSeconds,
      fwdTimeoutSeconds: DEFAULT_TIMEOUT_MS / 1000,
      fwdTransactionTimeoutSeconds:
        Math.max(...ROUTES.filter((r) => r.timeoutMs < PAID_TIMEOUT_MS).map((r) => r.timeoutMs)) / 1000,
      fwdPaidTimeoutSeconds: PAID_TIMEOUT_MS / 1000,
    },
    gateLimits: g.gateLimits,
    replayTexts: g.replayTexts,
    frozen: g.receiptFormat.frozen,
    schemaSha256: g.receiptFormat.schemaSha256,
    verdictReasons: g.receiptFormat.verdictReasons,
    gasDailyEth: g.service.gasDailyEth,
    sponsoredCallList: g.service.sponsoredCalls,
    testsDate: g.tests.date,
    testsName: g.tests.name,
    priceUsdc: (Number(PAYMENT_AMOUNT) / 1e6).toString(),
    olderFormat: g.evidence.olderFormat as DocsFacts['olderFormat'],
    networks: g.networks as NetworkFact[],
    commands: g.cli.commands,
    mcpTools: g.mcp.tools,
    relayMethods: RELAY_METHODS,
    node: g.node,
  };
}

/** The relay's response cap in whole mebibytes (16 MiB), for a page that says it. */
export const RELAY_RESPONSE_MIB = MAX_RELAY_RESPONSE_BYTES / (1024 * 1024);

/** Every number the facts produce, as the strings a page may show (plain and with a thousands separator): the test's allow-list. */
export function allowedNumbers(f: DocsFacts): Set<string> {
  const out = new Set<string>();
  const add = (v: number) => {
    out.add(String(v));
    out.add(fmt(v));
  };
  for (const v of Object.values(f.n)) add(v);
  const leaves = (o: unknown): number[] =>
    typeof o === 'number' ? [o] : typeof o === 'object' && o !== null ? Object.values(o).flatMap(leaves) : [];
  for (const v of leaves(f.gateLimits)) add(v);
  // 1/60 of a token a second is written "one a minute"; a rate such as 0.5 is written as the facts have it
  for (const m of f.node.matchAll(/\d+/g)) out.add(m[0]);
  add(RELAY_RESPONSE_MIB);
  out.add(f.priceUsdc);
  out.add(f.gasDailyEth);
  for (const c of f.sponsoredCallList) add(c.maxEnergy);
  out.add(f.testsDate);
  out.add(f.frozen);
  for (const n of f.networks) {
    out.add(n.keyRegistry.index);
    out.add(n.agentRegistry.index);
    out.add(n.defaultEvmChain);
  }
  return out;
}
