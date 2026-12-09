import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Server as HttpServer } from 'node:http';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { createPublicClient, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import {
  DEFAULT_POLICY,
  NETWORK_CONFIGS,
  PUBLIC_OWNER_CALLS,
  TESTNET_REGISTRY,
  buildAdvert,
  defaultAcceptNamespaces,
  networkByGenesis,
  readerFromEnv,
  warmRegistryReads,
} from '@allegedly-autonomous/core';
import {
  ANCHORS_FILENAME,
  AccountabilityGate,
  FilePinBook,
  LoggedReceiptStore,
  loadRecorder,
} from '@allegedly-autonomous/gate';
import { NETWORK } from './config.js';
import { buildFacilitator, createFacilitatorApp, evmExactRegistration } from './facilitator.js';
import { jsonLogger } from './log.js';
import { moduleSettings } from './module-settings.js';
import { DailyBudget } from './public/budget.js';
import { SECRET_VARIABLES, readPublicConfig } from './public/config.js';
import { clientOf } from './public/guard.js';
import { ChallengeStore, RollingWindows } from './public/limits.js';
import { createPublicRoot } from './public/root.js';
import { loadCcdKey, loadEvmKey, loadToken, scrubSecrets } from './public/secrets.js';
import { createPublicSponsorApp, settleExpiredReservations } from './public/sponsor.js';
import { publicSponsorNode } from './public/sponsor-node.js';
import { PublicState } from './public/state.js';
import { PAID_ROUTES, createSeller } from './seller.js';

// The public service: ONE process, ONE public port, ONE data directory. It hosts the demo seller with its gate, the facilitator
// (on a loopback listener nothing outside the container can reach, with a bearer token made at start), and the owner sponsor for
// the browser wallet. Everything public is behind the shared secret the website's forwarding adds.
//
// The secrets are four, all environment variables (each also has a file form): the shared secret, the facilitator's EVM key
// (it pays the gas of settlements), the recorder's EVM key (it signs receipts) and the sponsor's Concordium key (it pays the fees
// of sponsored calls). They are read once, then removed from the environment.

const log = jsonLogger();
const env = process.env;

// the version: the package's own, nothing else
const version = (() => {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version?: string;
    };
    return typeof pkg.version === 'string' ? pkg.version : 'unknown';
  } catch {
    return 'unknown';
  }
})();

const config = readPublicConfig(env);
const proxySecret = await loadToken(env, {
  value: 'AA_PROXY_SECRET',
  file: 'AA_PROXY_SECRET_FILE',
  label: 'proxy secret',
});
const facilitatorKey = await loadEvmKey(env, {
  value: 'AA_FACILITATOR_KEY',
  file: 'AA_FACILITATOR_KEY_FILE',
  label: 'facilitator key',
});
const sponsorKey = await loadCcdKey(env, {
  value: 'AA_CCD_SPONSOR_KEY',
  file: 'AA_CCD_SPONSOR_KEY_FILE',
  label: 'sponsor key',
});
const recorder = await loadRecorder(env);
scrubSecrets(env, SECRET_VARIABLES);

const state = await PublicState.open(config.dataDir);
const reader = readerFromEnv(env);
const moduleConfig = await moduleSettings(env);
const trustedModules =
  moduleConfig.trustedModules ?? networkByGenesis(NETWORK_CONFIGS.testnet.genesisHash)!.trustedModules;

// ---- the facilitator, on a loopback listener ----
const gasAccount = privateKeyToAccount(facilitatorKey);
const evmClient = createPublicClient({ chain: baseSepolia, transport: http(config.evmRpcUrl) });
const gasBudget = new DailyBudget(state, {
  key: 'gas',
  maxPerDay: config.budgets.gasDailyMaxWei,
  maxCountPerDay: config.budgets.gasDailyCount,
  defaultWorstCase: config.budgets.gasWorstCaseWei,
});
// anything left open by a restart in the middle of a settlement is counted at its worst case
for (const open of gasBudget.pending()) gasBudget.handle(open.id).commit(null);

const facilitatorToken = randomBytes(32).toString('hex'); // lives in this process only
const facilitatorApp = createFacilitatorApp({
  facilitator: buildFacilitator([evmExactRegistration({ account: gasAccount, rpcUrl: config.evmRpcUrl })]),
  log,
  networks: [NETWORK],
  maxAmount: config.paymentMaxAmount,
  payToAllow: [config.payTo],
  authToken: facilitatorToken,
  evm: {
    budget: gasBudget,
    worstCase: config.budgets.gasWorstCaseWei,
    // gas used at the price paid, plus the layer 1 data fee that Base charges (the receipt carries it)
    feeOf: async (hash) => {
      const receipt = (await evmClient.getTransactionReceipt({ hash: hash as `0x${string}` })) as {
        gasUsed: bigint;
        effectiveGasPrice: bigint;
        l1Fee?: bigint;
      };
      return receipt.gasUsed * receipt.effectiveGasPrice + (receipt.l1Fee ?? 0n);
    },
  },
  // every call from the seller comes from loopback, so the per-address buckets are the whole service's: sized for that
  limits: {
    verify: { capacity: 60, refillPerSecond: 5, maxKeys: 10 },
    settle: { capacity: 10, refillPerSecond: 0.5, maxKeys: 10 },
  },
});
const facilitatorServer = serve(
  { fetch: facilitatorApp.fetch, port: 0, hostname: '127.0.0.1', serverOptions: { maxHeaderSize: 16_384 } },
  () => undefined,
);
const facilitatorPort = await new Promise<number>((resolve, reject) => {
  const listening = (): void => {
    const address = (facilitatorServer as HttpServer).address();
    if (address !== null && typeof address === 'object') resolve(address.port);
    else reject(new Error('the facilitator listener has no port'));
  };
  if ((facilitatorServer as HttpServer).listening) listening();
  else (facilitatorServer as HttpServer).once('listening', listening);
});
(facilitatorServer as HttpServer).requestTimeout = 60_000;

