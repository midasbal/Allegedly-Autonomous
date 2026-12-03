import type { Server as HttpServer } from 'node:http';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { hashMessage, recoverPublicKey } from 'viem';
import {
  DEFAULT_POLICY,
  NETWORK_CONFIGS,
  TESTNET_REGISTRY,
  buildAdvert,
  bytesToHex,
  compressPublicKey,
  decideV2,
  defaultAcceptNamespaces,
  hexToBytes,
  readAgentByExternalReferenceExt,
  readAttestationAnchor,
  readOwnerOfKey,
  readerFromEnv,
  resolvePayee,
  warmRegistryReads,
  type ChainReader,
  type ReceiptLogEntry,
  type Recorder,
} from '@allegedly-autonomous/core';
import {
  ANCHORS_FILENAME,
  AccountabilityGate,
  FileAttestationStore,
  FilePinBook,
  FileReceiptStore,
  LoggedReceiptStore,
  loadRecorder,
} from '@allegedly-autonomous/gate';
import { readJsonLinesFile } from '@allegedly-autonomous/core/node';
import { NETWORK, readSellerConfig } from './config.js';
import { readCcdKeyFile, readTokenFile } from './key-file.js';
import { createAnchorScheduler, createAnchorSender, lastAnchoredSeq } from './log-anchor.js';
import { jsonLogger, type Logger } from './log.js';
import { moduleSettings } from './module-settings.js';
import { createSeller } from './seller.js';

/** Warns at startup if the recorder key is not an accountable agent, since receipts signed by it would replay with a warning. */
async function checkRecorder(recorder: Recorder, reader: ChainReader, log: Logger): Promise<void> {
  try {
    const message = 'allegedly-autonomous/startup-check';
    const signature = await recorder.signMessage(message);
    const uncompressed = await recoverPublicKey({ hash: hashMessage(message), signature });
    const key = bytesToHex(compressPublicKey(hexToBytes(uncompressed)));
    const block = await reader.finalizedBlock();
    // the recorder key is judged under the same namespaces the gate accepts for payments
    const views = await Promise.all(
      defaultAcceptNamespaces(NETWORK).map(async (namespace) => {
        const [owner, agent] = await Promise.all([
          readOwnerOfKey(reader, TESTNET_REGISTRY, key, block.hash, namespace),
          readAgentByExternalReferenceExt(reader, TESTNET_REGISTRY, key, block.hash, namespace),
        ]);
        return { namespace, key: owner.record, agent: agent.record };
      }),
    );
    const decision = decideV2({ views, policy: {} });
    log(decision.verdict.decision === 'accept' ? 'info' : 'warn', 'recorder', {
      address: recorder.address,
      accountable: decision.verdict.decision === 'accept',
      reason: decision.verdict.reason,
      namespace: decision.decoded.selected?.namespace ?? undefined,
      owner: decision.decoded.selected?.keyOwner ?? undefined,
      token: decision.decoded.selected?.tokenId ?? undefined,
    });
  } catch {
    log('warn', 'recorder', { address: recorder.address, accountable: false, reason: 'check_failed' });
  }
}

/** Warns at startup if what the seller advertises about its own payee does not resolve, since a paying agent would not accept it. */
async function checkPayee(
  advert: ReturnType<typeof buildAdvert> | undefined,
  cfg: ReturnType<typeof readSellerConfig>,
  chain: ChainReader,
  logger: Logger,
): Promise<void> {
  if (advert === undefined || advert.payee === null) return;
  const rails: { network: string; payTo: string }[] = [
    ...(advert.payee.evm ? [{ network: NETWORK, payTo: cfg.payTo }] : []),
    ...(advert.payee.native && cfg.ccd ? [{ network: cfg.ccd.network, payTo: cfg.ccd.payTo }] : []),
  ];
  for (const rail of rails) {
    try {
      const resolved = await resolvePayee({ reader: chain, advert, ...rail });
      logger(resolved.accountable ? 'info' : 'warn', 'payee', {
        rail: resolved.rail,
        accountable: resolved.accountable,
        reason: resolved.reason,
        owner: resolved.owner ?? undefined,
        token: resolved.token ?? undefined,
      });
    } catch {
      logger('warn', 'payee', { rail: rail.network, accountable: false, reason: 'check_failed' });
    }
  }
}

