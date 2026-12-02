// LIVE, opt-in: set AA_LIVE_TESTS=1. Binds a brand new throwaway agent key to a brand new throwaway Concordium account on
// the live testnet, through the real `allegedly bind` commands, and submits the proof with the demo operator code. It
// spends testnet CCD only (the faucet funds the new account; the registry call costs a little of it). Run it with
// `pnpm test:live:bind`. Calls to the node are paced.
//
// Required environment (paths and a number, never keys):
//   AA_CONCORDIUM_SEED_FILE       the wallet seed the throwaway account is derived from
//   AA_CONCORDIUM_IDENTITY_FILE   the identity object the credential is made from
//   AA_LIVE_BIND_CRED             a credential number not used before under that seed and identity. Every run needs a new one.
// Optional: AA_LIVE_BIND_TRANSCRIPT, a file to write what the commands printed to.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { EXIT, nodeContext, run } from '@allegedly-autonomous/cli';
import { createOps } from '../src/ops.js';
import { createThrowawayAccount, type ThrowawayAccount } from '../src/ops-account.js';

const live = process.env['AA_LIVE_TESTS'] === '1';
const need = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Runs the real CLI, in this process, with the real file system and the real testnet reader. */
async function cli(args: string[]): Promise<{ code: number; out: string; err: string }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(args, {
    ...nodeContext(),
    stdout: (t) => void out.push(t),
    stderr: (t) => void err.push(t),
  });
  return { code, out: out.join(''), err: err.join('') };
}

describe.skipIf(!live)(
  'live: a throwaway agent key is bound to a throwaway Concordium account, from request to status',
  () => {
    let dir: string;
    let account: ThrowawayAccount;
    const agentKey = generatePrivateKey();
    const agent = privateKeyToAccount(agentKey);
    beforeAll(() => void (dir = mkdtempSync(join(tmpdir(), 'allegedly-bind-live-'))));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it('creates the throwaway account, then request, sign, verify, submit, and status shows the key bound', async () => {
      const transcript: string[] = [];
      const note = (title: string, text: string) => transcript.push(`--- ${title}\n${text.trimEnd()}`);

      const keyFile = join(dir, 'agent.key');
      writeFileSync(keyFile, `${agentKey}\n`, { mode: 0o600 });
      note('throwaway agent', `EVM address ${agent.address}`);

      account = await createThrowawayAccount({
        seedFile: need('AA_CONCORDIUM_SEED_FILE'),
        identityFile: need('AA_CONCORDIUM_IDENTITY_FILE'),
        cred: Number(need('AA_LIVE_BIND_CRED')),
      });
      note(
        'throwaway Concordium account',
        `${account.address} (credential ${account.cred}), credential tx ${account.credentialTransaction}`,
      );

      const requestFile = join(dir, 'request.json');
      const proofFile = join(dir, 'proof.json');
      const request = await cli([
        'bind',
        'request',
        '--account',
        account.address,
        '--label',
        'live test',
        '--out',
        requestFile,
      ]);
      expect(request.code).toBe(EXIT.ok);
      note('allegedly bind request', readFileSync(requestFile, 'utf8'));

      const sign = await cli([
        'bind',
        'sign',
        requestFile,
        '--key-file',
        keyFile,
        '--out',
        proofFile,
        '--yes',
      ]);
      expect(sign.code).toBe(EXIT.ok);
      note('allegedly bind sign', sign.out + sign.err);
      expect(sign.out + sign.err).not.toContain(agentKey.slice(2));

      await sleep(1500);
      const before = await cli(['bind', 'verify', proofFile, '--account', account.address, '--chain']);
      expect(before.code).toBe(EXIT.ok);
      expect(before.out).toMatch(/WARN\s+chain\.binding\s+the key is not bound/);
      note('allegedly bind verify --chain (before submitting)', before.out);

      const ops = createOps({
        seedFile: need('AA_CONCORDIUM_SEED_FILE'),
        ownerAccount: account.address,
        ownerCred: account.cred,
      });
      const submitted = await ops.submitProof(JSON.parse(readFileSync(proofFile, 'utf8')));
      note(
        'submitted by the owner (ops submit-proof)',
        `transaction ${submitted.transaction}, finalized in block ${submitted.block}, ${submitted.submitToFinalizedMs} ms`,
      );
      expect(submitted.boundKeyAddress).toBe(agent.address);

      // the reader's finalized view trails the node's by a moment, so status is polled until it shows the binding
      let status = { code: 1, out: '', err: '' };
      const polled: number[] = [];
      for (let i = 0; i < 20; i++) {
        await sleep(1500);
        const started = Date.now();
        status = await cli(['bind', 'status', '--key-file', keyFile]);
        polled.push(Date.now() - started);
        if (status.out.includes(`Active, owned by ${account.address}`)) break;
      }
      note(`allegedly bind status --key-file (poll ${polled.length}, every 1.5 s)`, status.out);
      expect(status.code).toBe(EXIT.ok);
      expect(status.out).toContain(`Active, owned by ${account.address}`);
      expect(status.out).toContain(agent.address);

      await sleep(1500);
      const after = await cli(['bind', 'verify', proofFile, '--account', account.address, '--chain']);
      note('allegedly bind verify --chain (after submitting)', after.out);
      expect(after.code).toBe(EXIT.ok);
      expect(after.out).toMatch(
        /PASS\s+chain\.binding\s+the key is bound and Active under the named account/,
      );

      // what the commands printed, for a report (addresses and transaction hashes only; no key is in it)
      const transcriptFile = process.env['AA_LIVE_BIND_TRANSCRIPT'];
      if (transcriptFile) writeFileSync(transcriptFile, `${transcript.join('\n\n')}\n`);
    }, 600_000);
  },
);
