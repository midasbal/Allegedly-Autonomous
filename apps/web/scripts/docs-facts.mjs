// The numbers and tables of the docs that come from the repository, read once and written to src/lib/docs/facts.generated.json.
//
//   node apps/web/scripts/docs-facts.mjs          writes the snapshot
//   node apps/web/scripts/docs-facts.mjs --check  exits 1 if the snapshot on disk is not what the repository gives now
//
// The site is built without the repository around it (apps/web is deployed on its own), so the docs do not read the repository at
// build time: they read this snapshot. A test (test/docs-facts.test.ts) computes the facts again and fails if the snapshot is stale,
// so a number on the docs cannot drift from the repository. Nothing here is typed by hand: every value is read from a file or
// imported from the packages' own exports.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const target = resolve(here, '../src/lib/docs/facts.generated.json');
const read = (p) => readFileSync(join(repo, p), 'utf8');

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
  }
  return out.sort();
}

/** Every receipt in evidence/ (a file, a line of a .jsonl, or one inside {receipt}): the same finding rule as the evidence test. */
function receiptsIn(evidenceDir) {
  const as = (v) => {
    if (typeof v !== 'object' || v === null) return null;
    if (
      (v.v === '1' || v.v === '2') &&
      typeof v.id === 'string' &&
      typeof v.body === 'object' &&
      v.body !== null
    )
      return v;
    if (typeof v.receipt === 'object' && v.receipt !== null) return as(v.receipt);
    return null;
  };
  let count = 0;
  for (const file of walk(evidenceDir)) {
    const name = relative(evidenceDir, file);
    if (name === 'manifest.json') continue;
    const text = readFileSync(file, 'utf8');
    if (file.endsWith('.json')) {
      try {
        if (as(JSON.parse(text))) count += 1;
      } catch {
        // not JSON
      }
    } else if (file.endsWith('.jsonl')) {
      for (const line of text.split('\n')) {
        if (line.trim() === '') continue;
        try {
          if (as(JSON.parse(line))) count += 1;
        } catch {
          // not JSON
        }
      }
    }
  }
  return count;
}