const log = jsonLogger();
const config = readSellerConfig(process.env);
const facilitatorToken = config.facilitatorAuthFile
  ? await readTokenFile(config.facilitatorAuthFile, 'facilitator auth token')
  : undefined;
const recorder = await loadRecorder(process.env);
const reader = readerFromEnv(process.env);
const moduleConfig = await moduleSettings(process.env);
// The receipt log (AA_RECEIPT_LOG=on): a hash-chained sidecar beside the store, with an entry for every receipt and settlement addendum
// it keeps. With an anchor account, the head is written to Concordium every N entries (AA_LOG_ANCHOR_EVERY) from the seller's own
// account; on demand it is the ops command's job.
const storeDir = join(config.dataDir, 'receipts');
const anchorsFile = join(storeDir, ANCHORS_FILENAME);
const anchoring: { onEntry?: (entry: ReceiptLogEntry) => void } = {};
const store = config.receiptLog
  ? await LoggedReceiptStore.open({ dir: storeDir, onLogged: (entry) => anchoring.onEntry?.(entry) })
  : await FileReceiptStore.open({ dir: storeDir });
if (store instanceof LoggedReceiptStore) {
  log('info', 'receipt_log', {
    entries: store.log.length,
    head: store.log.head()?.hash,
    recoveredOnOpen: store.recovered,
  });
  if (config.logAnchor?.every !== undefined) {
    const node = (process.env['AA_CCD_NODE'] ?? 'grpc.testnet.concordium.com:20000').split(':');
    const sender = createAnchorSender({
      address: config.logAnchor.address,
      keyHex: await readCcdKeyFile(config.logAnchor.keyFile, 'log anchor'),
      host: node[0]!,
      port: Number(node[1] ?? '20000'),
      useTls: process.env['AA_CCD_NODE_TLS'] !== 'off',
    });
    const existing = (await readJsonLinesFile(anchorsFile)) ?? [];
    const scheduler = createAnchorScheduler({
      every: config.logAnchor.every,
      log: store.log,
      anchorsFile,
      sender,
      logger: log,
      ...(lastAnchoredSeq(existing) !== undefined ? { initialLastSeq: lastAnchoredSeq(existing)! } : {}),
    });
    anchoring.onEntry = scheduler.onEntry;
  }
}
// uploaded owner attestations, by hash; only a seller that asks for them keeps any
// Bounded: when it is full it refuses new uploads and never drops one (AA_ATTESTATION_MAX_ENTRIES, AA_ATTESTATION_MAX_BYTES)
const limitOf = (name: string): number | undefined => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return undefined;
  if (!/^[1-9][0-9]{0,12}$/.test(raw)) throw new Error(`${name} must be a positive whole number`);
  return Number(raw);
};
const maxEntries = limitOf('AA_ATTESTATION_MAX_ENTRIES');
const maxBytes = limitOf('AA_ATTESTATION_MAX_BYTES');
const attestations =
  config.attestation === 'off'
    ? undefined
    : await FileAttestationStore.open(join(config.dataDir, 'attestations'), {
        ...(maxEntries !== undefined ? { maxEntries } : {}),
        ...(maxBytes !== undefined ? { maxBytes } : {}),
      });
// an upload is kept only if it is the presentation the agent's owner anchored on that agent's token
const attestationAnchor = async (token: string): Promise<string | null> =>
  (await readAttestationAnchor(reader, TESTNET_REGISTRY, token)).sha256;
const pins = config.tofu === 'off' ? undefined : await FilePinBook.open(join(config.dataDir, 'pins.json'));

