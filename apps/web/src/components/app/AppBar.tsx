'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { BASE_SEPOLIA } from '@/lib/app/config';
import { Wordmark } from '../Wordmark';
import { useCase } from './case-context';
import { NetworkSwitch } from './NetworkSwitch';

const short = (value: string, head = 6, tail = 4) =>
  value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;

type ChipState = 'off' | 'ok' | 'warn';

function WalletChip({
  role,
  state,
  value,
  full,
  note,
}: {
  role: string;
  state: ChipState;
  value: string;
  full?: string;
  note: string;
}) {
  return (
    <p className="wchip" data-state={state} title={full}>
      <span className="wchip__dot" aria-hidden="true" />
      <span className="wchip__role mono">{role}</span>
      <span className="wchip__value mono">{value}</span>
      <span className="visually-hidden">
        {role}: {full ?? value}, {note}
      </span>
    </p>
  );
}

/**
 * The app's one bar: the wordmark, the two tabs, the two wallets and the network. It is a sticky band with an opaque
 * background and a hairline under it, so the page scrolls under a solid surface: nothing shows through and nothing overlaps.
 */
export function AppBar() {
  const pathname = usePathname();
  const { ccd, evm } = useCase();
  const onVerify = pathname.startsWith('/app/verify');
  const evmWrong = evm !== null && evm.chainId !== BASE_SEPOLIA.chainId;

  return (
    <div className="ab">
      <div className="ab__capsule">
        <Link href="/" className="ab__brand" aria-label="Allegedly Autonomous, home">
          <Wordmark variant={1} />
        </Link>

        <nav className="ab__tabs" aria-label="App">
          <Link href="/app" className="ab__tab" aria-current={onVerify ? undefined : 'page'}>
            Case file
          </Link>
          <Link href="/app/verify" className="ab__tab" aria-current={onVerify ? 'page' : undefined}>
            Verify
          </Link>
        </nav>

        <div className="ab__status">
          <div className="ab__chips">
            <WalletChip
              role="Owner"
              state={ccd === null ? 'off' : 'ok'}
              value={ccd === null ? 'not connected' : short(ccd.account, 5, 4)}
              full={ccd?.account}
              note={ccd === null ? 'not connected' : 'connected on Concordium testnet'}
            />
            <WalletChip
              role="Agent"
              state={evm === null ? 'off' : evmWrong ? 'warn' : 'ok'}
              value={evm === null ? 'not connected' : short(evm.address, 5, 4)}
              full={evm?.address}
              note={
                evm === null
                  ? 'not connected'
                  : evmWrong
                    ? 'on the wrong network'
                    : 'connected on Base Sepolia'
              }
            />
          </div>
          <NetworkSwitch />
        </div>
      </div>
    </div>
  );
}
