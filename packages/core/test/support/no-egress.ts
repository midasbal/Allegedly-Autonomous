// Test support: nothing in a test of the card fetcher may send a packet to an address outside this machine.
//
// Two separate things are kept here, and a test checks both.
//
// 1. The tripwire. It replaces `net.Socket.prototype.connect` (which `net.connect`, `tls.connect` and `https.request` all end up
//    in) with a version that REFUSES to connect to anything that is not loopback, counts the attempt, and fails before anything
//    is sent. An IP literal is judged by itself. A name is judged by the address its lookup returns: a pinned lookup (the real
//    transport's) is wrapped and its answer checked, and a name with no lookup of its own is refused before any DNS query
//    leaves the machine (except `localhost`). So even a fetcher whose guard has been mutated away cannot reach a real address
//    from a test. What a test reads is the count of attempts: `nonLoopback` must be empty. Local listeners are allowed.
//
// 2. The reference. An independent list of the address ranges that must never be connected to (written here as first and last
//    integers, not as the prefix lengths the fetcher uses). The fake connectors of the fetcher tests do not open sockets at all:
//    they only record what they were asked to connect to, and a test fails if any of it falls in the reference ranges. A
//    mutated guard therefore fails the tests, and no packet leaves, because the connector is fake.
import dns from 'node:dns';
import net from 'node:net';

/** The IPv4 ranges that are never public, as [first, last] integers. Independent of the code under test. */
export const INSIDE_V4: readonly (readonly [number, number])[] = [
  [0x00000000, 0x00ffffff],
  [0x0a000000, 0x0affffff],
  [0x64400000, 0x647fffff],
  [0x7f000000, 0x7fffffff],
  [0xa9fe0000, 0xa9feffff],
  [0xac100000, 0xac1fffff],
  [0xc0000000, 0xc00000ff],
  [0xc0000200, 0xc00002ff],
  [0xc0586300, 0xc05863ff],
  [0xc0a80000, 0xc0a8ffff],
  [0xc6120000, 0xc613ffff],
  [0xc6336400, 0xc63364ff],
  [0xcb007100, 0xcb0071ff],
  [0xe0000000, 0xffffffff],
];

const v4Number = (text: string): number | null => {
  const parts = text.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0;
};

/**
 * Whether an address is one a card fetch must never connect to, judged by the reference above and not by the fetcher. An
 * IPv4 address hidden in an IPv6 form counts as that IPv4 address. Anything that is not an address at all counts as inside.
 */
export function isInsideByReference(address: string): boolean {
  const text = address.toLowerCase().split('%')[0]!;
  const v4 = v4Number(text);
  if (v4 !== null) return INSIDE_V4.some(([lo, hi]) => v4 >= lo && v4 <= hi);
  if (!text.includes(':')) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  if (mapped) return isInsideByReference(mapped[1]!);
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(text);
  if (hexMapped) {
    const hi = parseInt(hexMapped[1]!, 16);
    const lo = parseInt(hexMapped[2]!, 16);
    return isInsideByReference(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  if (text === '::' || text === '::1') return true;
  const first = parseInt(text.split(':')[0] || '0', 16);
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7, unique local (holds the AWS metadata address)
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10, link-local
  if ((first & 0xff00) === 0xff00) return true; // multicast
  if ((first & 0xe000) !== 0x2000) return true; // outside global unicast
  return text.startsWith('2001:db8:') || text.startsWith('2002:');
}

/** Loopback addresses only: the tripwire lets nothing else through. */
const isLoopbackAddress = (address: string): boolean => {
  const text = address.toLowerCase();
  return text === '::1' || /^127\.\d+\.\d+\.\d+$/.test(text) || /^::ffff:127\.\d+\.\d+\.\d+$/.test(text);
};

export interface EgressAttempt {
  host: string;
  port: number | undefined;
}

export interface Tripwire {
  /** Every attempt to connect outside loopback. It was refused before anything was sent. Must stay empty. */
  nonLoopback: EgressAttempt[];
  /** Every connection to loopback (a local listener the test started). */
  loopback: EgressAttempt[];
  restore(): void;
}

type LookupCallback = (error: Error | null, address?: unknown, family?: number) => void;
type LookupFn = (hostname: string, options: unknown, callback: LookupCallback) => void;

export function installEgressTripwire(): Tripwire {
  const original = net.Socket.prototype.connect;
  const tripwire: Tripwire = {
    nonLoopback: [],
    loopback: [],
    restore: () => void (net.Socket.prototype.connect = original),
  };
  const refuse = (host: string, port: number | undefined): Error => {
    tripwire.nonLoopback.push({ host, port });
    return new Error(
      `egress blocked by the test: a connection to ${host}:${String(port)} was refused before any packet`,
    );
  };
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    const first = args[0];
    const portArg = typeof first === 'number' ? first : undefined;
    const isOptions = typeof first === 'object' && first !== null;
    const options = isOptions
      ? (first as { host?: unknown; port?: unknown; path?: unknown; lookup?: unknown })
      : undefined;
    // unix sockets and anything that is not a TCP connect to a host are not judged
    if (options !== undefined && typeof options.path === 'string') return original.apply(this, args as never);
    const host =
      options !== undefined
        ? typeof options.host === 'string'
          ? options.host
          : 'localhost'
        : typeof args[1] === 'string'
          ? args[1]
          : 'localhost';
    const port =
      options !== undefined ? (typeof options.port === 'number' ? options.port : undefined) : portArg;
    if (options === undefined && portArg === undefined) return original.apply(this, args as never);

    if (net.isIP(host) !== 0) {
      if (!isLoopbackAddress(host)) throw refuse(host, port);
      tripwire.loopback.push({ host, port });
      return original.apply(this, args as never);
    }
    // a name: judged by the address its lookup returns. With no lookup of its own, only `localhost` may be asked for
    const custom = options?.lookup as LookupFn | undefined;
    if (custom === undefined && host !== 'localhost') throw refuse(host, port);
    const inner: LookupFn = custom ?? (dns.lookup as unknown as LookupFn);
    const wrapped: LookupFn = (name, lookupOptions, callback) => {
      inner(name, lookupOptions, (error, address, family) => {
        if (error) return callback(error);
        const list = Array.isArray(address)
          ? address.map((a: { address: string }) => a.address)
          : [String(address)];
        const outside = list.find((a) => !isLoopbackAddress(a));
        if (outside !== undefined) return callback(refuse(outside, port));
        tripwire.loopback.push({ host: list[0] ?? name, port });
        callback(null, address, family);
      });
    };
    const next =
      options !== undefined
        ? { ...options, host, lookup: wrapped }
        : { port: portArg, host, lookup: wrapped };
    return original.apply(this, [next, ...(options !== undefined ? args.slice(1) : args.slice(2))] as never);
  } as typeof net.Socket.prototype.connect;
  return tripwire;
}
