import { createHash, timingSafeEqual } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { clientKey } from '../seller.js';

// The public service is reached only through the website's own server-side forwarding. The forwarding adds a shared secret in a
// header; every route except the health check refuses a request without the right value. Two consequences are designed in:
//   - the secret is compared in constant time (both sides are hashed first, so the comparison is of fixed-length digests and does
//     not depend on how much of the secret a guess has right, nor on its length);
//   - the client's address is taken from a header the website sets (X-AA-Client-IP), and it is believed ONLY because the request
//     carried the secret. Nobody else can make this service believe an address, which is how the per-client limits cannot be
//     spoofed by a client of the website. Anything the platform puts in X-Forwarded-For is never read.

export const PROXY_HEADER = 'x-aa-proxy';
export const CLIENT_IP_HEADER = 'x-aa-client-ip';

const IPISH = /^[0-9a-fA-F:.]{2,45}$/;
const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

export type GuardVariables = { clientIp: string };

/**
 * The guard. `exempt` paths skip it (the health check, which returns nothing but "ok" and the version). A refusal says only that
 * the request is not accepted: it does not say whether the header was missing or wrong.
 */
export function proxyGuard(options: {
  secret: string;
  exempt?: readonly string[];
}): MiddlewareHandler<{ Variables: GuardVariables }> {
  const expected = digest(options.secret);
  const exempt = new Set(options.exempt ?? ['/health']);
  return async (c, next) => {
    if (exempt.has(c.req.path)) return next();
    const given = c.req.header(PROXY_HEADER);
    const ok = given !== undefined && given.length <= 512 && timingSafeEqual(digest(given), expected);
    if (!ok)
      return c.json({ error: 'refused', reason: 'proxy_unauthorized' }, 401, { 'Cache-Control': 'no-store' });
    const claimed = c.req.header(CLIENT_IP_HEADER)?.trim();
    c.set('clientIp', claimed !== undefined && IPISH.test(claimed) ? clientKey(claimed) : 'unknown');
    return next();
  };
}

/** The client address the guard stored for this request ('unknown' when the website sent none). */
export function clientOf(c: Context): string {
  return (c as Context<{ Variables: GuardVariables }>).get('clientIp') ?? 'unknown';
}
