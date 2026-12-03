// Node-only code. Import it as `@allegedly-autonomous/core/node`, never from the browser-safe entry point.
//
// The card fetcher. A card lives at an `agent_uri` that the agent's owner chose: any host, any content. Fetching it is an
// outbound request to an address someone else named, so every step is limited:
//   - https only, no user info in the URL, port 443 only;
//   - the host must resolve to PUBLIC addresses only: never loopback, private, link-local (which holds the cloud metadata
//     address), carrier-grade NAT, multicast, reserved or documentation ranges, for IPv4 and IPv6, with IPv4 embedded in
//     IPv6 checked as IPv4. If ANY address a name resolves to is not public, the fetch is refused;
//   - the address that was checked is the address that is connected to: the checked address is pinned into the socket's
//     lookup, so a second resolution cannot hand the connection a different one (no DNS rebinding between check and use);
//   - the same checks are made again on every redirect, and there are at most 2 redirects;
//   - at most 300 KB of body, counted as it arrives, and 5 seconds in all (DNS, connect, redirects and download);
//   - the body is the raw bytes as served: the request asks for no compression, and a compressed response is refused.
import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { CARD_LIMITS, type CardFetchError, type CardFetcher, type FetchedCard } from './card.js';

// What a seller keeps on disk, read from a copy of its data directory (see store-read.ts).
export {
  ANCHORS_FILE,
  RECEIPTS_FILE,
  RECEIPT_LOG_FILE,
  readJsonLinesFile,
  readReceiptStoreDir,
  type StoreContents,
} from './store-read.js';

// ---------------------------------------------------------------------------------------------------------------------
// Which addresses may be connected to

const v4 = (text: string): number[] | null => {
  const parts = text.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^(0|[1-9][0-9]{0,2})$/.test(p))) return null;
  const nums = parts.map(Number);
  return nums.every((n) => n <= 255) ? nums : null;
};

/** IPv4 ranges that are not public unicast, as [address, prefix length]. */
const BLOCKED_V4: [number[], number][] = [
  [[0, 0, 0, 0], 8], // this network
  [[10, 0, 0, 0], 8], // private
  [[100, 64, 0, 0], 10], // carrier-grade NAT
  [[127, 0, 0, 0], 8], // loopback
  [[169, 254, 0, 0], 16], // link-local, which holds the cloud metadata address 169.254.169.254
  [[172, 16, 0, 0], 12], // private
  [[192, 0, 0, 0], 24], // IETF protocol assignments
  [[192, 0, 2, 0], 24], // documentation
  [[192, 88, 99, 0], 24], // 6to4 relay anycast
  [[192, 168, 0, 0], 16], // private
  [[198, 18, 0, 0], 15], // benchmarking
  [[198, 51, 100, 0], 24], // documentation
  [[203, 0, 113, 0], 24], // documentation
  [[224, 0, 0, 0], 4], // multicast
  [[240, 0, 0, 0], 4], // reserved, and the broadcast address
];

function inRange(a: number[], base: number[], prefix: number): boolean {
  let bits = prefix;
  for (let i = 0; i < 4 && bits > 0; i++, bits -= 8) {
    const mask = bits >= 8 ? 0xff : (0xff << (8 - bits)) & 0xff;
    if ((a[i]! & mask) !== (base[i]! & mask)) return false;
  }
  return true;
}

const publicV4 = (a: number[]): boolean => !BLOCKED_V4.some(([base, prefix]) => inRange(a, base, prefix));

