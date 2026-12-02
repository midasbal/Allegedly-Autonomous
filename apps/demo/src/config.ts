/** The only network the demo takes payments on. It is testnet only. */
export const NETWORK = 'eip155:84532';

export interface SellerConfig {
  host: string;
  port: number;
  payTo: string;
  facilitatorUrl: string;
  dataDir: string;
  /** Exact origins that may read the API from a browser. Empty means no CORS headers at all. */
  corsOrigins: string[];
  /** How many reverse proxies sit in front, so the client address can be taken from X-Forwarded-For. Default 0. */
  trustProxyHops: number;
  tofu: 'off' | 'owner' | 'owner+token';
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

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
  const facilitatorUrl = env['AA_FACILITATOR_URL'] ?? 'https://x402.org/facilitator';
  const parsed = new URL(facilitatorUrl);
  if (parsed.protocol !== 'https:' && parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') {
    throw new Error('AA_FACILITATOR_URL must be https');
  }
  const hops = Number(env['AA_TRUST_PROXY_HOPS'] ?? '0');
  if (!Number.isInteger(hops) || hops < 0 || hops > 5) throw new Error('AA_TRUST_PROXY_HOPS must be 0 to 5');
  const tofu = env['AA_TOFU'] ?? 'owner';
  if (tofu !== 'off' && tofu !== 'owner' && tofu !== 'owner+token') {
    throw new Error('AA_TOFU must be off, owner or owner+token');
  }
  return {
    host: env['AA_SELLER_HOST'] ?? '127.0.0.1',
    port,
    payTo,
    facilitatorUrl,
    dataDir: required(env, 'AA_DATA_DIR'),
    corsOrigins: (env['AA_CORS_ORIGINS'] ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .map(origin),
    trustProxyHops: hops,
    tofu,
  };
}
