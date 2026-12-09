import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FACTS, RECEIPT, RECEIPT_SOURCE, RECEIPT_SOURCE_URL, SETTLEMENT_URL } from '../src/lib/facts';
import { BUILT_ON, CAPABILITIES, FAQ, GITHUB_URL, NAV, STEPS } from '../src/lib/site';

// Every number, id and link the landing page shows is checked here against the file it comes from.

const webRoot = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = resolve(webRoot, '../..');
const read = (path: string) => readFileSync(join(repoRoot, path), 'utf8');

type Receipt = {
  id: string;
  body: {
    verdict: { decision: string; reason: string };
    payer: { address: string };
    chain: { block: { height: string; slotTime: string } };
    payment: { requirements: { amount: string; network: string; asset: string } };
    decoded: { selected: { keyOwner: string; tokenId: string; namespace: string } };
  };
  settlement: { network: string; transactionHash: string };
};

const receipt = JSON.parse(read(RECEIPT_SOURCE)) as Receipt;

describe('the receipt card', () => {
  it('shows what the recorded receipt file says', () => {
    expect(receipt.id).toBe(RECEIPT.id);
    expect(`${receipt.body.verdict.decision}/${receipt.body.verdict.reason}`).toBe('accept/accountable');
    expect(RECEIPT.verdict).toBe('accountable');
    expect(receipt.body.payer.address).toBe(RECEIPT.payerAddress);
    expect(receipt.body.chain.block.height).toBe(RECEIPT.blockHeight);
    expect(receipt.body.chain.block.slotTime).toBe(RECEIPT.blockSlotTime);
    expect(receipt.body.payment.requirements.amount).toBe(RECEIPT.amountRaw);
    expect(receipt.body.decoded.selected.keyOwner).toBe(RECEIPT.ownerAccount);
    expect(receipt.body.decoded.selected.tokenId).toBe(RECEIPT.agentToken);
    expect(receipt.settlement.transactionHash).toBe(RECEIPT.settlementTx);
    expect(receipt.settlement.network).toBe('eip155:84532');
  });

  it('shows the amount in the token units: 1000 of a 6 decimal token is 0.001 USDC', () => {
    expect(Number(RECEIPT.amountRaw) / 10 ** 6).toBe(0.001);
    expect(RECEIPT.amountDisplay).toBe('0.001 USDC');
    expect(read('README.md')).toContain('two real payments of 0.001 USDC');
  });

  it('links to the settlement transaction that the evidence README records, and to a real file', () => {
    expect(SETTLEMENT_URL).toBe(`https://sepolia.basescan.org/tx/${RECEIPT.settlementTx}`);
    expect(read('evidence/README.md')).toContain(`](${SETTLEMENT_URL})`);
    expect(existsSync(join(repoRoot, RECEIPT_SOURCE))).toBe(true);
    expect(RECEIPT_SOURCE_URL).toBe(`${GITHUB_URL}/blob/main/${RECEIPT_SOURCE}`);
  });
});

describe('the numbers', () => {
  const byValue = (value: string) => FACTS.find((fact) => fact.value === value);

  it('141 receipts: the evidence test replays exactly this many', () => {
    expect(byValue('141')).toBeDefined();
    expect(read('packages/core/test/evidence.test.ts')).toContain('const EXPECTED_RECEIPTS = 141;');
  });

  it('47 recorded transactions: 16 on Base Sepolia and 31 on Concordium testnet, none on mainnet', () => {
    expect(byValue('47')?.label).toContain('16 on Base Sepolia, 31 on Concordium testnet');
    const readme = read('evidence/README.md');
    const rows = (network: string) =>
      readme.split('\n').filter((l) => l.startsWith('| 20') && l.includes(`| ${network} |`));
    expect(rows('Base Sepolia')).toHaveLength(16);
    expect(rows('Concordium testnet')).toHaveLength(31);
    expect(rows('Concordium mainnet')).toHaveLength(0);
    expect(16 + 31).toBe(47);
  });

  it('2,924 tests: the last full run recorded, 0 failing, 7 skipped', () => {
    expect(byValue('2,924')).toBeDefined();
    const row = read('evidence/test-runs/summary.md')
      .split('\n')
      .filter((l) => l.includes('full suite'))
      .map((l) => l.split('|').map((c) => c.trim()))
      .reverse()[0];
    // columns: date, part, name, tests, passed, failed, skipped, files
    expect(row?.slice(4, 8)).toEqual(['2924', '2917', '0', '7']);
  });

  it('67 numbered invariants in the threat model', () => {
    expect(byValue('67')).toBeDefined();
    const numbers = read('spec/threat-model.md')
      .split('\n')
      .map((l) => /^(\d+)\. \*\*/.exec(l)?.[1])
      .filter((n): n is string => n !== undefined)
      .map(Number);
    expect(numbers).toHaveLength(67);
    expect(numbers[0]).toBe(1);
    expect(Math.max(...numbers)).toBe(67);
  });

  it('every fact names a source file that exists', () => {
    for (const fact of FACTS) {
      const path = fact.source.split(' and ')[0]?.split(',')[0]?.trim() ?? '';
      expect(existsSync(join(repoRoot, path)), `${fact.source}`).toBe(true);
    }
  });
});

