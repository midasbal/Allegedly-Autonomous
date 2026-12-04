import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Card evidence comes from an off-chain fetch: it cannot be reproduced from the chain, so it must never decide a payment. This
// is a structural check, made on the source: no file that decides, records or replays a payment verdict imports the card
// module or the Node fetcher, directly. If one ever does, this test says so.
const root = resolve(__dirname, '../..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');
const importsOf = (source: string): string[] =>
  [...source.matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map((m) => m[1]!);
const CARD = /(^|\/)(card|node)(\.js)?$|\/node$/;

describe('card evidence is never an input to a payment verdict', () => {
  const decisionFiles = [
    'core/src/decide-v2.ts',
    'core/src/decide.ts',
    'core/src/resolver-v2.ts',
    'core/src/resolver.ts',
    'core/src/replay-v2.ts',
    'core/src/replay.ts',
    'core/src/receipt.ts',
    'core/src/receipt-validate.ts',
    'core/src/mandate.ts',
    'core/src/policy.ts',
    'core/src/payment.ts',
    'gate/src/gate.ts',
    'gate/src/pins.ts',
    'gate/src/store.ts',
  ];

  it.each(decisionFiles)('%s does not import the card module or the Node fetcher', (file) => {
    let source: string;
    try {
      source = read(file);
    } catch {
      return; // a file that does not exist cannot import anything
    }
    expect(
      importsOf(source).filter(
        (spec) => CARD.test(spec) || spec.includes('/card') || spec.endsWith('/core/node'),
      ),
    ).toEqual([]);
  });

  it('the receipt body types have no card evidence in them', () => {
    const types = read('core/src/types-v2.ts');
    expect(types).not.toContain('CardEvidence');
    expect(types).not.toContain('servedSha256');
    expect(types).not.toContain('agent-card-evidence');
  });

  it('nothing under the core sources outside the card module itself, its Node fetcher and the index reaches the card evidence', () => {
    const files = readdirSync(resolve(root, 'core/src')).filter((f) => f.endsWith('.ts'));
    const users = files.filter(
      (f) =>
        /from '\.\/card\.js'/.test(read(`core/src/${f}`)) ||
        /from '\.\/node\.js'/.test(read(`core/src/${f}`)),
    );
    // card.ts is imported by the entry point (a re-export), by the fetcher (its types) and by the link check (Stage 5), which is
    // itself off the payment path (next test), and by nothing else
    expect(users.sort()).toEqual(['index.ts', 'link.ts', 'node.ts']);
  });

  it('the link check, the one other reader of card evidence, is imported by nothing on the payment path', () => {
    const files = readdirSync(resolve(root, 'core/src')).filter((f) => f.endsWith('.ts'));
    const importers = files.filter((f) => /from '\.\/link(-evm)?\.js'/.test(read(`core/src/${f}`)));
    // the entry point re-exports it, and link-evm.ts (the EVM reader it is given) takes its type; no resolver, replay, decision or
    // receipt file uses it
    expect(importers.sort()).toEqual(['index.ts', 'link-evm.ts']);
  });

  it('the evidence record says what it is, in the data itself: not reproducible, and a notice that says it is not a verdict input', () => {
    const card = read('core/src/card.ts');
    expect(card).toContain('reproducible: false');
    expect(card).toContain('never an input to a payment verdict');
  });
});
