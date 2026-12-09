import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PAYMENT, RECEIPT, RECEIPT_SOURCE } from '../src/lib/facts';
import { MRZ_LENGTH, mrzCharValue, mrzCheckDigit, receiptMrz } from '../src/lib/mrz';
import {
  FAQ,
  FOOTER_COLUMNS,
  FOOTER_LEGAL,
  FOOTER_TAGLINE,
  GITHUB_URL,
  REPO_FILE_BASE,
  REPO_TREE_BASE,
} from '../src/lib/site';

const webRoot = fileURLToPath(new URL('..', import.meta.url));
const repoRoot = resolve(webRoot, '../..');
const read = (path: string) => readFileSync(join(repoRoot, path), 'utf8');
const readWeb = (path: string) => readFileSync(join(webRoot, path), 'utf8');

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const receipt = JSON.parse(read(RECEIPT_SOURCE)) as {
  id: string;
  body: Json & {
    payment: { accepted: Record<string, string>; authorization: Record<string, string>; signature: string };
  };
  recorderSignature: string;
};

// RFC 8785 for the shapes in a receipt (strings, integers, arrays, objects): sorted keys, no whitespace
function canonical(value: Json): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k] as Json)}`).join(',')}}`;
}

describe('Exhibit A: the payment as it arrives', () => {
  it('uses the values of the real payment in the receipt file', () => {
    const { accepted, authorization, signature } = receipt.body.payment;
    expect(PAYMENT.network).toBe(accepted.network);
    expect(PAYMENT.asset).toBe(accepted.asset);
    expect(PAYMENT.amount).toBe(accepted.amount);
    expect(PAYMENT.payTo).toBe(accepted.payTo);
    expect(PAYMENT.from).toBe(authorization.from);
    expect(PAYMENT.payTo).toBe(authorization.to);
    expect(PAYMENT.amount).toBe(authorization.value);
    expect(signature.startsWith(PAYMENT.signatureHead)).toBe(true);
    expect(signature.endsWith(PAYMENT.signatureTail)).toBe(true);
    expect(accepted.scheme ?? 'exact').toBe(PAYMENT.scheme);
  });
});

describe('Exhibit D: the receipt as a document', () => {
  it('the recorder signature the card mentions is in the file, from the recorder named on the card', () => {
    expect(receipt.recorderSignature).toMatch(/^0x[0-9a-f]{130}$/);
    expect((receipt.body as { recorder: { address: string } }).recorder.address).toBe(RECEIPT.recorder);
  });

  it('the id the card says is the SHA-256 of its body really is', () => {
    const id = createHash('sha256').update(canonical(receipt.body)).digest('hex');
    expect(id).toBe(receipt.id);
    expect(receipt.id).toBe(RECEIPT.id);
  });

  it('the settlement the card names is in the file', () => {
    expect(
      (receipt as unknown as { settlement: { transactionHash: string } }).settlement.transactionHash,
    ).toBe(RECEIPT.settlementTx);
  });

  it('the receipt file link goes to the file on GitHub and the file exists', () => {
    const evidence = readWeb('src/components/Evidence.tsx');
    expect(evidence).toContain('RECEIPT_SOURCE_URL');
    expect(existsSync(join(repoRoot, RECEIPT_SOURCE))).toBe(true);
  });
});

describe('the machine-readable line', () => {
  it('checks digits by the ICAO 9303 rule (the specification example 520727 gives 3)', () => {
    expect(mrzCheckDigit('520727')).toBe(3);
    expect(mrzCheckDigit('<<<<<<')).toBe(0);
    expect(mrzCharValue('A')).toBe(10);
    expect(mrzCharValue('Z')).toBe(35);
  });

  it('is two lines of 44 characters from the receipt fields, with correct check digits', () => {
    const [l1, l2] = receiptMrz();
    expect(l1).toHaveLength(MRZ_LENGTH);
    expect(l2).toHaveLength(MRZ_LENGTH);
    expect(l1 + l2).toMatch(/^[A-Z0-9<]+$/);
    expect(l1.startsWith('R<BASESEPOLIA<<ACCOUNTABLE<')).toBe(true);
    const id = receipt.id.slice(0, 12).toUpperCase();
    const fields = [id, '51592523', '0001000', RECEIPT.payerAddress.slice(2, 10).toUpperCase()];
    expect(fields[1]).toBe(RECEIPT.blockHeight);
    expect(RECEIPT.amountRaw.padStart(7, '0')).toBe('0001000');
    let at = 0;
    for (const field of fields) {
      expect(l2.slice(at, at + field.length)).toBe(field);
      expect(l2.charAt(at + field.length)).toBe(String(mrzCheckDigit(field)));
      at += field.length + 1;
    }
  });
});