describe('claims in the copy follow the repository', () => {
  const readme = read('README.md');
  const threat = read('spec/threat-model.md');

  it('the limits quoted in the FAQ are in the threat model or the README', () => {
    expect(threat).toContain('A stolen key is accepted as the agent until its owner revokes the agent.');
    expect(threat).toContain('Revocation shows on the next read of a finalized block.');
    expect(readme).toContain('This is traceability plus evidence, not enforcement.');
    expect(readme).toContain('The testnet identity is self-asserted.');
    expect(readme).toContain('checks no document');
    expect(threat).toContain('An attestation is not a verified human.');
    expect(readme).toContain('It is not proof that a payment settled.');
    expect(threat).toContain(
      'Permit2 and smart contract wallet signatures (ERC-1271, ERC-6492) are refused as unsupported.',
    );
    expect(threat).toContain('The receipt store never rotates.');
    expect(readme).toContain('Mainnet is read only');
    expect(threat).toContain('A replay shows that a receipt is consistent with the registries it names');
  });

  it('the capability claims match the README', () => {
    expect(CAPABILITIES).toHaveLength(8);
    expect(readme).toContain('Six tools'); // MCP
    expect(readme).toContain('It holds no key, signs nothing, sends no transaction');
    expect(readme).toContain('The sender pays no fee');
    expect(readme).toContain('RFC 8785');
    expect(readme).toContain('append-only sidecar');
    expect(readme).toContain('ERC-8004');
    expect(threat).toContain('Only the account a proof names can submit it');
  });

  it('there are five steps and the FAQ has between six and eight questions', () => {
    expect(STEPS.map((s) => s.title)).toEqual(['Bind', 'Pay', 'Resolve', 'Revoke', 'Replay']);
    expect(FAQ.length).toBeGreaterThanOrEqual(6);
    expect(FAQ.length).toBeLessThanOrEqual(8);
  });

  it('the links and names the brief fixes', () => {
    expect(GITHUB_URL).toBe('https://github.com/midasbal/Allegedly-Autonomous');
    expect(NAV.map((n) => n.label)).toEqual(['How it works', 'Capabilities', 'Evidence', 'Docs', 'GitHub']);
    expect(BUILT_ON).toEqual(['Concordium', 'CIS-8', 'CIS-8004', 'x402', 'Base', 'ERC-8004', 'MCP']);
  });
});

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === '.next' || name === 'dist') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

describe('hygiene of the web app', () => {
  const files = walk(webRoot).filter((p) => /\.(tsx?|css|json|mjs|svg|md)$/.test(p));

  it('has no em dash anywhere in its sources', () => {
    const emDash = String.fromCharCode(0x2014);
    const hits = files.filter((p) => readFileSync(p, 'utf8').includes(emDash));
    expect(hits).toEqual([]);
  });

  it('pins every dependency exactly (no range)', () => {
    const pkg = JSON.parse(readFileSync(join(webRoot, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
      expect(version, name).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  it('does not import the core packages (the landing page builds on its own)', () => {
    const pkg = JSON.parse(readFileSync(join(webRoot, 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies).filter((n) => n.startsWith('@allegedly-autonomous/'))).toEqual([]);
    const sources = files.filter((p) => p.includes('/src/') && /\.tsx?$/.test(p));
    const offenders = sources.filter((p) => /@allegedly-autonomous\//.test(readFileSync(p, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('every font file named in the font modules exists in node_modules', () => {
    for (const module of ['src/app/fonts.ts', 'src/app/brand/alternatives.ts']) {
      const text = readFileSync(join(webRoot, module), 'utf8');
      const paths = [...text.matchAll(/path: '([^']+)'/g)].map((m) => m[1] ?? '');
      expect(paths.length).toBeGreaterThan(0);
      for (const p of paths) expect(existsSync(resolve(webRoot, module, '..', p)), p).toBe(true);
    }
  });

  it('uses no gradient anywhere in its styles or components', () => {
    const hits = files
      .filter((p) => /\.(css|tsx?)$/.test(p) && !p.includes('/test/'))
      .filter((p) => /gradient\(/i.test(readFileSync(p, 'utf8')));
    expect(hits).toEqual([]);
  });
});
