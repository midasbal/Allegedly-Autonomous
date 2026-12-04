import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { BREAKERS, run, type Setup } from '../support/link-world.js';
import { announce, fuzz } from '../support/fuzz.js';

announce('link.fuzz.test.ts');

// The link check holds for exactly one setup. Break it in any combination of the ways it can break, and it must say it does not hold;
// and whatever combination is asked, the check must finish and never throw.
const merge = (parts: Setup[]): Setup =>
  parts.reduce<Setup>((all, part) => ({ ...all, ...part, agent: { ...all.agent, ...part.agent } }), {});

describe('the link check, fuzzed', () => {
  it('property: any non-empty combination of breakages is never reported as linked', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.uniqueArray(fc.integer({ min: 0, max: BREAKERS.length - 1 }), { minLength: 1, maxLength: 5 }),
        async (indexes) => {
          const { report } = await run(merge(indexes.map((i) => BREAKERS[i]![1])));
          expect(report.ok, indexes.map((i) => BREAKERS[i]![0]).join(' + ')).toBe(false);
          expect(report.checks.some((c) => c.result === 'fail')).toBe(true);
        },
      ),
      fuzz(120),
    );
  });

  it('property: the unbroken setup is linked, however often it is asked', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constant(null), async () => {
        const { report } = await run();
        expect(report.ok).toBe(true);
      }),
      fuzz(10),
    );
  });

  it('property: a wallet that is any address but the key address never links', async () => {
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ minLength: 20, maxLength: 20 }), async (bytes) => {
        const wallet = `0x${Buffer.from(bytes).toString('hex')}` as `0x${string}`;
        const { report } = await run({
          erc: { owner: wallet, uri: 'https://card.example/agent.json', wallet },
        });
        const key = report.cis.key!.address!.toLowerCase();
        expect(report.ok).toBe(wallet.toLowerCase() === key);
      }),
      fuzz(150),
    );
  });
});
