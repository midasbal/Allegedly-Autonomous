import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadRecorder } from '@allegedly-autonomous/gate';
import { SECRET_VARIABLES, readPublicConfig } from '../src/public/config.js';
import { jsonLogger } from '../src/log.js';
import { loadCcdKey, loadEvmKey, loadToken, scrubSecrets } from '../src/public/secrets.js';

// The secrets come from environment variables, and each has a file form. A missing variable stops the start; a malformed value
// stops it with an error that says what is wrong and never contains the value; the values leave the environment once read.
const EVM = `0x${'1a'.repeat(32)}`;
const CCD = '2b'.repeat(32);
const TOKEN = 'proxy-secret-0123456789abcdef';
const dir = mkdtempSync(join(tmpdir(), 'keyfiles-'));
const file = (name: string, text: string): string => {
  const path = join(dir, name);
  writeFileSync(path, text, { mode: 0o600 });
  return path;
};

const names = { value: 'AA_FACILITATOR_KEY', file: 'AA_FACILITATOR_KEY_FILE', label: 'facilitator key' };

describe('loading a key from a variable or a file', () => {
  it('reads each kind of secret from its value variable', async () => {
    expect(await loadEvmKey({ AA_FACILITATOR_KEY: EVM }, names)).toBe(EVM);
    expect(
      await loadCcdKey(
        { AA_CCD_SPONSOR_KEY: CCD },
        { value: 'AA_CCD_SPONSOR_KEY', file: 'AA_CCD_SPONSOR_KEY_FILE', label: 'sponsor key' },
      ),
    ).toBe(CCD);
    expect(
      await loadToken(
        { AA_PROXY_SECRET: TOKEN },
        { value: 'AA_PROXY_SECRET', file: 'AA_PROXY_SECRET_FILE', label: 'proxy secret' },
      ),
    ).toBe(TOKEN);
  });

  it('reads the file form, for a machine with key files', async () => {
    expect(await loadEvmKey({ AA_FACILITATOR_KEY_FILE: file('f.key', `${EVM}\n`) }, names)).toBe(EVM);
    expect(
      await loadCcdKey(
        { AA_CCD_SPONSOR_KEY_FILE: file('s.key', `${CCD}\n`) },
        { value: 'AA_CCD_SPONSOR_KEY', file: 'AA_CCD_SPONSOR_KEY_FILE', label: 'sponsor key' },
      ),
    ).toBe(CCD);
  });

  it('a missing variable stops the start, naming both ways to set it', async () => {
    await expect(loadEvmKey({}, names)).rejects.toThrow(
      'set AA_FACILITATOR_KEY (the facilitator key) or AA_FACILITATOR_KEY_FILE',
    );
    await expect(loadEvmKey({ AA_FACILITATOR_KEY: '' }, names)).rejects.toThrow('set AA_FACILITATOR_KEY');
  });

  it('both forms at once stop the start: it is not guessed which one is meant', async () => {
    await expect(
      loadEvmKey({ AA_FACILITATOR_KEY: EVM, AA_FACILITATOR_KEY_FILE: '/x' }, names),
    ).rejects.toThrow('set only one of AA_FACILITATOR_KEY and AA_FACILITATOR_KEY_FILE');
  });

  it('a file that cannot be read, or holds the wrong thing, says so without its content', async () => {
    await expect(loadEvmKey({ AA_FACILITATOR_KEY_FILE: join(dir, 'absent') }, names)).rejects.toThrow(
      'cannot be read',
    );
    const marker = 'SUPER-SECRET-MARKER-DO-NOT-LEAK';
    const bad = file('bad.key', `${marker}\n`);
    const error = await loadEvmKey({ AA_FACILITATOR_KEY_FILE: bad }, names).catch((e: Error) => e);
    expect((error as Error).message).toContain('must hold one 0x-prefixed 32-byte hex key');
    expect((error as Error).message).not.toContain(marker);
  });
});

