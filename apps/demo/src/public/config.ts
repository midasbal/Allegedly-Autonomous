import { readPayee } from '../config.js';
import type { AdvertPayee } from '@allegedly-autonomous/core';
import type { PublicSponsorLimits } from './sponsor.js';
import { DEFAULT_PUBLIC_SPONSOR_LIMITS } from './sponsor.js';

// The public service's configuration, from environment variables. Everything here is a number, an address or a name: the
// secrets are loaded separately (secrets.ts) and are not part of this object, so logging or inspecting the configuration can never
// show one. Every limit has a safe default; each name is listed in the Railway notes and the threat model.

export type PublicEnv = Record<string, string | undefined>;

export interface PublicConfig {
  host: string;
  port: number;
  /** The one directory everything is written under (a volume). */
  dataDir: string;
  /** The EVM address the demo seller is paid at. Public. */
  payTo: string;
  payee?: AdvertPayee;
  /** The Concordium account that pays the fees of sponsored calls. Public. */
  sponsorAddress: string;
  node: { host: string; port: number; useTls: boolean };
  evmRpcUrl: string;
  /** The most one payment may carry, in the token's atomic units (USDC has 6 decimals, so 1000 is 0.001 USDC). */
  paymentMaxAmount: bigint;
  limits: PublicSponsorLimits;
  budgets: {
    sponsorDailyMaxMicroCcd: bigint;
    gasDailyMaxWei: bigint;
    /** The worst case reserved for one settlement, in wei. */
    gasWorstCaseWei: bigint;
    gasDailyCount: number;
  };
  challenges: { maxOpen: number; maxPerAccount: number };
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const CCD_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{50}$/;

const whole = (env: PublicEnv, name: string, fallback: number, min: number, max: number): number => {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^(0|[1-9][0-9]{0,11})$/.test(raw) || Number(raw) < min || Number(raw) > max)
    throw new Error(`${name} must be a whole number from ${min} to ${max}`);
  return Number(raw);
};

const big = (env: PublicEnv, name: string, fallback: string): bigint => {
  const raw = env[name] === undefined || env[name] === '' ? fallback : env[name]!;
  if (!/^[1-9][0-9]{0,30}$/.test(raw)) throw new Error(`${name} must be a positive whole number`);
  return BigInt(raw);
};

export function readPublicConfig(env: PublicEnv): PublicConfig {
  const dataDir = env['AA_DATA_DIR'];
  if (!dataDir) throw new Error('set AA_DATA_DIR to the volume mount path, such as /data');
  if (!dataDir.startsWith('/') && !/^[A-Za-z]:[\\/]/.test(dataDir))
    throw new Error('AA_DATA_DIR must be an absolute path');

  const payTo = env['AA_SELLER_PAY_TO'] ?? '';
  if (!ADDRESS.test(payTo)) throw new Error('set AA_SELLER_PAY_TO to the EVM address the seller is paid at');
  const sponsorAddress = env['AA_CCD_SPONSOR_ADDRESS'] ?? '';
  if (!CCD_ADDRESS.test(sponsorAddress))
    throw new Error('set AA_CCD_SPONSOR_ADDRESS to the sponsor account address');

  const node = (env['AA_CCD_NODE'] ?? 'grpc.testnet.concordium.com:20000').split(':');
  const nodePort = Number(node[1]);
  if (node.length !== 2 || node[0] === '' || !Number.isInteger(nodePort) || nodePort < 1 || nodePort > 65535)
    throw new Error('AA_CCD_NODE must be host:port');

  const evmRpcUrl = env['AA_EVM_RPC_URL'] || 'https://sepolia.base.org';
  let rpc: URL;
  try {
    rpc = new URL(evmRpcUrl);
  } catch {
    throw new Error('AA_EVM_RPC_URL must be a URL');
  }
  if (rpc.protocol !== 'https:') throw new Error('AA_EVM_RPC_URL must be https');

  const d = DEFAULT_PUBLIC_SPONSOR_LIMITS;
  const limits: PublicSponsorLimits = {
    requestsPerMinute: {
      client: whole(env, 'AA_RATE_CLIENT_PER_MINUTE', d.requestsPerMinute.client, 1, 10_000),
      account: whole(env, 'AA_RATE_ACCOUNT_PER_MINUTE', d.requestsPerMinute.account, 1, 10_000),
    },
    sponsoredPerDay: {
      account: whole(env, 'AA_SPONSOR_PER_ACCOUNT_PER_DAY', d.sponsoredPerDay.account, 1, 1000),
      client: whole(env, 'AA_SPONSOR_PER_CLIENT_PER_DAY', d.sponsoredPerDay.client, 1, 10_000),
      global: whole(env, 'AA_SPONSOR_GLOBAL_PER_DAY', d.sponsoredPerDay.global, 1, 100_000),
    },
    challengeTtlSeconds: whole(env, 'AA_CHALLENGE_TTL_SECONDS', d.challengeTtlSeconds, 10, 600),
  };

  const payee = readPayee(env, payTo, false);
  return {
    host: env['HOST'] || '0.0.0.0',
    port: whole(env, 'PORT', 8080, 1, 65535),
    dataDir,
    payTo,
    ...(payee ? { payee } : {}),
    sponsorAddress,
    node: { host: node[0]!, port: nodePort, useTls: env['AA_CCD_NODE_TLS'] !== 'off' },
    evmRpcUrl,
    // 0.001 USDC: one call of the paid route
    paymentMaxAmount: big(env, 'AA_PAYMENT_MAX_AMOUNT', '1000'),
    limits,
    budgets: {
      // 2,000 CCD a day: about 24 journeys a day at the measured fees (about 84 CCD each: bind 22, register 36, revoke 26), when
      // the website reports each transaction; about 10 a day when it does not (the worst case stays as spent). See the notes.
      sponsorDailyMaxMicroCcd: big(env, 'AA_SPONSOR_DAILY_MAX_MICROCCD', '2000000000'),
      // 0.005 ETH a day, and 0.0001 ETH reserved for each settlement
      gasDailyMaxWei: big(env, 'AA_GAS_DAILY_MAX_WEI', '5000000000000000'),
      gasWorstCaseWei: big(env, 'AA_GAS_WORST_CASE_WEI', '100000000000000'),
      gasDailyCount: whole(env, 'AA_GAS_DAILY_COUNT', 200, 1, 100_000),
    },
    challenges: {
      maxOpen: whole(env, 'AA_CHALLENGES_MAX_OPEN', 2000, 10, 100_000),
      maxPerAccount: whole(env, 'AA_CHALLENGES_MAX_PER_ACCOUNT', 5, 1, 100),
    },
  };
}

/** The names of the variables that hold secrets (values), removed from the environment once they are read. */
export const SECRET_VARIABLES = [
  'AA_PROXY_SECRET',
  'AA_FACILITATOR_KEY',
  'AA_RECORDER_KEY',
  'AA_CCD_SPONSOR_KEY',
] as const;
