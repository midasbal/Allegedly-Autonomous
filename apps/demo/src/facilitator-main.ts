import type { Server as HttpServer } from 'node:http';
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { createPublicClient, formatEther, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import { NETWORK, readFacilitatorConfig, readOwnerSponsorConfig } from './config.js';
import { moduleSettings } from './module-settings.js';
import { createOwnerSponsorApp } from './owner-sponsor.js';
import { ownerSponsorNode } from './owner-sponsor-node.js';
import {
  buildFacilitator,
  ccdExactRegistration,
  createFacilitatorApp,
  evmExactRegistration,
} from './facilitator.js';
import { readCcdKeyFile, readKeyFile, readTokenFile } from './key-file.js';
import { createWorstCaseFee } from './fee-rate.js';
import { jsonLogger } from './log.js';
import { SponsorBudget } from './sponsor-budget.js';
import {
  GrpcWebChainReader,
  NETWORK_CONFIGS,
  TESTNET_REGISTRY,
  networkByGenesis,
  ownerLargestWorstCaseFeeMicroCcd,
} from '@allegedly-autonomous/core';

// The facilitator service. The registrations list is where a payment rail is added: the EVM exact scheme, and (when a sponsor
// key is configured) the native Concordium exact scheme, with the sponsor account as its signer.
const log = jsonLogger();
const config = readFacilitatorConfig(process.env);
const account = privateKeyToAccount(await readKeyFile(config.keyFile, 'facilitator'));
const authToken = config.authFile
  ? await readTokenFile(config.authFile, 'facilitator auth token')
  : undefined;

const ccd = config.ccd;
const sponsorKey = ccd ? await readCcdKeyFile(ccd.sponsorKeyFile, 'sponsor') : undefined;
// what a settlement cost the sponsor is read from the node after it finalizes (never from the payer)
const feeReader = ccd
  ? new GrpcWebChainReader({
      baseUrl: `${ccd.node.useTls ? 'https' : 'http'}://${ccd.node.host}`,
      port: ccd.node.port,
    })
  : undefined;
const facilitator = buildFacilitator([
  evmExactRegistration({ account, rpcUrl: config.rpcUrl }),
  ...(ccd && sponsorKey
    ? [
        ccdExactRegistration({
          network: ccd.network,
          sponsorAddress: ccd.sponsorAddress,
          sponsorKeyHex: sponsorKey,
          host: ccd.node.host,
          port: ccd.node.port,
          useTls: ccd.node.useTls,
        }),
      ]
    : []),
]);
// The worst case of one settlement is derived (energy cap x price of energy), never typed in. The price must be readable at
// start-up: a sponsor that cannot size what it risks does not start.
const worstCaseFee = feeReader ? createWorstCaseFee(feeReader) : undefined;
const largestWorstCase = worstCaseFee ? await worstCaseFee('token') : undefined;
const ccdWorstCase = worstCaseFee ? await worstCaseFee('CCD') : undefined;
const sponsorBudget =
  ccd && largestWorstCase !== undefined
    ? new SponsorBudget({
        maxSettlements: ccd.budget.maxSettlements,
        // unless the operator set a total, the budget is the settlements it allows at their worst case
        maxTotalMicroCcd: ccd.budget.maxTotalMicroCcd ?? largestWorstCase * BigInt(ccd.budget.maxSettlements),
        reservePerSettlementMicroCcd: largestWorstCase,
      })
    : undefined;
const app = createFacilitatorApp({
  facilitator,
  log,
  networks: [NETWORK],
  maxAmount: config.maxAmount,
  ...(ccd && feeReader && worstCaseFee && sponsorBudget
    ? {
        ccd: {
          network: ccd.network,
          payToAllow: ccd.payToAllow,
          maxAmount: ccd.maxAmount,
          sponsor: sponsorBudget,
          worstCaseFee,
          feeOf: async (hash: string) => {
            const found = await feeReader.transactionByHash(hash);
            return found === null || found.cost === null ? null : BigInt(found.cost);
          },
        },
      }
    : {}),
  ...(authToken ? { authToken } : {}),
  ...(config.payToAllow ? { payToAllow: config.payToAllow } : {}),
  remoteAddress: (c) => {
    try {
      return getConnInfo(c).remote.address;
    } catch {
      return undefined;
    }
  },
});

// The owner-onboarding sponsor, beside the facilitator (AA_OWNER_SPONSOR=on): it co-signs an owner's four registry calls with the
// same sponsor account. Its own fee budget, and its reservation per call, are derived from the energy a call is signed with and the
// price of energy on chain, like the native rail's. A price that cannot be read at start-up means it does not start.
const ownerSponsorConfig = readOwnerSponsorConfig(process.env);
let ownerSponsorServer: ReturnType<typeof serve> | undefined;
if (ownerSponsorConfig) {
  if (!ccd || !sponsorKey || !feeReader)
    throw new Error(
      'AA_OWNER_SPONSOR=on needs the native rail sponsor (AA_CCD_SPONSOR_ADDRESS and AA_CCD_SPONSOR_KEY_FILE)',
    );
  const moduleConfig = await moduleSettings(process.env);
  const rate = await feeReader.energyRate!();
  const largest = ownerLargestWorstCaseFeeMicroCcd(rate);
  const ownerApp = createOwnerSponsorApp({
    sponsor: ccd.sponsorAddress,
    registry: TESTNET_REGISTRY,
    trustedModules:
      moduleConfig.trustedModules ?? networkByGenesis(NETWORK_CONFIGS.testnet.genesisHash)!.trustedModules,
    chain: ownerSponsorNode({
      reader: feeReader,
      host: ccd.node.host,
      port: ccd.node.port,
      useTls: ccd.node.useTls,
      sponsorKeyHex: sponsorKey,
    }),
    budget: new SponsorBudget({
      maxSettlements: ownerSponsorConfig.global,
      maxTotalMicroCcd: ownerSponsorConfig.maxTotalMicroCcd ?? largest * BigInt(ownerSponsorConfig.global),
      reservePerSettlementMicroCcd: largest,
    }),
    limits: {
      perAccount: { max: ownerSponsorConfig.perAccount, windowSeconds: ownerSponsorConfig.windowSeconds },
      global: { max: ownerSponsorConfig.global, windowSeconds: ownerSponsorConfig.windowSeconds },
    },
    log,
    remoteAddress: (c) => {
      try {
        return getConnInfo(c).remote.address;
      } catch {
        return undefined;
      }
    },
  });
  ownerSponsorServer = serve(
    { fetch: ownerApp.fetch, port: ownerSponsorConfig.port, hostname: ownerSponsorConfig.host },
    (info) =>
      log('info', 'owner_sponsor_listening', {
        host: info.address,
        port: info.port,
        sponsor: ccd.sponsorAddress,
        perAccount: ownerSponsorConfig.perAccount,
        global: ownerSponsorConfig.global,
        windowSeconds: ownerSponsorConfig.windowSeconds,
        largestWorstCaseMicroCcd: largest.toString(),
      }),
  );
}

const server = serve(
  { fetch: app.fetch, port: config.port, hostname: config.host, serverOptions: { maxHeaderSize: 16_384 } },
  (info) => {
    log('info', 'listening', {
      host: info.address,
      port: info.port,
      network: NETWORK,
      signer: account.address,
      auth: authToken !== undefined,
      payToAllowed: config.payToAllow?.length ?? 0,
      ...(ccd
        ? {
            ccdNetwork: ccd.network,
            ccdSponsor: ccd.sponsorAddress,
            ccdPayToAllowed: ccd.payToAllow.length,
            ccdMaxAmount: ccd.maxAmount.toString(),
            sponsorBudgetMicroCcd: (sponsorBudget?.snapshot().remainingMicroCcd ?? '0').toString(),
            sponsorMaxSettlements: ccd.budget.maxSettlements,
            worstCaseCcdFeeMicroCcd: ccdWorstCase?.toString(),
            worstCaseTokenFeeMicroCcd: largestWorstCase?.toString(),
          }
        : {}),
    });
  },
);
const http1 = server as HttpServer;
http1.requestTimeout = 60_000;
http1.headersTimeout = 10_000;
http1.keepAliveTimeout = 5_000;

// A facilitator with no gas cannot settle. Say so at startup and then every five minutes, until it has some.
const publicClient = createPublicClient({ chain: baseSepolia, transport: http(config.rpcUrl) });
const reportBalance = async (): Promise<void> => {
  try {
    const wei = await publicClient.getBalance({ address: account.address });
    log(wei > 0n ? 'info' : 'warn', 'gas', { signer: account.address, eth: formatEther(wei) });
  } catch {
    log('warn', 'gas', { signer: account.address, eth: 'unknown' });
  }
};
void reportBalance();
const timer = setInterval(() => void reportBalance(), 300_000);
timer.unref();

const shutdown = (signal: string): void => {
  log('info', 'shutdown', { signal });
  ownerSponsorServer?.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5_000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
