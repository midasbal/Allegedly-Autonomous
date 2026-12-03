import type { Server as HttpServer } from 'node:http';
import { serve } from '@hono/node-server';
import { getConnInfo } from '@hono/node-server/conninfo';
import { createPublicClient, formatEther, http } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { baseSepolia } from 'viem/chains';
import { NETWORK, readFacilitatorConfig } from './config.js';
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
import { GrpcWebChainReader } from '@allegedly-autonomous/core';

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
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 5_000).unref();
};
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
