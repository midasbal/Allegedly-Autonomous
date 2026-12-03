import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// The gate and hardening suites run twice. "gate-bare" accepts only the legacy eip155 namespace over the frozen recorded
// cases. "gate-default" accepts the default two namespaces (eip155:84532, then eip155) over the same cases merged with
// the reads of eip155:84532 recorded at the same historical blocks. See packages/gate/test/support.ts.
const gateSuites = ['packages/gate/test/gate.test.ts', 'packages/gate/test/hardening.test.ts'];

export default defineConfig({
  resolve: {
    alias: {
      // the Node-only entry point, before the package name that is its prefix
      '@allegedly-autonomous/core/node': src('./packages/core/src/node.ts'),
      '@allegedly-autonomous/core': src('./packages/core/src/index.ts'),
      '@allegedly-autonomous/gate': src('./packages/gate/src/index.ts'),
      '@allegedly-autonomous/binding': src('./packages/binding/src/index.ts'),
      '@allegedly-autonomous/cli': src('./packages/cli/src/index.ts'),
    },
  },
  test: {
    testTimeout: 60_000,
    projects: [
      {
        extends: true,
        test: {
          name: 'main',
          include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
          exclude: ['**/node_modules/**', ...gateSuites],
        },
      },
      {
        extends: true,
        test: { name: 'gate-bare', include: gateSuites, env: { AA_GATE_NAMESPACES: 'bare' } },
      },
      {
        extends: true,
        test: { name: 'gate-default', include: gateSuites, env: { AA_GATE_NAMESPACES: 'default' } },
      },
    ],
  },
});
