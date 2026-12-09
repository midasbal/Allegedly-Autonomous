import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { describe, expect, it } from 'vitest';
import { AppError, toAppError } from '../src/lib/app/errors';
import { ensureSitePermission, personalSign, type Eip1193 } from '../src/lib/app/metamask';
import { KNOWN_REASONS, messageFor } from '../src/lib/app/refusals';
import { noticeKind } from '../src/lib/app/case-model';

// MetaMask grants a site access per account and per network. This stand-in has that rule: personal_sign fails with 4100 until the
// site has been permitted, and how it can be permitted is configurable (a connection request, an explicit permission request,
// or never). The page's own code is the real one.
const account = privateKeyToAccount(generatePrivateKey());
const OTHER = '0x' + '2'.repeat(40);

const err = (code: number, message: string) => Object.assign(new Error(message), { code });

function metamask(
  options: {
    permitted?: boolean;
    grantedBy?: 'eth_requestAccounts' | 'wallet_requestPermissions' | 'never';
    declineRequests?: boolean;
    badSignature?: boolean;
    signError?: unknown;
  } = {},
) {
  let permitted = options.permitted ?? false;
  const calls: string[] = [];
  const grantedBy = options.grantedBy ?? 'eth_requestAccounts';
  const provider: Eip1193 = {
    request: async ({ method, params }) => {
      calls.push(method);
      if (method === 'eth_accounts') return permitted ? [account.address] : [];
      if (method === 'eth_requestAccounts' || method === 'wallet_requestPermissions') {
        if (options.declineRequests) throw err(4001, 'User rejected the request.');
        if (grantedBy === method) permitted = true;
        return method === 'eth_requestAccounts'
          ? permitted
            ? [account.address]
            : []
          : [{ parentCapability: 'eth_accounts' }];
      }
      if (method === 'personal_sign') {
        if (options.signError !== undefined) throw options.signError;
        if (!permitted)
          throw err(4100, 'The requested account and/or method has not been authorized by the user.');
        if (options.badSignature) return '0x1234';
        const hex = (params?.[0] as string).slice(2);
        const raw = new Uint8Array(hex.match(/../g)?.map((b) => Number.parseInt(b, 16)) ?? []);
        return account.signMessage({ message: { raw } });
      }
      throw new Error(`unexpected ${method}`);
    },
  };
  return { provider, calls };
}

const bytes = new TextEncoder().encode('binding proof');

describe('a site without permission on the new network (4100)', () => {
  it('asks MetaMask for the permission once, and signs on the second try', async () => {
    const m = metamask({ permitted: false, grantedBy: 'eth_requestAccounts' });
    const signature = await personalSign(m.provider, account.address, bytes);
    expect(signature).toMatch(/^0x[0-9a-f]{130}$/);
    expect(m.calls).toEqual([
      'personal_sign',
      'eth_accounts',
      'eth_requestAccounts',
      'eth_accounts',
      'personal_sign',
    ]);
  });

  it('falls back to an explicit permission request when a connection request does not grant it', async () => {
    const m = metamask({ permitted: false, grantedBy: 'wallet_requestPermissions' });
    await personalSign(m.provider, account.address, bytes);
    expect(m.calls).toContain('wallet_requestPermissions');
    expect(m.calls.filter((c) => c === 'personal_sign')).toHaveLength(2);
  });

  it('does not retry more than once: a site that stays unpermitted gets its own message, never "signature not in the expected form"', async () => {
    const m = metamask({ permitted: false, grantedBy: 'never' });
    const error = await personalSign(m.provider, account.address, bytes).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AppError);
    expect((error as AppError).reason).toBe('metamask_unauthorized');
    expect(m.calls.filter((c) => c === 'personal_sign')).toHaveLength(1);
  });

  it('a second 4100 after the permission was granted is still reported as a permission problem', async () => {
    const provider: Eip1193 = {
      request: async ({ method }) => {
        if (method === 'personal_sign')
          throw err(4100, 'The requested account and/or method has not been authorized by the user.');
        if (method === 'eth_accounts') return [account.address];
        return [];
      },
    };
    await expect(personalSign(provider, account.address, bytes)).rejects.toMatchObject({
      reason: 'metamask_unauthorized',
    });
  });

  it('a visitor who declines the permission is "you declined", not a failure', async () => {
    const m = metamask({ permitted: false, declineRequests: true });
    await expect(personalSign(m.provider, account.address, bytes)).rejects.toMatchObject({
      reason: 'user_rejected',
    });
  });

  it('an already permitted site signs at once, with no permission request', async () => {
    const m = metamask({ permitted: true });
    await personalSign(m.provider, account.address, bytes);
    expect(m.calls).toEqual(['personal_sign']);
  });
});