// ---- the accent theme ----

const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255)) as [
    number,
    number,
    number,
  ];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

const tokens = readWeb('src/styles/tokens.css');
const varsOf = (block: string) =>
  Object.fromEntries(
    [...block.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{6})/g)].map((m) => [
      m[1] ?? '',
      (m[2] ?? '').toLowerCase(),
    ]),
  );
const root = varsOf(tokens.slice(tokens.indexOf(':root {')));
const accentVars = (_name: string) => root;
const ACCENTS = ['yellow'] as const;

describe('the accent', () => {
  it('is yellow only: no other accent in the tokens, no switcher, no /brand page, no accent script', () => {
    expect(tokens).not.toContain('data-accent');
    expect(existsSync(join(webRoot, 'src/app/brand'))).toBe(false);
    expect(existsSync(join(webRoot, 'src/components/AccentSwitcher.tsx'))).toBe(false);
    expect(existsSync(join(webRoot, 'src/lib/accent.ts'))).toBe(false);
    const layout = readWeb('src/app/layout.tsx');
    expect(layout).not.toMatch(/accent|ACCENT|dangerouslySetInnerHTML/);
    for (const css of ['base', 'header', 'hero', 'how', 'sections', 'footer', 'app', 'docs'])
      expect(readWeb(`src/styles/${css}.css`), css).not.toContain('data-accent');
  });

  it('yellow is the colour of the brief (about #E8B931)', () => {
    expect(root['accent']).toBe('#e8b931');
  });

  for (const name of ACCENTS) {
    it(`${name}: text and controls pass WCAG AA on ink and on the panel`, () => {
      const v = accentVars(name);
      const ink = v['ink'] ?? '';
      const panel = v['panel'] ?? '';
      // a button: the label colour on the accent fill
      expect(ratio(v['on-accent'] ?? '', v['accent'] ?? ''), 'label on fill').toBeGreaterThanOrEqual(4.5);
      // the accent as text on a dark surface
      expect(ratio(v['accent-text'] ?? '', ink), 'text on ink').toBeGreaterThanOrEqual(4.5);
      expect(ratio(v['accent-text'] ?? '', panel), 'text on panel').toBeGreaterThanOrEqual(4.5);
      // the fill as a mark or a border on ink needs 3:1
      expect(ratio(v['accent'] ?? '', ink), 'fill on ink').toBeGreaterThanOrEqual(3);
    });
  }

  it('the semantic colours pass on ink and on the panel, and are not the accent', () => {
    const ink = root['ink'] ?? '';
    const panel = root['panel'] ?? '';
    for (const name of ['verdict', 'refused']) {
      expect(ratio(root[name] ?? '', ink), name).toBeGreaterThanOrEqual(4.5);
      expect(ratio(root[name] ?? '', panel), name).toBeGreaterThanOrEqual(4.5);
    }
    for (const name of ACCENTS) {
      const v = accentVars(name);
      expect(v['accent']).not.toBe(root['verdict']);
      expect(v['accent']).not.toBe(root['refused']);
    }
  });

  it('refused is used only for refusals: the diagram revoke marks and the app', () => {
    const files = ['src/styles/how.css', 'src/styles/app.css'];
    const others = ['base.css', 'header.css', 'hero.css', 'sections.css', 'footer.css'].map((f) =>
      readWeb(`src/styles/${f}`),
    );
    for (const css of others) expect(css).not.toContain('--refused');
    expect(files.some((f) => readWeb(f).includes('--refused'))).toBe(true);
    expect(readWeb('src/components/hero/HeroField.tsx')).not.toContain('--refused');
  });

  it('nothing refers to the old stamp red any more', () => {
    for (const f of [
      'src/styles/base.css',
      'src/styles/how.css',
      'src/styles/sections.css',
      'src/styles/hero.css',
      'src/components/hero/HeroField.tsx',
    ]) {
      expect(readWeb(f)).not.toContain('--stamp');
    }
  });
});

