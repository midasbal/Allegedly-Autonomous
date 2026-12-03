import { readFileSync } from 'node:fs';
import {
  parseAttestationRequirement,
  type AttestationMode,
  type AttestationRequirement,
} from '@allegedly-autonomous/core';

/** The only network the demo takes payments on. It is testnet only. */
export const NETWORK = 'eip155:84532';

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
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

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
  };
}