describe('a value is never in an error, a log line or the configuration', () => {
  const MARKER = 'LEAKME0123456789abcdefLEAKME0123456789abcdef0123456789';

  it('a malformed value of any secret is described by its shape, never echoed, not even a prefix', async () => {
    const attempts: Promise<unknown>[] = [
      loadEvmKey({ AA_FACILITATOR_KEY: MARKER }, names),
      loadEvmKey({ AA_FACILITATOR_KEY: `0x${MARKER}` }, names),
      loadCcdKey(
        { AA_CCD_SPONSOR_KEY: MARKER },
        { value: 'AA_CCD_SPONSOR_KEY', file: 'AA_CCD_SPONSOR_KEY_FILE', label: 'sponsor key' },
      ),
      loadToken(
        { AA_PROXY_SECRET: `${MARKER} with spaces` },
        { value: 'AA_PROXY_SECRET', file: 'AA_PROXY_SECRET_FILE', label: 'proxy secret' },
      ),
      loadToken(
        { AA_PROXY_SECRET: 'short' },
        { value: 'AA_PROXY_SECRET', file: 'AA_PROXY_SECRET_FILE', label: 'proxy secret' },
      ),
      loadRecorder({ AA_RECORDER_KEY: MARKER }),
      loadRecorder({ AA_RECORDER_KEY: `0x${'z'.repeat(64)}` }),
    ];
    for (const attempt of attempts) {
      const error = await attempt.then(
        () => undefined,
        (e: Error) => e,
      );
      expect(error, 'it must fail').toBeInstanceOf(Error);
      expect((error as Error).message).not.toContain(MARKER.slice(0, 6));
      expect((error as Error).message).not.toContain('zzzz');
      expect((error as Error).message).not.toContain('short');
    }
  });

  it('the recorder key comes from AA_RECORDER_KEY or its file, never both, never neither', async () => {
    const fromValue = await loadRecorder({ AA_RECORDER_KEY: EVM });
    const fromFile = await loadRecorder({ AA_RECORDER_KEY_FILE: file('r.key', `${EVM}\n`) });
    expect(fromValue.address).toBe(fromFile.address);
    await expect(loadRecorder({ AA_RECORDER_KEY: EVM, AA_RECORDER_KEY_FILE: '/x' })).rejects.toThrow(
      'set only one',
    );
    await expect(loadRecorder({})).rejects.toThrow('set AA_RECORDER_KEY');
  });

  it('the values are removed from the environment once read', () => {
    const env: Record<string, string | undefined> = {
      AA_PROXY_SECRET: TOKEN,
      AA_FACILITATOR_KEY: EVM,
      AA_RECORDER_KEY: EVM,
      AA_CCD_SPONSOR_KEY: CCD,
      AA_DATA_DIR: '/data',
    };
    scrubSecrets(env, SECRET_VARIABLES);
    expect(Object.keys(env)).toEqual(['AA_DATA_DIR']);
    expect(JSON.stringify(env)).not.toContain(EVM);
  });

  it('the configuration object has no secret in it, and holds names and numbers only', () => {
    const env = {
      AA_DATA_DIR: '/data',
      AA_SELLER_PAY_TO: `0x${'ab'.repeat(20)}`,
      AA_CCD_SPONSOR_ADDRESS: '3XsqC5iqrX8fNJ4arWQBrxuQNmVQyUGoTRbisgiyKrobUB32A2',
      AA_PROXY_SECRET: TOKEN,
      AA_FACILITATOR_KEY: EVM,
      AA_RECORDER_KEY: EVM,
      AA_CCD_SPONSOR_KEY: CCD,
    };
    const text = JSON.stringify(readPublicConfig(env), (_k, v: unknown) =>
      typeof v === 'bigint' ? v.toString() : v,
    );
    for (const secret of [TOKEN, EVM, CCD]) expect(text).not.toContain(secret);
  });

  it('the logger takes scalar fields only, so a secret cannot ride along as an object', () => {
    const lines: string[] = [];
    const log = jsonLogger(
      (line) => void lines.push(line),
      () => 0,
    );
    log('info', 'start', { port: 8080, ok: true, name: 'x', nested: { key: EVM } as never });
    expect(lines.join('\n')).not.toContain(EVM);
  });

  it('a missing variable that the service needs stops the start (a configuration without the volume, the payee or the sponsor)', () => {
    const base = {
      AA_DATA_DIR: '/data',
      AA_SELLER_PAY_TO: `0x${'ab'.repeat(20)}`,
      AA_CCD_SPONSOR_ADDRESS: '3XsqC5iqrX8fNJ4arWQBrxuQNmVQyUGoTRbisgiyKrobUB32A2',
    };
    expect(() => readPublicConfig(base)).not.toThrow();
    expect(() => readPublicConfig({ ...base, AA_DATA_DIR: undefined })).toThrow('AA_DATA_DIR');
    expect(() => readPublicConfig({ ...base, AA_DATA_DIR: 'relative/path' })).toThrow('absolute');
    expect(() => readPublicConfig({ ...base, AA_SELLER_PAY_TO: undefined })).toThrow('AA_SELLER_PAY_TO');
    expect(() => readPublicConfig({ ...base, AA_CCD_SPONSOR_ADDRESS: 'x' })).toThrow(
      'AA_CCD_SPONSOR_ADDRESS',
    );
    expect(() => readPublicConfig({ ...base, AA_SPONSOR_PER_ACCOUNT_PER_DAY: '0' })).toThrow(
      'AA_SPONSOR_PER_ACCOUNT_PER_DAY',
    );
    expect(() => readPublicConfig({ ...base, AA_EVM_RPC_URL: 'http://insecure.example' })).toThrow('https');
  });

  it('every limit has a safe default and can be set by variable', () => {
    const base = {
      AA_DATA_DIR: '/data',
      AA_SELLER_PAY_TO: `0x${'ab'.repeat(20)}`,
      AA_CCD_SPONSOR_ADDRESS: '3XsqC5iqrX8fNJ4arWQBrxuQNmVQyUGoTRbisgiyKrobUB32A2',
    };
    const defaults = readPublicConfig(base);
    expect(defaults.paymentMaxAmount).toBe(1000n);
    expect(defaults.limits.sponsoredPerDay).toEqual({ account: 6, client: 12, global: 90 });
    const set = readPublicConfig({
      ...base,
      AA_SPONSOR_GLOBAL_PER_DAY: '7',
      AA_PAYMENT_MAX_AMOUNT: '2000',
      PORT: '3000',
    });
    expect(set.limits.sponsoredPerDay.global).toBe(7);
    expect(set.paymentMaxAmount).toBe(2000n);
    expect(set.port).toBe(3000);
  });
});