describe('what a wallet error is called', () => {
  it('maps 4100 to its own reason, wherever it is thrown (also by the payment client)', () => {
    expect(toAppError(err(4100, 'not authorized'), 'backend_unreachable').reason).toBe(
      'metamask_unauthorized',
    );
  });

  it('never calls a wallet error a malformed signature: only an answer that is not a signature is', async () => {
    const failing = metamask({ permitted: true, signError: err(-32603, 'Internal JSON-RPC error.') });
    const error = (await personalSign(failing.provider, account.address, bytes).catch(
      (e: unknown) => e,
    )) as AppError;
    expect(error.reason).toBe('metamask_request_failed');
    expect(error.detail).toBe('Internal JSON-RPC error.');
    const odd = metamask({ permitted: true, badSignature: true });
    await expect(personalSign(odd.provider, account.address, bytes)).rejects.toMatchObject({
      reason: 'signature_malformed',
    });
    const declined = metamask({ permitted: true, signError: err(4001, 'User rejected the request.') });
    await expect(personalSign(declined.provider, account.address, bytes)).rejects.toMatchObject({
      reason: 'user_rejected',
    });
  });
});

describe('ensureSitePermission', () => {
  it('does nothing when the account is already permitted (no prompt)', async () => {
    const m = metamask({ permitted: true });
    await ensureSitePermission(m.provider, account.address);
    expect(m.calls).toEqual(['eth_accounts']);
  });

  it('compares addresses without regard to case, and does not mistake another account for this one', async () => {
    const provider: Eip1193 = { request: async () => [account.address.toUpperCase().replace('0X', '0x')] };
    await ensureSitePermission(provider, account.address.toLowerCase());
    const other: Eip1193 = { request: async () => [OTHER] };
    await expect(ensureSitePermission(other, account.address)).rejects.toMatchObject({
      reason: 'metamask_unauthorized',
    });
  });

  it('asks the least first: the accounts, then a connection, then a permission', async () => {
    const m = metamask({ permitted: false, grantedBy: 'wallet_requestPermissions' });
    await ensureSitePermission(m.provider, account.address);
    expect(m.calls).toEqual([
      'eth_accounts',
      'eth_requestAccounts',
      'eth_accounts',
      'wallet_requestPermissions',
      'eth_accounts',
    ]);
  });
});

describe('the messages', () => {
  it('tell the visitor what to do in MetaMask, and are warnings, not refusals', () => {
    expect(KNOWN_REASONS).toContain('metamask_unauthorized');
    expect(KNOWN_REASONS).toContain('metamask_request_failed');
    expect(KNOWN_REASONS).toContain('wallet_sign_failed');
    const m = messageFor('metamask_unauthorized');
    expect(m.title).toMatch(/permission/);
    expect(m.next).toMatch(/disconnect/i);
    expect(m.next).toMatch(/connect again/i);
    for (const code of ['metamask_unauthorized', 'metamask_request_failed', 'wallet_sign_failed'])
      expect(noticeKind(code)).toBe('warning');
    expect(messageFor('metamask_unauthorized').title).not.toBe(messageFor('signature_malformed').title);
  });
});