export async function computeFacts() {
  // ---- the last full test run recorded ----
  const rows = read('evidence/test-runs/summary.md')
    .split('\n')
    .filter((l) => l.includes('full suite'))
    .map((l) => l.split('|').map((c) => c.trim()));
  const last = rows.at(-1);
  if (!last || !/^\d{4}-\d{2}-\d{2}$/.test(last[1] ?? '') || !/^\d+$/.test(last[4] ?? ''))
    throw new Error('evidence/test-runs/summary.md: the last "full suite" row is not in the expected form');
  const tests = {
    date: last[1],
    name: last[3],
    total: Number(last[4]),
    passed: Number(last[5]),
    failed: Number(last[6]),
    skipped: Number(last[7]),
    files: Number(last[8]),
  };

  // ---- the threat model ----
  const threat = read('spec/threat-model.md').split('\n');
  const invariants = threat.filter((l) => /^(\d+)\. \*\*/.test(l)).length;
  const actors = threat.filter((l) => /^### 2\.\d+ /.test(l)).length;

  // ---- the evidence folder ----
  const manifest = JSON.parse(read('evidence/manifest.json'));
  const evidenceReadme = read('evidence/README.md').split('\n');
  const txRows = (network) =>
    evidenceReadme.filter((l) => l.startsWith('| 20') && l.includes(`| ${network} |`)).length;
  const evidenceTest = read('packages/core/test/evidence.test.ts');
  const olderFormat = [
    ...evidenceTest.matchAll(/'([^']+\.jsonl?(?::\d+)?)':\s*(NATIVE_OLDER|ATTESTATION_OLDER),/g),
  ].map((m) => ({
    path: m[1],
    family: m[2] === 'NATIVE_OLDER' ? 'native' : 'attestation',
  }));
  const receipts = receiptsIn(join(repo, 'evidence'));
  const replayLines = read('evidence/live-run-2026-12-09/live-payment-replay-online.txt').split('\n');
  const count = (re) => replayLines.filter((l) => re.test(l)).length;
  const liveReplay = {
    pass: count(/^ {2}PASS /),
    skip: count(/^ {2}SKIP /),
    warn: count(/^ {2}WARN /),
    fail: count(/^ {2}FAIL /),
  };
  const evidenceFolders = readdirSync(join(repo, 'evidence'), { withFileTypes: true }).filter((e) =>
    e.isDirectory(),
  ).length;

  // ---- the networks and registries, from the core package's own exports ----
  const core = await import(pathToFileURL(join(repo, 'packages/core/dist/index.js')).href);
  const networks = Object.values(core.NETWORK_CONFIGS).map((n) => ({
    name: n.name,
    genesisHash: n.genesisHash,
    keyRegistry: n.registry.keyRegistry,
    agentRegistry: n.registry.agentRegistry,
    trustedKeyModules: n.trustedModules.keyRegistry.map((m) => m.moduleRef),
    trustedAgentModules: n.trustedModules.agentRegistry.map((m) => m.moduleRef),
    endpoints: n.endpoints.map((e) => `${e.host}:${e.port}`),
    defaultEvmChain: core.DEFAULT_EVM_CHAIN[n.name],
  }));

  // ---- the command line tool and the MCP server ----
  const cli = await import(pathToFileURL(join(repo, 'packages/cli/dist/commands/index.js')).href);
  const commands = cli.COMMANDS.map((c) => ({ name: c.name, summary: c.summary }));
  const mcpTools = [...read('packages/mcp/src/server.ts').matchAll(/registerTool\(\s*'([a-z_]+)'/g)].map(
    (m) => m[1],
  );

  // ---- the public service's limits and budgets (defaults in its source) and what the sponsor may co-sign ----
  const need = (text, re, what) => {
    const m = re.exec(text);
    if (!m) throw new Error(`apps/demo: could not read ${what}`);
    return m.slice(1).map(Number);
  };
  const sponsorSource = read('apps/demo/src/public/sponsor.ts');
  const configSource = read('apps/demo/src/public/config.ts');
  const [rpmClient, rpmAccount] = need(
    sponsorSource,
    /requestsPerMinute: \{ client: (\d+), account: (\d+) \}/,
    'requestsPerMinute',
  );
  const [perAccount, perClient, perGlobal] = need(
    sponsorSource,
    /sponsoredPerDay: \{ account: (\d+), client: (\d+), global: (\d+) \}/,
    'sponsoredPerDay',
  );
  const [challengeTtl] = need(sponsorSource, /challengeTtlSeconds: (\d+),\n\};/, 'challengeTtlSeconds');
  const [maxOpen] = need(configSource, /'AA_CHALLENGES_MAX_OPEN', (\d+)/, 'AA_CHALLENGES_MAX_OPEN');
  const [maxPerAccount] = need(
    configSource,
    /'AA_CHALLENGES_MAX_PER_ACCOUNT', (\d+)/,
    'AA_CHALLENGES_MAX_PER_ACCOUNT',
  );
  const [sponsorDailyMicro] = need(
    configSource,
    /'AA_SPONSOR_DAILY_MAX_MICROCCD', '(\d+)'/,
    'AA_SPONSOR_DAILY_MAX_MICROCCD',
  );
  const [gasDailyWei] = need(configSource, /'AA_GAS_DAILY_MAX_WEI', '(\d+)'/, 'AA_GAS_DAILY_MAX_WEI');
  const [maxPayment] = need(configSource, /'AA_PAYMENT_MAX_AMOUNT', '(\d+)'/, 'AA_PAYMENT_MAX_AMOUNT');
  const service = {
    requestsPerMinute: { client: rpmClient, account: rpmAccount },
    sponsoredPerDay: { account: perAccount, client: perClient, global: perGlobal },
    challengeTtlSeconds: challengeTtl,
    challengesMaxOpen: maxOpen,
    challengesMaxPerAccount: maxPerAccount,
    sponsorDailyCcd: sponsorDailyMicro / 1_000_000,
    gasDailyEth: String(Number(gasDailyWei) / 1e18),
    maxPaymentAtomic: maxPayment,
    maxOwnerExpirySeconds: core.MAX_OWNER_EXPIRY_SECONDS,
    sponsoredCalls: Object.entries(core.PUBLIC_OWNER_CALLS).map(([name, c]) => ({
      name,
      registry: c.registry,
      maxEnergy: c.maxEnergy,
    })),
  };

  // ---- the receipt format v2: the freeze, its hash, its vectors, the reasons ----
  const schemaSha256 = read('spec/receipt-v2.schema.sha256').trim().split(/\s+/)[0];
  const vectors = read('spec/receipt-v2.vector-ids.txt')
    .split('\n')
    .filter((l) => /^[0-9a-f]{64}$/.test(l.trim())).length;
  const frozenMatch = /frozen as of (\d{4}-\d{2}-\d{2})/.exec(read('spec/receipt-v2-history.md'));
  if (!frozenMatch)
    throw new Error('spec/receipt-v2-history.md: the freeze date is not in the expected form');
  const receiptFormat = {
    frozen: frozenMatch[1],
    schemaSha256,
    vectors,
    verdictReasons: [...core.VERDICT_REASONS_V2],
  };

  // ---- the MCP server's limits ----
  const mcpLimits = read('packages/mcp/src/limits.ts');
  const [mcpInFlight] = need(mcpLimits, /inFlight: (\d+)/, 'the MCP inFlight limit');
  const deadlineMatch = /CALL_DEADLINE_MS = ([\d_]+);/.exec(read('packages/mcp/src/server.ts'));
  if (!deadlineMatch) throw new Error('packages/mcp: could not read CALL_DEADLINE_MS');
  const mcpDeadlineMs = Number(deadlineMatch[1].replace(/_/g, ''));

  // ---- the gate's default limits, from the gate package's own export ----
  const gate = await import(pathToFileURL(join(repo, 'packages/gate/dist/index.js')).href);
  const gateLimits = JSON.parse(JSON.stringify(gate.DEFAULT_LIMITS));

  // ---- the recorded outputs of the two live replays, pasted on the CLI page exactly as they are on disk ----
  const replayTexts = {
    payment: read('evidence/live-run-2026-12-09/live-payment-replay-online.txt'),
    refusal: read('evidence/live-run-2026-12-09/live-refusal-replay-online.txt'),
  };

  const web = JSON.parse(read('apps/web/package.json'));
  return {
    replayTexts,
    gateLimits,
    receiptFormat,
    mcpLimits: { inFlight: mcpInFlight, deadlineSeconds: mcpDeadlineMs / 1000 },
    service,
    tests,
    threatModel: { invariants, actors },
    evidence: {
      folders: evidenceFolders,
      files: manifest.length,
      receipts,
      olderFormat,
      transactions: { baseSepolia: txRows('Base Sepolia'), concordiumTestnet: txRows('Concordium testnet') },
      liveReplay,
    },
    networks,
    cli: { commands },
    mcp: { tools: mcpTools },
    node: web.engines.node,
  };
}

const facts = await computeFacts();
const text = `${JSON.stringify(facts, null, 2)}\n`;
if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(target, 'utf8');
  } catch {
    // missing
  }
  if (current !== text) {
    console.error('the docs facts snapshot is stale: run node apps/web/scripts/docs-facts.mjs');
    process.exit(1);
  }
  console.log('the docs facts snapshot is current');
} else if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(target, text);
  console.log(`wrote ${relative(repo, target)}`);
}
