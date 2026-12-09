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

  // The numbers of the evidence card are not typed in lib/facts.ts: they come from the docs facts snapshot, and each is checked
  // here against the file it is a count of. A new recorded test run or a new receipt changes them when the snapshot is regenerated.
  it('the receipts: the evidence test replays exactly as many as the card says', () => {
    const expected = /const EXPECTED_RECEIPTS = (\d+);/.exec(
      read('packages/core/test/evidence.test.ts'),
    )?.[1];
    expect(expected).toBeDefined();
    expect(byValue(Number(expected).toLocaleString('en-US'))?.label).toContain('receipts in evidence/');
    expect(FACTS[0]?.value).toBe(Number(expected).toLocaleString('en-US'));
  });

  it('the recorded transactions: as many on Base Sepolia and on Concordium testnet as the evidence README has rows, none on mainnet', () => {
    const readme = read('evidence/README.md');
    const rows = (network: string) =>
      readme.split('\n').filter((l) => l.startsWith('| 20') && l.includes(`| ${network} |`));
    const base = rows('Base Sepolia').length;
    const ccd = rows('Concordium testnet').length;
    expect(rows('Concordium mainnet')).toHaveLength(0);
    expect(FACTS[1]?.value).toBe((base + ccd).toLocaleString('en-US'));
    expect(FACTS[1]?.label).toContain(`${base} on Base Sepolia, ${ccd} on Concordium testnet`);
  });

  it('the tests: the last full run recorded in summary.md, with its failing and skipped counts', () => {
    const row = read('evidence/test-runs/summary.md')
      .split('\n')
      .filter((l) => l.includes('full suite'))
      .map((l) => l.split('|').map((c) => c.trim()))
      .reverse()[0];
    // columns: date, part, name, tests, passed, failed, skipped, files
    const [total, passed, failed, skipped] = (row?.slice(4, 8) ?? []).map(Number);
    expect(total).toBeGreaterThan(3000);
    expect((passed ?? 0) + (skipped ?? 0) + (failed ?? 0)).toBe(total);
    expect(FACTS[2]?.value).toBe((total ?? 0).toLocaleString('en-US'));
    expect(FACTS[2]?.label).toContain(`${failed} failing, ${skipped} skipped`);
    // and the landing page's source has no hand-typed count
    expect(read('apps/web/src/lib/facts.ts')).not.toMatch(/value: '[\d,]+'/);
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
    // the header carries the three sections; Docs and GitHub are in the footer (checked in round2.test.ts)
    expect(NAV.map((n) => n.label)).toEqual(['How it works', 'Capabilities', 'Evidence']);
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
      // the repository's own packages are linked from the workspace; everything else is an exact version
      if (name.startsWith('@allegedly-autonomous/')) expect(version, name).toBe('workspace:*');
      else expect(version, name).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });

  // The landing page does not load the SDKs: only the app routes (and their libraries) may import the repository's packages, the
  // Concordium SDK, viem and the x402 client. Everything else under src is the landing's, and is checked here.
  const APP_PATHS = [
    '/src/app/app/',
    '/src/app/api/',
    '/src/lib/app/',
    '/src/components/app/',
    '/src/lib/forward.ts',
  ];
  const isAppFile = (p: string) => APP_PATHS.some((a) => p.includes(a));
  const HEAVY = /(?:from|import\(|require\()\s*['"](?:@allegedly-autonomous\/|@concordium\/|viem|@x402\/)/;

  it('the landing page does not import the SDKs, the core packages, viem or x402', () => {
    const landing = files.filter((p) => p.includes('/src/') && /\.tsx?$/.test(p) && !isAppFile(p));
    expect(landing.length).toBeGreaterThan(20);
    const offenders = landing.filter((p) => HEAVY.test(readFileSync(p, 'utf8')));
    expect(offenders).toEqual([]);
  });

  // the docs use the verifier's own pieces on purpose; what they import statically is SDK-free, and the SDK stack comes only through import()
  const isDocsFile = (p: string) => /\/src\/(?:components|lib|app)\/docs\//.test(p);

  it('the docs import the app’s pieces, but never the SDK stack at the top of a file: that comes only through import()', () => {
    const docs = files.filter((p) => isDocsFile(p) && /\.tsx?$/.test(p));
    expect(docs.length).toBeGreaterThan(15);
    for (const p of docs) {
      const text = readFileSync(p, 'utf8');
      expect(
        /^import .* from ['"](?:@allegedly-autonomous\/|@concordium\/|viem|@x402\/)/m.test(text),
        p,
      ).toBe(false);
      // the app libraries a docs file imports statically are the SDK-free ones
      for (const m of text.matchAll(/^import .* from ['"]@\/lib\/app\/([a-z-]+)['"]/gm))
        expect(
          ['refusals', 'check-notes', 'case-model', 'receipt-fields', 'errors', 'api', 'config', 'journey'],
          `${p} imports lib/app/${m[1]} at the top`,
        ).toContain(m[1]);
    }
  });

  it('the landing does not import the app libraries either, so nothing reaches the SDKs through them', () => {
    const landing = files.filter(
      (p) => p.includes('/src/') && /\.tsx?$/.test(p) && !isAppFile(p) && !isDocsFile(p),
    );
    const offenders = landing.filter((p) =>
      /['"]@\/(?:lib\/app|components\/app)\//.test(readFileSync(p, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });

  it('the app routes do use the packages, and load them only when a button needs them (dynamic imports in the components)', () => {
    const app = files.filter((p) => isAppFile(p) && /\.tsx?$/.test(p) && p.includes('/src/components/app/'));
    expect(app.length).toBeGreaterThan(2);
    for (const p of app) {
      const text = readFileSync(p, 'utf8');
      // a component imports the SDK stack only through import(), never at the top of the file
      expect(
        /^import .* from ['"](?:@allegedly-autonomous\/|@concordium\/|viem|@x402\/)/m.test(text),
        p,
      ).toBe(false);
    }
  });

  it('every font file named in the font modules exists in node_modules', () => {
    for (const module of ['src/app/fonts.ts']) {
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