describe('Exhibit E: the FAQ keeps the threat model facts', () => {
  const answer = (start: string) => FAQ.find((f) => f.q.startsWith(start))?.a ?? '';
  const threat = read('spec/threat-model.md');
  const readme = read('README.md');

  it('keeps the eight questions', () => {
    expect(FAQ).toHaveLength(8);
  });

  it('each answer still states the fact the threat model states', () => {
    expect(answer('Can it stop a stolen key')).toMatch(/^No/);
    expect(answer('Can it stop a stolen key')).toContain('until its owner revokes the agent');
    expect(answer('Can it stop a stolen key')).toContain('next read of a finalized block');
    expect(threat).toContain('A stolen key is accepted as the agent until its owner revokes the agent.');
    expect(answer('So the owner')).toContain('made-up attributes');
    expect(answer('So the owner')).toContain('checks no document');
    expect(answer('So the owner')).toContain('not a verified human');
    expect(answer('What does')).toContain('does not show that those are the right registries');
    expect(threat).toContain('not that those registries are the right ones');
    expect(answer('Does a receipt')).toMatch(/^No/);
    expect(answer('Does a receipt')).toContain('same authorization');
    expect(readme).toContain('It is not proof that a payment settled.');
    expect(answer('Can it unmask')).toContain('traceability plus evidence, not enforcement');
    expect(answer('Can it unmask')).toContain(
      'cannot unmask the owner, freeze funds or stop a payment by itself',
    );
    expect(readme).toContain('It cannot unmask the owner, freeze funds or stop a payment by itself.');
    expect(answer('What is stored')).toContain('never rotates');
    expect(threat).toContain('The receipt store never rotates');
    expect(answer('What is stored')).toContain('never the attributes');
    expect(answer('Which payments')).toContain(
      'Permit2 and smart contract wallet signatures are refused as unsupported',
    );
    expect(answer('Does it run on mainnet')).toContain('this project sends no mainnet transactions');
    expect(answer('Does it run on mainnet')).toContain('binding on mainnet is refused');
    expect(answer('Does it run on mainnet')).toContain('Concordium testnet and Base Sepolia');
  });
});

describe('the belt (built on)', () => {
  it('MCP is there because packages/mcp is our server on the official SDK', () => {
    const pkg = JSON.parse(read('packages/mcp/package.json')) as { dependencies: Record<string, string> };
    expect(Object.keys(pkg.dependencies)).toContain('@modelcontextprotocol/sdk');
  });

  it('is a belt and not a section: no eyebrow, no letter, the partnership label inside it', () => {
    const belt = readWeb('src/components/BuiltOn.tsx');
    expect(belt).not.toContain('Eyebrow');
    expect(belt).not.toMatch(/Exhibit [A-Z]\b/);
    expect(belt).toContain('No partnership is claimed.');
    expect(belt).not.toContain('builton__note');
    const css = readWeb('src/styles/sections.css');
    expect(css).toContain('.belt:hover .belt__track');
    expect(css).toContain('.belt:focus-within .belt__track');
    expect(css).toContain('animation-play-state: paused');
  });

  it('the exhibits are lettered A to E in page order, with no gap where the belt was', () => {
    const page = readWeb('src/app/page.tsx');
    const order = ['Hero', 'Problem', 'HowItWorks', 'Capabilities', 'Evidence', 'BuiltOn', 'Faq', 'EnterApp'];
    const at = order.map((name) => page.indexOf(`<${name} />`));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    const letters: [string, string][] = [
      ['Problem', 'Exhibit A'],
      ['how/HowItWorks', 'Exhibit B'],
      ['Capabilities', 'Exhibit C'],
      ['Evidence', 'Exhibit D'],
      ['Faq', 'Exhibit E'],
    ];
    for (const [file, letter] of letters)
      expect(readWeb(`src/components/${file}.tsx`), file).toContain(`tag="${letter}"`);
    expect(readWeb('src/components/Faq.tsx')).not.toContain('Exhibit F');
    expect(readWeb('src/styles/sections.css')).not.toContain('Exhibit F');
  });
});