/** Eight 16-bit groups of an IPv6 address, or null if it is not one. Handles `::`, a zone id and an embedded dotted IPv4. */
function parseV6(text: string): number[] | null {
  const bare = text.split('%')[0]!.toLowerCase();
  if (!/^[0-9a-f:.]+$/.test(bare)) return null;
  let head = bare;
  let tail: number[] = [];
  const dot = bare.lastIndexOf(':');
  if (bare.includes('.')) {
    const embedded = v4(bare.slice(dot + 1));
    if (embedded === null) return null;
    tail = [(embedded[0]! << 8) | embedded[1]!, (embedded[2]! << 8) | embedded[3]!];
    head = bare.slice(0, dot + 1);
    // "::ffff:" loses its last colon, but "::" (as in ::1.2.3.4) is the double colon itself and stays
    if (!head.endsWith('::')) head = head.slice(0, -1);
  }
  const halves = head.split('::');
  if (halves.length > 2) return null;
  const groups = (s: string): number[] | null => {
    if (s === '') return [];
    const out: number[] = [];
    for (const g of s.split(':')) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const left = groups(halves[0]!);
  const right = halves.length === 2 ? groups(halves[1]!) : [];
  if (left === null || right === null) return null;
  const all =
    halves.length === 2
      ? [...left, ...Array<number>(8 - left.length - right.length - tail.length).fill(0), ...right, ...tail]
      : [...left, ...tail];
  return all.length === 8 && all.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? all : null;
}

function publicV6(h: number[]): boolean {
  if (h.slice(0, 5).every((g) => g === 0)) {
    // ::, ::1, IPv4-mapped ::ffff:a.b.c.d, and the deprecated IPv4-compatible form: mapped is judged as its IPv4, the rest never
    if (h[5] === 0xffff) return publicV4([h[6]! >> 8, h[6]! & 0xff, h[7]! >> 8, h[7]! & 0xff]);
    return false;
  }
  // NAT64 64:ff9b::/96 carries an IPv4 address: it is public only if that address is. 64:ff9b:1::/48 is local use.
  if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((g) => g === 0))
    return publicV4([h[6]! >> 8, h[6]! & 0xff, h[7]! >> 8, h[7]! & 0xff]);
  // only global unicast 2000::/3 is ever public
  if ((h[0]! & 0xe000) !== 0x2000) return false;
  if (h[0] === 0x2001 && h[1]! < 0x0200) return false; // 2001::/23: protocol assignments, Teredo and others
  if (h[0] === 0x2001 && h[1] === 0x0db8) return false; // documentation
  if (h[0] === 0x2002) return false; // 6to4
  if (h[0] === 0x3fff && h[1]! < 0x1000) return false; // documentation
  return true;
}

/** Whether a literal IP address is a public one that a card fetch may connect to. A string that is not an IP address is not. */
export function isPublicAddress(address: string): boolean {
  const kind = isIP(address.split('%')[0]!);
  if (kind === 4) {
    const a = v4(address);
    return a !== null && publicV4(a);
  }
  if (kind === 6) {
    const h = parseV6(address);
    return h !== null && publicV6(h);
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------------------------
// The fetcher

export interface CardTransportRequest {
  url: URL;
  /** Absent in every real fetch (port 443). A test that connects to a local listener names its port. */
  port?: number;
  /** The address that was checked. The connection must go to it and to nothing else. */
  address: string;
  family: 4 | 6;
  signal: AbortSignal;
}
export interface CardTransportResponse {
  status: number;
  headers: Record<string, string | undefined>;
  body: AsyncIterable<Uint8Array>;
  close(): void;
}
/** One HTTPS GET to a given address. The default is node:https; a test substitutes its own. */
export type CardTransport = (request: CardTransportRequest) => Promise<CardTransportResponse>;

class Refused extends Error {
  constructor(
    readonly code: CardFetchError,
    detail: string,
  ) {
    super(detail);
  }
}

/** The default transport: node:https with the lookup pinned to the checked address, certificate checking on, no pooling. */
export const httpsTransport: CardTransport = (req) =>
  new Promise((resolve, reject) => {
    const host = req.url.hostname.replace(/^\[|\]$/g, '');
    const pending = httpsRequest(
      {
        host,
        // the fetcher never sets `port`: every card URL is on 443. Only a test that talks to a local listener does.
        port: req.port ?? 443,
        path: `${req.url.pathname}${req.url.search}`,
        method: 'GET',
        // the name is for the certificate and the SNI; the address is the one that was checked
        servername: isIP(host) ? undefined : host,
        lookup: ((_name: string, options: { all?: boolean }, callback: (...args: unknown[]) => void) => {
          if (options?.all) callback(null, [{ address: req.address, family: req.family }]);
          else callback(null, req.address, req.family);
        }) as never,
        agent: false,
        signal: req.signal,
        headers: {
          accept: 'application/json, */*;q=0.1',
          // the hash is over the bytes as served, so no compression is asked for
          'accept-encoding': 'identity',
          'user-agent': 'allegedly-autonomous-card-check',
        },
      },
      (res) => {
        const headers: Record<string, string | undefined> = {};
        for (const [k, v] of Object.entries(res.headers)) headers[k] = Array.isArray(v) ? v[0] : v;
        resolve({
          status: res.statusCode ?? 0,
          headers,
          body: res as unknown as AsyncIterable<Uint8Array>,
          close: () => void res.destroy(),
        });
      },
    );
    pending.on('error', reject);
    pending.end();
  });

export interface CardFetcherOptions {
  /** Resolves a host name to its addresses. Default: the system resolver, all addresses. */
  resolve?: (host: string) => Promise<string[]>;
  transport?: CardTransport;
  maxBytes?: number;
  timeoutMs?: number;
  maxRedirects?: number;
}

const defaultResolve = async (host: string): Promise<string[]> =>
  (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** Checks a card URL before anything is resolved or connected: https, a plain host, port 443, no user info. */
export function checkCardUrl(text: string): URL {
  if (text.length === 0 || text.length > 4096)
    throw new Refused('bad_url', 'the URL is empty or longer than 4096 characters');
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Refused('bad_url', 'not a URL');
  }
  if (url.protocol !== 'https:') throw new Refused('not_https', `only https is fetched, not ${url.protocol}`);
  if (url.username !== '' || url.password !== '')
    throw new Refused('bad_url', 'a URL with user info is not fetched');
  if (url.port !== '' && url.port !== '443') throw new Refused('bad_url', 'only port 443 is fetched');
  if (url.hostname === '') throw new Refused('bad_url', 'the URL has no host');
  // a name with no dot is a local or intranet name, not a public host (an address literal is judged by its address instead)
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) === 0 && !host.includes('.'))
    throw new Refused('bad_url', 'a host name with no dot is not fetched');
  return url;
}

