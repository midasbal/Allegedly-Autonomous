// Read only: shows the shape of the first entries of the public agent registry indexer list, and counts the agents that
// have both an agent_uri and a metadata_hash. One request, no key, nothing sent but the query string.
//   tsx scripts/indexer-peek.ts <testnet|mainnet>
const network = process.argv[2] === 'mainnet' ? 'mainnet' : 'testnet';
const response = await fetch(
  `https://agent-registry-indexer.concordium.com/agents?network=${network}&limit=50`,
  {
    headers: { accept: 'application/json' },
  },
);
console.log('status', response.status);
const body = (await response.json()) as unknown;
const text = JSON.stringify(body);
console.log('top-level keys', body !== null && typeof body === 'object' ? Object.keys(body) : typeof body);
const list =
  (body as { agents?: unknown[]; data?: unknown[]; items?: unknown[] }).agents ??
  (body as { data?: unknown[] }).data ??
  (body as { items?: unknown[] }).items ??
  (Array.isArray(body) ? body : []);
console.log('entries', list.length, 'bytes', text.length);
console.log('first entry', JSON.stringify(list[0], null, 1).slice(0, 1500));
const both = list.filter((e) => {
  const r = e as Record<string, unknown>;
  return r['agent_uri'] != null && r['metadata_hash'] != null;
});
console.log('with agent_uri and metadata_hash (by those key names)', both.length);
