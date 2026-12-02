import { NETWORK_CONFIGS, type ConfiguredNetworkName } from '../networks.js';
import { FailoverChainReader, parseEndpointList, type EndpointConfig } from './failover-reader.js';

type Env = Record<string, string | undefined>;

const flag = (value: string | undefined): boolean => value === '1' || value === 'true';

/**
 * The endpoints named by the environment, or the network's default (TLS only).
 *
 *   AA_CONCORDIUM_ENDPOINTS  an ordered list: tls://host:port,plaintext://host:port
 *   AA_ALLOW_PLAINTEXT       1 to allow plaintext entries. Without it a plaintext entry is an error.
 *   AA_CONCORDIUM_GRPC_URL   the older single-endpoint form (a URL, with AA_CONCORDIUM_GRPC_PORT)
 */
export function endpointsFromEnv(env: Env, network: ConfiguredNetworkName = 'testnet'): EndpointConfig[] {
  const allowPlaintext = flag(env['AA_ALLOW_PLAINTEXT']);
  const list = env['AA_CONCORDIUM_ENDPOINTS'];
  if (list !== undefined && list !== '') return parseEndpointList(list, allowPlaintext);
  const url = env['AA_CONCORDIUM_GRPC_URL'];
  if (url !== undefined && url !== '') {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      throw new Error('AA_CONCORDIUM_GRPC_URL must be a URL such as https://grpc.testnet.concordium.com');
    }
    const port = Number(env['AA_CONCORDIUM_GRPC_PORT'] ?? (parsed.port || 20000));
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error('AA_CONCORDIUM_GRPC_PORT must be a port number');
    if (parsed.protocol === 'https:') return [{ host: parsed.hostname, port, transport: 'tls' }];
    if (parsed.protocol === 'http:') {
      if (!allowPlaintext)
        throw new Error('AA_CONCORDIUM_GRPC_URL is plaintext (http), which needs AA_ALLOW_PLAINTEXT=1');
      return [{ host: parsed.hostname, port, transport: 'plaintext', allowPlaintext: true }];
    }
    throw new Error('AA_CONCORDIUM_GRPC_URL must be an https or http URL');
  }
  return NETWORK_CONFIGS[network].endpoints.map((e) => ({ ...e }));
}

/**
 * Builds the chain reader the environment describes. Always a FailoverChainReader, even for one endpoint, so that a
 * receipt records which node served it.
 *
 *   AA_CROSSCHECK        1 to confirm each pinned block with a second node when two are up (default off)
 *   AA_NODE_DEADLINE_MS  the per-call deadline in milliseconds (default DEFAULT_DEADLINE_MS)
 */
export function readerFromEnv(env: Env, network: ConfiguredNetworkName = 'testnet'): FailoverChainReader {
  const deadline = env['AA_NODE_DEADLINE_MS'];
  const deadlineMs = deadline === undefined || deadline === '' ? undefined : Number(deadline);
  if (deadlineMs !== undefined && (!Number.isInteger(deadlineMs) || deadlineMs < 100))
    throw new Error('AA_NODE_DEADLINE_MS must be a whole number of milliseconds, at least 100');
  return new FailoverChainReader({
    endpoints: endpointsFromEnv(env, network),
    // from the configured network, never from a node: a node that reports another genesis is refused
    expectedGenesis: NETWORK_CONFIGS[network].genesisHash,
    crossCheck: flag(env['AA_CROSSCHECK']),
    ...(deadlineMs !== undefined ? { deadlineMs } : {}),
  });
}