// One policy object, used by the gate and by the advertisement, so what the seller says is what the gate does
const gatePolicy = {
  ...DEFAULT_POLICY,
  // the native rail's network is allowed only when the seller takes it
  allowedNetworks: [...DEFAULT_POLICY.allowedNetworks, ...(config.ccd ? [config.ccd.network] : [])],
  modules: moduleConfig.modules,
  mandate: config.mandate,
  ...(config.attestation !== 'off' && config.attestationRequirement
    ? { attestation: config.attestation, attestationRequirement: config.attestationRequirement }
    : {}),
};
const advertise = config.advertise
  ? buildAdvert({
      policy: gatePolicy,
      paymentNetwork: NETWORK,
      genesisHash: NETWORK_CONFIGS.testnet.genesisHash,
      registry: TESTNET_REGISTRY,
      // who stands behind the payTo, said once and the same on every response
      ...(config.payee ? { payee: config.payee } : {}),
      // with the native rail on, the advertisement lists both rails (the EVM one alone is what it was before)
      ...(config.ccd
        ? {
            rails: [
              { kind: 'evm-exact-eip3009' as const, network: NETWORK },
              {
                kind: 'ccd-exact-sponsored-v1' as const,
                network: config.ccd.network,
                assets: config.ccd.offers.map((o) => o.asset),
              },
            ],
          }
        : {}),
    })
  : undefined;

const gate = new AccountabilityGate({
  reader,
  recorder,
  // the recorder key is bound under the EVM payment namespaces: every receipt says so, native ones included
  recorderNamespaces: defaultAcceptNamespaces(NETWORK),
  store,
  policy: gatePolicy,
  ...(attestations ? { attestations } : {}),
  ...(moduleConfig.trustedModules ? { trustedModules: moduleConfig.trustedModules } : {}),
  ...(pins
    ? {
        tofu: {
          book: pins,
          pin: config.tofu === 'owner+token' ? ('owner+token' as const) : ('owner' as const),
        },
      }
    : {}),
  log: (event) => log('info', 'gate', { ...event }),
});

const app = createSeller({
  ...(advertise ? { advertise } : {}),
  ...(store instanceof LoggedReceiptStore ? { receiptLog: { log: store.log, anchorsFile } } : {}),
  ...(attestations ? { attestations, attestationAnchor } : {}),
  gate,
  store,
  payTo: config.payTo,
  ...(config.ccd ? { ccd: config.ccd } : {}),
  facilitatorUrl: config.facilitatorUrl,
  ...(facilitatorToken ? { facilitatorToken } : {}),
  corsOrigins: config.corsOrigins,
  trustProxyHops: config.trustProxyHops,
  log,
  // reads both registries once at startup, so the first paid request is not a cold read
  warmup: () => warmRegistryReads(reader, TESTNET_REGISTRY),
  remoteAddress: (c) => {
    try {
      return getConnInfo(c).remote.address;
    } catch {
      return undefined;
    }
  },
});

// A plain HTTP server, bound to the configured host (loopback by default). TLS, if any, belongs to a reverse proxy.
const server = serve(
  // Set explicitly, to the value Node uses by default. An owner attestation is NOT carried in a header: its 6.6 KB would
  // make the PAYMENT-SIGNATURE header 12.9 KB (apps/demo/test/carriage.test.ts), so the agent uploads it and names it by hash.
  { fetch: app.fetch, port: config.port, hostname: config.host, serverOptions: { maxHeaderSize: 16_384 } },
  (info) => {
    log('info', 'listening', {
      host: info.address,
      port: info.port,
      network: NETWORK,
      recorder: recorder.address,
      payTo: config.payTo,
      ...(config.ccd
        ? {
            ccdNetwork: config.ccd.network,
            ccdPayTo: config.ccd.payTo,
            ccdOffers: config.ccd.offers.map((o) => `${o.asset}:${o.amount}`).join(','),
          }
        : {}),
      tofu: config.tofu,
      mandate: config.mandate,
      attestation: config.attestation,
      advertise: advertise !== undefined,
      facilitator: config.facilitator,
      facilitatorUrl: config.facilitatorUrl,
      nodes: reader.endpoints.map((n) => `${n.transport}://${n.endpoint}`).join(','),
      crossCheck: process.env['AA_CROSSCHECK'] === '1' || process.env['AA_CROSSCHECK'] === 'true',
      modules: moduleConfig.modules,
      trustedModulesFile: moduleConfig.trustedModules !== undefined,
      skippedReceiptLines: store.skippedOnOpen,
    });
  },
);
const http = server as HttpServer;
http.requestTimeout = 15_000;
http.headersTimeout = 10_000;
http.keepAliveTimeout = 5_000;

void checkRecorder(recorder, reader, log);
void checkPayee(advertise, config, reader, log);

const shutdown = (signal: string): void => {
  log('info', 'shutdown', { signal });
  server.close(() => {
    void store.close().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(1), 5_000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
