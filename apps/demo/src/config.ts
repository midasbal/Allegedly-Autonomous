import { readFileSync } from 'node:fs';
import {
  parseAttestationRequirement,
  type AttestationMode,
  type AttestationRequirement,
} from '@allegedly-autonomous/core';

/** The EVM network the demo takes payments on. It is testnet only. */
export const NETWORK = 'eip155:84532';
/** The native Concordium rail's network: Concordium testnet (the first 32 hex characters of its genesis hash). */
export const CCD_NETWORK = 'ccd:4221332d34e1694168c2a0c0b3fd0f27';

/** One thing the seller takes on the native rail, for one call: an asset (`CCD`, or a protocol-level token id) and an amount. */
export interface CcdOffer {
  asset: string;
  /** Atomic units: microCCD, or the token's own smallest unit. */
  amount: string;
}

export interface SellerCcdConfig {
  network: string;
  /** The Concordium account that receives the payments, base58. */
  payTo: string;
  offers: CcdOffer[];
  /** How long a payer's transaction may be valid for, in seconds. */
  maxTimeoutSeconds: number;
}

export interface FacilitatorCcdConfig {
  network: string;
  sponsorAddress: string;
  /** A file holding the sponsor's signing key as 64 hex characters. */
  sponsorKeyFile: string;
  node: { host: string; port: number; useTls: boolean };
  /** The only recipients served on the native rail. */
  payToAllow: string[];
  /** The most one native payment may carry, in the atomic units of its asset. */
  maxAmount: bigint;
  budget: { maxTotalMicroCcd?: bigint; maxSettlements: number };
}

