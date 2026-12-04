// F4: the EVM chain a network defaults to is one constant in core, and the MCP server, the link check and the CLI read it from there.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CONFIGURED_NETWORK_NAMES, DEFAULT_EVM_CHAIN, NETWORK_CONFIGS } from '../src/index.js';

const packages = resolve(fileURLToPath(new URL('../..', import.meta.url)));

describe('the default EVM chain', () => {
  it('has one entry for every configured network, and names the Base Sepolia chain for testnet', () => {
    expect(Object.keys(DEFAULT_EVM_CHAIN).sort()).toEqual([...CONFIGURED_NETWORK_NAMES].sort());
    expect(DEFAULT_EVM_CHAIN.testnet).toBe('84532');
    for (const name of CONFIGURED_NETWORK_NAMES) expect(NETWORK_CONFIGS[name]).toBeDefined();
  });

  it('is defined in networks.ts only: no other source of core, mcp or cli has its own copy of the default', () => {
    const sources = [
      ['core', 'src'],
      ['mcp', 'src'],
      ['cli', 'src'],
      ['cli', 'src/commands'],
    ].flatMap(([pkg, dir]) =>
      readdirSync(resolve(packages, pkg!, dir!))
        .filter((f) => f.endsWith('.ts'))
        .map((f) => resolve(packages, pkg!, dir!, f)),
    );
    const assigning: string[] = [];
    for (const file of sources) {
      const text = readFileSync(file, 'utf8');
      // a default written as a literal chain id, as an assignment or a fallback, rather than read from the constant
      if (/(chainId|chain-id|defaultChain|DEFAULT_CHAIN\w*)['"]?\s*(:|=|\?\?|\|\|)\s*['"]\d+['"]/.test(text))
        assigning.push(file);
    }
    expect(assigning.map((f) => f.slice(packages.length))).toEqual([]);
    for (const file of [
      'mcp/src/tools.ts',
      'core/src/link.ts',
      'cli/src/commands/bind.ts',
      'cli/src/commands/key.ts',
    ])
      expect(readFileSync(resolve(packages, file), 'utf8'), file).toContain('DEFAULT_EVM_CHAIN');
  });
});
