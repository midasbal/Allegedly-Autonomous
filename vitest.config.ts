import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@allegedly-autonomous/core': src('./packages/core/src/index.ts'),
      '@allegedly-autonomous/gate': src('./packages/gate/src/index.ts'),
      '@allegedly-autonomous/binding': src('./packages/binding/src/index.ts'),
      '@allegedly-autonomous/cli': src('./packages/cli/src/index.ts'),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    testTimeout: 60_000,
  },
});