// ---- the seller and its gate ----
const storeDir = join(config.dataDir, 'receipts');
const store = await LoggedReceiptStore.open({ dir: storeDir });
const pins = await FilePinBook.open(join(config.dataDir, 'pins.json'));
const gatePolicy = {
  ...DEFAULT_POLICY,
  modules: moduleConfig.modules,
  mandate: 'enforce' as const,
};
const advertise = buildAdvert({
  policy: gatePolicy,
  paymentNetwork: NETWORK,
  genesisHash: NETWORK_CONFIGS.testnet.genesisHash,
  registry: TESTNET_REGISTRY,
  ...(config.payee ? { payee: config.payee } : {}),
});
const gate = new AccountabilityGate({
  reader,
  recorder,
  recorderNamespaces: defaultAcceptNamespaces(NETWORK),
  store,
  policy: gatePolicy,
  ...(moduleConfig.trustedModules ? { trustedModules: moduleConfig.trustedModules } : {}),
  tofu: { book: pins, pin: 'owner' as const },
  log: (event) => log('info', 'gate', { ...event }),
});
const sellerApp = createSeller({
  advertise,
  receiptLog: { log: store.log, anchorsFile: join(storeDir, ANCHORS_FILENAME) },
  gate,
  store,
  payTo: config.payTo,
  facilitatorUrl: `http://127.0.0.1:${facilitatorPort}`,
  facilitatorToken,
  corsOrigins: [],
  // the address of a client is the one the website forwards under the shared secret (guard.ts), never a platform header
  trustProxyHops: 0,
  remoteAddress: (c) => clientOf(c),
  log,
  warmup: () => warmRegistryReads(reader, TESTNET_REGISTRY),
  // one paid route, at the price the facilitator's cap allows
  paidRoutes: { 'GET /api/ping': PAID_ROUTES['GET /api/ping'] },
});

// ---- the owner sponsor for the browser wallet ----
const sponsorBudget = new DailyBudget(state, {
  key: 'ccd',
  maxPerDay: config.budgets.sponsorDailyMaxMicroCcd,
  maxCountPerDay: config.limits.sponsoredPerDay.global,
  // never used as a reservation (the sponsor always names the worst case it derived); only the reference of "exhausted"
  defaultWorstCase: 50_000_000n,
});
const chain = publicSponsorNode({
  reader,
  host: config.node.host,
  port: config.node.port,
  useTls: config.node.useTls,
  sponsorKeyHex: sponsorKey,
});
const windows = new RollingWindows(state);
const challenges = new ChallengeStore(state, {
  ttlSeconds: config.limits.challengeTtlSeconds,
  maxOpen: config.challenges.maxOpen,
  maxPerAccount: config.challenges.maxPerAccount,
});
const sponsorApp = createPublicSponsorApp({
  sponsor: config.sponsorAddress,
  registry: TESTNET_REGISTRY,
  trustedModules,
  chain,
  budget: sponsorBudget,
  windows,
  challenges,
  limits: config.limits,
  log,
});

// ---- the one public application ----
const root = createPublicRoot({ secret: proxySecret, version, apps: [sponsorApp, sellerApp] });
const server = serve(
  { fetch: root.fetch, port: config.port, hostname: config.host, serverOptions: { maxHeaderSize: 16_384 } },
  (info) =>
    log('info', 'listening', {
      host: info.address,
      port: info.port,
      version,
      network: NETWORK,
      payTo: config.payTo,
      recorder: recorder.address,
      gasAccount: gasAccount.address,
      sponsor: config.sponsorAddress,
      sponsoredCalls: Object.keys(PUBLIC_OWNER_CALLS).join(','),
      nodes: reader.endpoints.map((n) => `${n.transport}://${n.endpoint}`).join(','),
      receipts: store.log.length,
    }),
);
const http1 = server as HttpServer;
http1.requestTimeout = 60_000;
http1.headersTimeout = 10_000;
http1.keepAliveTimeout = 5_000;

// ---- background work: settle what expired, forget what is old ----
const tick = (): void => {
  void settleExpiredReservations({ budget: sponsorBudget, chain, log }).catch(() => undefined);
  windows.prune(86_400_000);
  challenges.prune();
};
tick();
const timer = setInterval(tick, 60_000);
timer.unref();

// a gas account with no gas cannot settle, and a sponsor with no CCD cannot sponsor: say so at start and every five minutes
const reportBalances = async (): Promise<void> => {
  try {
    const wei = await evmClient.getBalance({ address: gasAccount.address });
    log(wei > 0n ? 'info' : 'warn', 'gas', { signer: gasAccount.address, weiHex: wei.toString(16) });
  } catch {
    log('warn', 'gas', { signer: gasAccount.address, weiHex: 'unknown' });
  }
};
void reportBalances();
const balanceTimer = setInterval(() => void reportBalances(), 300_000);
balanceTimer.unref();

const shutdown = (signal: string): void => {
  log('info', 'shutdown', { signal });
  clearInterval(timer);
  server.close(() => {
    facilitatorServer.close();
    void state
      .flush()
      .then(() => store.close())
      .finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 8_000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
