import { BASE_SEPOLIA } from './config';
import { AppError, toAppError } from './errors';

// MetaMask, through the standard EIP-1193 provider (window.ethereum). The agent key is the MetaMask account.

export interface Eip1193 {
  isMetaMask?: boolean;
  providers?: Eip1193[];
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
  on?(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
}

declare global {
  interface Window {
    ethereum?: Eip1193;
  }
}

/** MetaMask if there are several wallets in the page; else whatever provides window.ethereum. Null when there is none. */
export function findMetaMask(win: Window = window): Eip1193 | null {
  const injected = win.ethereum;
  if (injected === undefined) return null;
  if (Array.isArray(injected.providers))
    return injected.providers.find((p) => p.isMetaMask === true) ?? injected.providers[0] ?? null;
  return injected;
}

export interface MetaMaskConnection {
  provider: Eip1193;
  address: `0x${string}`;
  chainId: number;
}

const toChainId = (value: unknown): number =>
  typeof value === 'string' ? Number.parseInt(value, 16) : Number.NaN;

export async function connectMetaMask(win: Window = window): Promise<MetaMaskConnection> {
  const provider = findMetaMask(win);
  if (provider === null) throw new AppError('metamask_missing');
  let accounts: unknown;
  try {
    accounts = await provider.request({ method: 'eth_requestAccounts' });
  } catch (error) {
    throw toAppError(error, 'metamask_no_account');
  }
  const first = Array.isArray(accounts) ? accounts[0] : undefined;
  if (typeof first !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(first))
    throw new AppError('metamask_no_account');
  const chainId = toChainId(await provider.request({ method: 'eth_chainId' }));
  return { provider, address: first as `0x${string}`, chainId };
}

/** Switches MetaMask to Base Sepolia, adding the network first if MetaMask does not know it (error 4902). */
export async function ensureBaseSepolia(provider: Eip1193): Promise<void> {
  try {
    await provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: BASE_SEPOLIA.chainIdHex }],
    });
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code !== 4902 && code !== -32603) throw toAppError(error, 'metamask_wrong_network');
    try {
      await provider.request({
        method: 'wallet_addEthereumChain',
        params: [
          {
            chainId: BASE_SEPOLIA.chainIdHex,
            chainName: BASE_SEPOLIA.name,
            nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
            rpcUrls: [BASE_SEPOLIA.rpc],
            blockExplorerUrls: [BASE_SEPOLIA.explorer],
          },
        ],
      });
    } catch (addError) {
      throw toAppError(addError, 'metamask_wrong_network');
    }
  }
  const after = toChainId(await provider.request({ method: 'eth_chainId' }));
  if (after !== BASE_SEPOLIA.chainId) throw new AppError('metamask_wrong_network');
}

/** EIP-191 personal_sign over raw bytes: the same signature kind the binding proof uses (the CLI's `evm.signMessage({raw})`). */
export async function personalSign(provider: Eip1193, address: string, bytes: Uint8Array): Promise<string> {
  const hex = `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
  try {
    const signature = await provider.request({ method: 'personal_sign', params: [hex, address] });
    if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{130}$/.test(signature))
      throw new AppError('signature_malformed');
    return signature;
  } catch (error) {
    throw toAppError(error, 'signature_malformed');
  }
}

export function onMetaMaskChange(provider: Eip1193, listener: () => void): () => void {
  provider.on?.('accountsChanged', listener);
  provider.on?.('chainChanged', listener);
  return () => {
    provider.removeListener?.('accountsChanged', listener);
    provider.removeListener?.('chainChanged', listener);
  };
}