/** The card fetcher with every limit above. Substitutes for the resolver and the transport exist so tests need no network. */
export function createCardFetcher(options: CardFetcherOptions = {}): CardFetcher {
  const resolve = options.resolve ?? defaultResolve;
  const transport = options.transport ?? httpsTransport;
  const maxBytes = options.maxBytes ?? CARD_LIMITS.maxBytes;
  const timeoutMs = options.timeoutMs ?? CARD_LIMITS.timeoutMs;
  const maxRedirects = options.maxRedirects ?? CARD_LIMITS.maxRedirects;

  return async (start: string): Promise<FetchedCard> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const aborted = new Promise<never>((_ok, fail) => {
      controller.signal.addEventListener(
        'abort',
        () => fail(new Refused('timeout', `no complete answer within ${timeoutMs} ms`)),
        { once: true },
      );
    });
    aborted.catch(() => undefined);
    const within = <T>(work: Promise<T>): Promise<T> => Promise.race([work, aborted]);
    try {
      let url = checkCardUrl(start);
      for (let redirects = 0; ; redirects++) {
        const host = url.hostname.replace(/^\[|\]$/g, '');
        let addresses: string[];
        if (isIP(host) !== 0) addresses = [host];
        else {
          try {
            addresses = await within(resolve(host));
          } catch (error) {
            if (error instanceof Refused) throw error;
            throw new Refused('dns_failed', 'the host name did not resolve');
          }
        }
        if (addresses.length === 0) throw new Refused('dns_failed', 'the host name resolved to no address');
        // every address the name resolves to must be public: a name that also points inside is refused
        const inside = addresses.find((a) => !isPublicAddress(a));
        if (inside !== undefined)
          throw new Refused('blocked_address', 'the host resolves to an address that is not public');
        const address = addresses[0]!;

        let response: CardTransportResponse;
        try {
          response = await within(
            transport({ url, address, family: isIP(address) === 6 ? 6 : 4, signal: controller.signal }),
          );
        } catch (error) {
          if (error instanceof Refused) throw error;
          throw new Refused('network', 'the connection failed');
        }
        try {
          if ([301, 302, 303, 307, 308].includes(response.status)) {
            const location = response.headers['location'];
            if (location === undefined)
              throw new Refused('http_status', `status ${response.status} with no Location`);
            if (redirects >= maxRedirects)
              throw new Refused('too_many_redirects', `more than ${maxRedirects} redirects`);
            // the next URL goes through every check above again, whatever the redirect says
            url = checkCardUrl(new URL(location, url).toString());
            continue;
          }
          if (response.status !== 200) throw new Refused('http_status', `status ${response.status}`);
          const encoding = response.headers['content-encoding'];
          if (encoding !== undefined && encoding.toLowerCase() !== 'identity')
            throw new Refused(
              'compressed',
              'the host served a compressed body, and the hash is over the bytes as served',
            );
          const declared = Number(response.headers['content-length'] ?? '0');
          if (Number.isFinite(declared) && declared > maxBytes)
            throw new Refused('too_large', `the card is larger than ${maxBytes} bytes`);
          const chunks: Uint8Array[] = [];
          let total = 0;
          const read = async (): Promise<void> => {
            for await (const chunk of response.body) {
              total += chunk.length;
              if (total > maxBytes)
                throw new Refused('too_large', `the card is larger than ${maxBytes} bytes`);
              chunks.push(chunk);
            }
          };
          try {
            await within(read());
          } catch (error) {
            if (error instanceof Refused) throw error;
            throw new Refused('network', 'the download failed');
          }
          const bytes = new Uint8Array(total);
          let at = 0;
          for (const c of chunks) {
            bytes.set(c, at);
            at += c.length;
          }
          return { ok: true, bytes, finalUrl: url.toString(), redirects };
        } finally {
          response.close();
        }
      }
    } catch (error) {
      if (error instanceof Refused) return { ok: false, error: error.code, detail: error.message };
      return { ok: false, error: 'network', detail: 'the fetch failed' };
    } finally {
      clearTimeout(timer);
      controller.abort();
    }
  };
}
