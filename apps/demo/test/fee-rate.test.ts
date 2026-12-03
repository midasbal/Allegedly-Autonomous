import { describe, expect, it } from 'vitest';
import { BASE_COST_ENERGY, MAX_EXECUTION_ENERGY, worstCaseFeeMicroCcd } from '@allegedly-autonomous/core';
import { createWorstCaseFee } from '../src/fee-rate.js';

// The facilitator's worst-case reservation per settlement: derived from the energy cap and the price of energy, kept for a
// while, and never a number typed in.
const RATE = { numerator: '8960', denominator: '1' };

describe('the worst-case fee the sponsor reserves', () => {
  it('is the derived worst case for the kind of asset: CCD, or any token', async () => {
    const fee = createWorstCaseFee({ energyRate: async () => RATE });
    expect(await fee('CCD')).toBe(worstCaseFeeMicroCcd('ccd', RATE));
    expect(await fee('EUDemo')).toBe(worstCaseFeeMicroCcd('plt', RATE));
    expect(await fee('EUDemo')).toBeGreaterThan(await fee('CCD'));
    // 1,300 energy for a CCD transfer and 1,500 for a token one, at 8,960 microCCD per energy and a quarter of margin
    expect(BASE_COST_ENERGY + MAX_EXECUTION_ENERGY.ccd).toBe(1300);
    expect(await fee('CCD')).toBe(14_560_000n);
    expect(await fee('EUDemo')).toBe(16_800_000n);
  });

  it('follows the price of energy once the cached price has expired, and not before', async () => {
    let now = 0;
    let price = '8960';
    let reads = 0;
    const fee = createWorstCaseFee(
      {
        energyRate: async () => {
          reads += 1;
          return { numerator: price, denominator: '1' };
        },
      },
      { ttlMs: 1000, now: () => now },
    );
    const before = await fee('CCD');
    price = '17920';
    now = 500;
    expect(await fee('CCD')).toBe(before);
    expect(reads).toBe(1);
    now = 1501;
    expect(await fee('CCD')).toBe(before * 2n);
    expect(reads).toBe(2);
  });

  it('rejects when the price cannot be read, so the facilitator can submit nothing', async () => {
    await expect(createWorstCaseFee({})('CCD')).rejects.toThrow();
    const failing = createWorstCaseFee({
      energyRate: async () => {
        throw new Error('node down');
      },
    });
    await expect(failing('CCD')).rejects.toThrow('node down');
  });
});