export interface SellerConfig {
  host: string;
  port: number;
  payTo: string;
  /** Which facilitator checks and settles payments: the one this repo runs, or the public x402.org one. */
  facilitator: 'self' | 'public';
  facilitatorUrl: string;
  /** A file holding the bearer token the facilitator wants, if it wants one. */
  facilitatorAuthFile?: string;
  dataDir: string;
  /** Exact origins that may read the API from a browser. Empty means no CORS headers at all. */
  corsOrigins: string[];
  /** How many reverse proxies sit in front, so the client address can be taken from X-Forwarded-For. Default 0. */
  trustProxyHops: number;
  tofu: 'off' | 'owner' | 'owner+token';
  /**
   * What the gate does with an owner mandate on the agent token (see spec/threat-model.md). The library default is
   * "off"; the demo seller enforces one when the owner has set one, and accepts an agent that has none.
   */
  mandate: 'off' | 'enforce' | 'require';
  /**
   * What the gate does with an owner attestation (see spec/threat-model.md). "off" (the default) reads nothing. "record"
   * checks one the payment carries and writes the outcome in the receipt, and accepts the payment whatever the outcome.
   * "require" refuses a payment with no attestation and one whose attestation fails any check.
   */
  attestation: AttestationMode;
  /** What an attestation must show. Present exactly when `attestation` is not "off". */
  attestationRequirement?: AttestationRequirement;
  /**
   * Whether the seller advertises its gate policy to paying agents, as the x402 v2 extension "allegedly-autonomous". On by
   * default for the demo seller. Off, the seller works with every agent exactly as before.
   */
  advertise: boolean;
  /** The native Concordium rail, beside the EVM one. Absent: the seller takes EVM payments only. */
  ccd?: SellerCcdConfig;
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const CCD_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{50}$/;
const ASSET_ID = /^[A-Za-z0-9._-]{1,128}$/;
const POSITIVE = /^[1-9][0-9]{0,29}$/;

/** "CCD:1000,EUDemo:10000": the assets the seller takes on the native rail, each with its price for one call. */
function parseOffers(text: string): CcdOffer[] {
  const offers = text
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((entry) => {
      const [asset, amount, ...more] = entry.split(':');
      if (
        more.length > 0 ||
        asset === undefined ||
        amount === undefined ||
        !ASSET_ID.test(asset) ||
        !POSITIVE.test(amount)
      )
        throw new Error(
          'AA_SELLER_CCD_OFFERS must be a comma-separated list of ASSET:AMOUNT, such as CCD:1000',
        );
      return { asset, amount };
    });
  if (offers.length < 1 || offers.length > 4 || new Set(offers.map((o) => o.asset)).size !== offers.length)
    throw new Error('AA_SELLER_CCD_OFFERS must hold 1 to 4 offers, each of a different asset');
  return offers;
}

function readSellerCcd(env: Record<string, string | undefined>): SellerCcdConfig | undefined {
  const payTo = env['AA_SELLER_CCD_PAY_TO'];
  if (payTo === undefined || payTo === '') return undefined;
  if (!CCD_ADDRESS.test(payTo)) throw new Error('AA_SELLER_CCD_PAY_TO must be a Concordium account address');
  const timeout = Number(env['AA_SELLER_CCD_TIMEOUT'] ?? '60');
  if (!Number.isInteger(timeout) || timeout < 10 || timeout > 600)
    throw new Error('AA_SELLER_CCD_TIMEOUT must be 10 to 600 seconds');
  return {
    network: env['AA_CCD_NETWORK'] ?? CCD_NETWORK,
    payTo,
    offers: parseOffers(env['AA_SELLER_CCD_OFFERS'] ?? 'CCD:1000'),
    maxTimeoutSeconds: timeout,
  };
}

/** The self-hosted facilitator is the demo default. The public one is the alternative. */
const FACILITATOR_URLS = { self: 'http://127.0.0.1:4022', public: 'https://x402.org/facilitator' } as const;

function assertHttpsOrLoopback(value: string, name: string): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be a URL`);
  }
  if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    throw new Error(`${name} must be https, or a loopback address`);
  }
}

export interface FacilitatorConfig {
  host: string;
  port: number;
  keyFile: string;
  /** The Base Sepolia JSON-RPC endpoint the facilitator reads and sends transactions through. */
  rpcUrl: string;
  authFile?: string;
  /** Only payments to these addresses are served. Absent only when the operator asked for `any`. */
  payToAllow?: string[];
  /** The largest amount one payment may carry, in atomic units. Default 100000 (0.1 USDC). */
  maxAmount: bigint;
  /** The native Concordium rail, with the sponsor account as signer. Absent: this facilitator serves the EVM rail only. */
  ccd?: FacilitatorCcdConfig;
}

function readFacilitatorCcd(env: Record<string, string | undefined>): FacilitatorCcdConfig | undefined {
  const keyFile = env['AA_CCD_SPONSOR_KEY_FILE'];
  if (keyFile === undefined || keyFile === '') return undefined;
  const sponsorAddress = env['AA_CCD_SPONSOR_ADDRESS'] ?? '';
  if (!CCD_ADDRESS.test(sponsorAddress))
    throw new Error('set AA_CCD_SPONSOR_ADDRESS to the sponsor account address');
  // the recipient allow-list is on and has no "any": the sponsor pays fees for payments to these accounts only
  const allow = (env['AA_CCD_PAY_TO_ALLOW'] || env['AA_SELLER_CCD_PAY_TO'] || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (allow.length === 0)
    throw new Error(
      'set AA_SELLER_CCD_PAY_TO or AA_CCD_PAY_TO_ALLOW: the sponsor serves listed recipients only',
    );
  if (allow.some((a) => !CCD_ADDRESS.test(a)))
    throw new Error('AA_CCD_PAY_TO_ALLOW must list Concordium account addresses');
  const node = (env['AA_CCD_NODE'] ?? 'grpc.testnet.concordium.com:20000').split(':');
  const port = Number(node[1]);
  if (node.length !== 2 || node[0] === '' || !Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('AA_CCD_NODE must be host:port');
  const bigint = (name: string, fallback: string): bigint => {
    const text = env[name] ?? fallback;
    if (!POSITIVE.test(text)) throw new Error(`${name} must be a positive whole number`);
    return BigInt(text);
  };
  const settlements = Number(env['AA_CCD_SPONSOR_MAX_SETTLEMENTS'] ?? '5');
  if (!Number.isInteger(settlements) || settlements < 0 || settlements > 100000)
    throw new Error('AA_CCD_SPONSOR_MAX_SETTLEMENTS must be a whole number');
  return {
    network: env['AA_CCD_NETWORK'] ?? CCD_NETWORK,
    sponsorAddress,
    sponsorKeyFile: keyFile,
    node: { host: node[0]!, port, useTls: env['AA_CCD_NODE_TLS'] !== 'off' },
    payToAllow: allow,
    maxAmount: bigint('AA_CCD_MAX_AMOUNT', '100000'),
    budget: {
      // The worst case reserved for one settlement is NOT set here: it is derived from the energy cap the gate enforces and the
      // price of energy on chain (measured on testnet: one sponsored transfer cost 635 energy, 5,689,316 microCCD, all of it the
      // sponsor's). The total defaults to the settlement count times that worst case, and can be set lower or higher.
      ...(env['AA_CCD_SPONSOR_MAX_FEE_MICROCCD']
        ? { maxTotalMicroCcd: bigint('AA_CCD_SPONSOR_MAX_FEE_MICROCCD', '1') }
        : {}),
      maxSettlements: settlements,
    },
  };
}

/** Reads the facilitator service settings from the environment. Values are paths, addresses and URLs, never keys. */
export function readFacilitatorConfig(env: Record<string, string | undefined>): FacilitatorConfig {
  const port = Number(env['AA_FACILITATOR_PORT'] ?? '4022');
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('AA_FACILITATOR_PORT must be a port number');
  const rpcUrl = env['AA_EVM_RPC_URL'] || 'https://sepolia.base.org';
  assertHttpsOrLoopback(rpcUrl, 'AA_EVM_RPC_URL');
  // The recipient allow-list is on by default, so the gas account can only settle payments to the demo seller. It
  // comes from AA_FACILITATOR_PAYTO_ALLOW, or else from the seller's own pay-to address. Serving any recipient is
  // possible only by saying so (AA_FACILITATOR_PAYTO_ALLOW=any).
  const rawAllow = env['AA_FACILITATOR_PAYTO_ALLOW'] || env['AA_SELLER_PAY_TO'] || '';
  if (rawAllow === '') {
    throw new Error(
      'set AA_SELLER_PAY_TO or AA_FACILITATOR_PAYTO_ALLOW, so the facilitator knows whose payments it may settle',
    );
  }
  const allow =
    rawAllow.trim() === 'any'
      ? []
      : rawAllow
          .split(',')
          .map((s) => s.trim())
          .filter((s) => s.length > 0);
  if (allow.some((a) => !ADDRESS.test(a)))
    throw new Error('AA_FACILITATOR_PAYTO_ALLOW must list EVM addresses, or be any');
  const max = env['AA_FACILITATOR_MAX_AMOUNT'] ?? '100000';
  if (!/^[1-9][0-9]{0,30}$/.test(max))
    throw new Error('AA_FACILITATOR_MAX_AMOUNT must be a positive integer');
  return {
    host: env['AA_FACILITATOR_HOST'] ?? '127.0.0.1',
    port,
    keyFile: required(env, 'AA_FACILITATOR_KEY_FILE'),
    rpcUrl,
    ...(env['AA_FACILITATOR_AUTH_FILE'] ? { authFile: env['AA_FACILITATOR_AUTH_FILE'] } : {}),
    ...(allow.length > 0 ? { payToAllow: allow } : {}),
    maxAmount: BigInt(max),
    ...(readFacilitatorCcd(env) ? { ccd: readFacilitatorCcd(env)! } : {}),
  };
}

function required(env: Record<string, string | undefined>, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
}

function origin(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(
      'AA_CORS_ORIGINS must hold a comma-separated list of origins such as https://example.org',
    );
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.origin !== value) {
    throw new Error('AA_CORS_ORIGINS entries must be bare origins (scheme, host, optional port)');
  }
  return url.origin;
}

/** Reads and validates the seller settings from the environment. Values are paths, addresses and URLs, never keys. */
export function readSellerConfig(env: Record<string, string | undefined>): SellerConfig {
  const payTo = required(env, 'AA_SELLER_PAY_TO');
  if (!ADDRESS.test(payTo)) throw new Error('AA_SELLER_PAY_TO must be an EVM address');
  const port = Number(env['AA_SELLER_PORT'] ?? '4021');
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('AA_SELLER_PORT must be a port number');
  const facilitator = env['AA_FACILITATOR'] ?? 'self';
  if (facilitator !== 'self' && facilitator !== 'public')
    throw new Error('AA_FACILITATOR must be self or public');
  const facilitatorUrl = env['AA_FACILITATOR_URL'] ?? FACILITATOR_URLS[facilitator];
  assertHttpsOrLoopback(facilitatorUrl, 'AA_FACILITATOR_URL');
  const hops = Number(env['AA_TRUST_PROXY_HOPS'] ?? '0');
  if (!Number.isInteger(hops) || hops < 0 || hops > 5) throw new Error('AA_TRUST_PROXY_HOPS must be 0 to 5');
  const tofu = env['AA_TOFU'] ?? 'owner';
  if (tofu !== 'off' && tofu !== 'owner' && tofu !== 'owner+token') {
    throw new Error('AA_TOFU must be off, owner or owner+token');
  }
  const mandate = env['AA_MANDATE'] ?? 'enforce';
  if (mandate !== 'off' && mandate !== 'enforce' && mandate !== 'require')
    throw new Error('AA_MANDATE must be off, enforce or require');
  const advertise = env['AA_ADVERTISE'] ?? 'on';
  if (advertise !== 'on' && advertise !== 'off') throw new Error('AA_ADVERTISE must be on or off');
  const attestation = env['AA_ATTESTATION'] ?? 'off';
  if (attestation !== 'off' && attestation !== 'record' && attestation !== 'require')
    throw new Error('AA_ATTESTATION must be off, record or require');
  let attestationRequirement: AttestationRequirement | undefined;
  if (attestation !== 'off') {
    // the requirement is a small JSON file: {"maxAgeSeconds": 3600, "statements": [{"type": "minAge", "years": 18}, ...]}
    const file = env['AA_ATTESTATION_REQUIREMENT_FILE'];
    if (!file) throw new Error('with AA_ATTESTATION record or require, set AA_ATTESTATION_REQUIREMENT_FILE');
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw new Error('AA_ATTESTATION_REQUIREMENT_FILE could not be read as JSON');
    }
    const parsed = parseAttestationRequirement(raw);
    if (!parsed.ok) throw new Error(`AA_ATTESTATION_REQUIREMENT_FILE: ${parsed.why}`);
    attestationRequirement = parsed.requirement;
  } else if (env['AA_ATTESTATION_REQUIREMENT_FILE']) {
    throw new Error('AA_ATTESTATION_REQUIREMENT_FILE is set but AA_ATTESTATION is off');
  }
  return {
    host: env['AA_SELLER_HOST'] ?? '127.0.0.1',
    port,
    payTo,
    facilitator,
    facilitatorUrl,
    ...(env['AA_FACILITATOR_AUTH_FILE'] ? { facilitatorAuthFile: env['AA_FACILITATOR_AUTH_FILE'] } : {}),
    dataDir: required(env, 'AA_DATA_DIR'),
    corsOrigins: (env['AA_CORS_ORIGINS'] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .map(origin),
    trustProxyHops: hops,
    tofu,
    mandate,
    attestation,
    ...(attestationRequirement ? { attestationRequirement } : {}),
    advertise: advertise === 'on',
    ...(readSellerCcd(env) ? { ccd: readSellerCcd(env)! } : {}),
  };
}