describe('the footer', () => {
  it('has the tagline, the exact small print and the four columns of the brief', () => {
    expect(FOOTER_TAGLINE).toBe('Autonomy, with a paper trail.');
    expect(FOOTER_LEGAL).toBe(
      '2026 ALLEGEDLY AUTONOMOUS, MIT LICENCE, TESTNET PROTOTYPE BUILT FOR THE CONCORDIUM TRUSTED AGENTS HACKATHON (DEC 2026), NOT FINANCIAL ADVICE',
    );
    expect(FOOTER_COLUMNS.map((c) => c.title)).toEqual(['PRODUCT', 'LEARN', 'BUILD', 'NETWORKS']);
    expect(FOOTER_COLUMNS.map((c) => c.links.map((l) => l.label))).toEqual([
      ['Enter app', 'Verify a receipt', 'How it works', 'Evidence'],
      ['Docs', 'FAQ', 'What you are trusting', 'Limits'],
      ['GitHub', 'Threat model', 'Spec and vectors', 'MCP server', 'CLI'],
      ['Concordium testnet', 'Base Sepolia', 'Concordium mainnet read only'],
    ]);
    const networks = FOOTER_COLUMNS[3]?.links ?? [];
    expect(networks.every((l) => l.network !== undefined)).toBe(true);
  });

  it('every link goes to something real: a route, a section anchor, or a path that exists in the repository', () => {
    const page = readWeb('src/components/Evidence.tsx') + readWeb('src/components/how/HowItWorks.tsx');
    const routes = new Set(['/app', '/app/verify', '/docs']);
    for (const link of FOOTER_COLUMNS.flatMap((c) => c.links)) {
      if (link.href.startsWith('/#')) {
        const id = link.href.slice(2);
        const sources = ['Evidence', 'Faq'].map((n) => readWeb(`src/components/${n}.tsx`)).join('') + page;
        expect(sources, link.href).toContain(`id="${id}"`);
      } else if (link.href.startsWith('/')) {
        expect(routes.has(link.href), link.href).toBe(true);
      } else if (link.href === GITHUB_URL) {
        expect(link.external).toBe(true);
      } else {
        const rest = link.href.startsWith(REPO_FILE_BASE)
          ? link.href.slice(REPO_FILE_BASE.length)
          : link.href.slice(REPO_TREE_BASE.length);
        const path = rest.split('#')[0]?.replace(/^\//, '') ?? '';
        expect(existsSync(join(repoRoot, path)), `${link.label}: ${path}`).toBe(true);
        const anchor = rest.split('#')[1];
        if (anchor) {
          // the anchor is the GitHub slug of a heading in that file
          const slugs = read(path)
            .split('\n')
            .filter((l) => /^#{1,6} /.test(l))
            .map((l) =>
              l
                .replace(/^#+\s+/, '')
                .toLowerCase()
                .replace(/[^a-z0-9 \-]/g, '')
                .replace(/ /g, '-'),
            );
          expect(slugs, `${link.label}: #${anchor}`).toContain(anchor);
        }
      }
    }
  });
});

describe('motion respects reduced motion', () => {
  it('every stylesheet with an animation has a prefers-reduced-motion rule, and the canvas draws one still frame', () => {
    // base.css cuts every animation and transition to its final state; how.css and sections.css add their own cases
    expect(readWeb('src/styles/base.css')).toContain('animation-duration: 0.001ms !important');
    for (const f of ['how.css', 'sections.css', 'base.css']) {
      expect(readWeb(`src/styles/${f}`)).toContain('prefers-reduced-motion');
    }
    const hero = readWeb('src/components/hero/HeroField.tsx');
    expect(hero).toContain('prefers-reduced-motion: reduce');
    expect(hero).toContain('Math.min(window.devicePixelRatio || 1');
    expect(readWeb('src/components/BackToTop.tsx')).toContain("behavior: reduced ? 'auto' : 'smooth'");
  });
});
