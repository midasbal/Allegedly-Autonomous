// Test support for the property-based tests (fast-check). Nothing here is product code.
//
// Every property runs with one fixed seed, which each file prints, so a failure is reproducible with
// AA_FUZZ_SEED=<seed>. The default mode is bounded: the whole fuzz and differential suite is meant to finish well under
// two minutes. AA_FUZZ_LONG=1 runs twenty times as many cases for a longer soak; do not use it in a normal run.
import type { Parameters as FcParameters } from 'fast-check';

export const FUZZ_SEED = Number(process.env['AA_FUZZ_SEED'] ?? '20261203');
export const FUZZ_LONG = process.env['AA_FUZZ_LONG'] === '1';

/** Parameters for fc.assert: the fixed seed, and `runs` cases (twenty times as many in the long mode). */
export const fuzz = (runs: number): FcParameters<unknown> => ({
  seed: FUZZ_SEED,
  numRuns: FUZZ_LONG ? runs * 20 : runs,
});

/** Prints the seed and the mode once, at the top of a fuzz file's output. */
export const announce = (file: string): void =>
  console.log(`[fuzz] ${file}: seed ${FUZZ_SEED}, mode ${FUZZ_LONG ? 'long (20x runs)' : 'default'}`);
