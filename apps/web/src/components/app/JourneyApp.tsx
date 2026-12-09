'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { BASE_SEPOLIA, CIRCLE_FAUCET, baseTxUrl } from '@/lib/app/config';
import { AppError, toAppError } from '@/lib/app/errors';
import {
  STEPS,
  clearJourney,
  doneSteps,
  emptyJourney,
  loadJourney,
  saveJourney,
  type CheckLine,
  type Journey,
  type StepId,
  type StepStatus,
} from '@/lib/app/journey';
import { STAGE_TEXT, type Stage } from '@/lib/app/tx';
import type { ConcordiumConnection } from '@/lib/app/concordium-wallet';
import type { MetaMaskConnection } from '@/lib/app/metamask';
import { messageFor } from '@/lib/app/refusals';
import { Checks, ErrorNote, Fact, Progress, StepCard, TxLine } from './parts';
import { ReceiptView } from './ReceiptView';

// The case file: eight steps, one at a time, each a real action with a real result. Nothing here is faked: the wallets are the
// visitor's own, the transactions are on Concordium and Base Sepolia, the receipts are the seller's, and the replay is made in this
// browser against a Concordium node. The SDKs are loaded only when a button needs them.

const short = (value: string, head = 6, tail = 4) =>
  value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

interface Busy {
  step: StepId;
  text: string;
  since: number;
}

type Errors = Partial<Record<StepId, AppError>>;

export function JourneyApp() {
  const [journey, setJourney] = useState<Journey>(emptyJourney);
  const [loaded, setLoaded] = useState(false);
  const [ccd, setCcd] = useState<ConcordiumConnection | null>(null);
  const [evm, setEvm] = useState<MetaMaskConnection | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [errors, setErrors] = useState<Errors>({});
  const [now, setNow] = useState(() => Date.now());
  const [service, setService] = useState<{
    ok: boolean;
    error?: AppError;
    exhausted?: boolean;
    remaining?: number;
  } | null>(null);
  const journeyRef = useRef(journey);
  journeyRef.current = journey;

  // resume, then save every change
  useEffect(() => {
    setJourney(loadJourney());
    setLoaded(true);
  }, []);
  useEffect(() => {
    if (loaded) saveJourney(journey);
  }, [journey, loaded]);
  // an honest clock for waits
  useEffect(() => {
    if (busy === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  // is the service there, and has it budget left
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { callApi } = await import('@/lib/app/api');
        const info = (
          await callApi<{ budget: { exhausted: boolean; remainingCount: number } }>('GET', 'sponsor/info')
        ).body;
        if (!cancelled)
          setService({ ok: true, exhausted: info.budget.exhausted, remaining: info.budget.remainingCount });
      } catch (error) {
        if (!cancelled) setService({ ok: false, error: toAppError(error, 'backend_unreachable') });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const update = useCallback((patch: Partial<Journey>) => setJourney((j) => ({ ...j, ...patch })), []);
  const stage = useCallback(
    (step: StepId, text: string) => setBusy((b) => (b !== null && b.step === step ? { ...b, text } : b)),
    [],
  );

  const run = useCallback(async (step: StepId, first: string, work: () => Promise<void>) => {
    setBusy({ step, text: first, since: Date.now() });
    setErrors((e) => ({ ...e, [step]: undefined }));
    try {
      await work();
    } catch (error) {
      setErrors((e) => ({ ...e, [step]: toAppError(error, 'page_error') }));
    } finally {
      setBusy(null);
    }
  }, []);

  const connected = ccd !== null && evm !== null && evm.chainId === BASE_SEPOLIA.chainId;
  const done = doneSteps(journey, connected);
  const status = (id: StepId): StepStatus => {
    if (errors[id] !== undefined && !done[id]) return 'refused';
    if (id === 'payee' && journey.payee !== undefined && !done.payee) return 'refused';
    if (id === 'refusal' && journey.refusal !== undefined) return 'refused';
    if (done[id]) return 'done';
    const first = STEPS.find((s) => !done[s.id]);
    return busy?.step === id || first?.id === id ? 'active' : 'todo';
  };
  const activeId = STEPS.find((s) => !done[s.id])?.id;
  const elapsed = busy === null ? 0 : Math.max(0, Math.round((now - busy.since) / 1000));
  const working = (id: StepId) => busy?.step === id;
  const anyBusy = busy !== null;
  const needs = (id: StepId): boolean =>
    STEPS.findIndex((s) => s.id === id) <= STEPS.findIndex((s) => s.id === activeId) || done[id];

  // ---- a. connect ----
  const connect = () =>
    run('connect', 'Looking for your wallets', async () => {
      const wallet = await import('@/lib/app/concordium-wallet');
      const metamask = await import('@/lib/app/metamask');
      stage('connect', 'Connecting to the Concordium Browser Wallet');
      const c = await wallet.connectConcordium();
      setCcd(c);
      stage('connect', 'Connecting to MetaMask');
      const m = await metamask.connectMetaMask();
      setEvm(m);
      if (journeyRef.current.account === undefined) update({ account: c.account });
    });

  const switchNetwork = () =>
    run('connect', 'Asking MetaMask to switch to Base Sepolia', async () => {
      const metamask = await import('@/lib/app/metamask');
      if (evm === null) throw new AppError('metamask_missing');
      await metamask.ensureBaseSepolia(evm.provider);
      setEvm({ ...evm, chainId: BASE_SEPOLIA.chainId });
    });

  const accountChanged = journey.account !== undefined && ccd !== null && journey.account !== ccd.account;

  // ---- b. the agent key ----
  const prepareAgent = () =>
    run('agent', 'Asking MetaMask to reveal the agent key’s public key', async () => {
      if (evm === null || ccd === null) throw new AppError('metamask_missing');
      const binding = await import('@/lib/app/binding');
      const { callApi } = await import('@/lib/app/api');
      const info = (
        await callApi<{ registries: { keyRegistry: { index: string; subindex: string } } }>(
          'GET',
          'sponsor/info',
        )
      ).body;
      const key = await binding.revealAgentKey(evm.provider, evm.address);
      stage('agent', 'Waiting for you to sign the binding proof in MetaMask');
      const request = binding.bindingRequestFor({
        account: ccd.account,
        key,
        keyRegistry: info.registries.keyRegistry,
      });
      const proof = await binding.signBindingProof(evm.provider, key, request);
      update({
        agent: {
          address: key.address,
          uncompressedHex: key.uncompressedHex,
          compressedHex: key.compressedHex,
        },
        proofSignatureHex: proof.signatureHex,
      });
    });

  // ---- c. register and bind ----
  const registerAgent = () =>
    run('register', 'Reading the sponsor’s terms', async () => {
      if (ccd === null || journey.agent === undefined || journey.proofSignatureHex === undefined)
        throw new AppError('concordium_no_account');
      const [{ callApi }, chain, tx, binding, wallet, core] = await Promise.all([
        import('@/lib/app/api'),
        import('@/lib/app/chain'),
        import('@/lib/app/tx'),
        import('@/lib/app/binding'),
        import('@/lib/app/concordium-wallet'),
        import('@allegedly-autonomous/core'),
      ]);
      const info = (await callApi<import('@/lib/app/api').SponsorInfo>('GET', 'sponsor/info')).body;
      const reader = chain.makeReader();
      const deps: import('@/lib/app/tx').SponsoredDeps = {
        info,
        sender: ccd.account,
        reader,
        facts: chain.nodeFacts(),
        wallet: {
          signMessage: (a, m) => wallet.signMessageAs(ccd.provider, a, m),
          sendSponsored: (a, t, s) => wallet.sendSponsored(ccd.provider, a, t, s),
        },
        onStage: (s: Stage, detail?: string) =>
          stage('register', detail && s === 'finalize' ? `${STAGE_TEXT[s]} (${detail}s)` : STAGE_TEXT[s]),
      };
      const request = binding.bindingRequestFor({
        account: ccd.account,
        key: journey.agent as never,
        keyRegistry: info.registries.keyRegistry,
      });
      const signatureHex = journey.proofSignatureHex as `0x${string}`;
      if (!(await binding.verifyBindingProof(request, journey.agent.address, signatureHex)))
        throw new AppError('signature_invalid', 'the saved proof does not match this account');

      if (journeyRef.current.bind === undefined) {
        stage('register', 'Binding the key: the first sponsored transaction');
        const result = await tx.runSponsoredCall(deps, {
          contractName: 'CIS-8',
          entrypoint: 'registerExternalKey',
          json: binding.bindParameter(request, core.hexToBytes(signatureHex.slice(2))),
        });
        update({
          bind: { hash: result.transaction, block: result.block, costMicroCcd: result.costMicroCcd },
        });
      }
      if (journeyRef.current.register === undefined) {
        stage('register', 'Registering the agent: the second sponsored transaction');
        const result = await tx.runSponsoredCall(deps, {
          contractName: 'CIS-8004',
          entrypoint: 'register',
          json: binding.registerParameter(request),
        });
        update({
          register: { hash: result.transaction, block: result.block, costMicroCcd: result.costMicroCcd },
        });
      }
      // the agent's token, read from the registry at a finalized block
      stage('register', 'Reading the agent’s token from the registry');
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const block = await reader.finalizedBlock();
        const found = await core.readAgentByExternalReferenceExt(
          reader,
          { keyRegistry: info.registries.keyRegistry, agentRegistry: info.registries.agentRegistry },
          journey.agent.compressedHex,
          block.hash,
          'eip155:84532',
        );
        if (found.record !== null) {
          update({ tokenId: found.record.tokenId });
          return;
        }
        await sleep(3000);
      }
      throw new AppError('agent_unknown', 'the registry does not show the agent yet');
    });

  // ---- d. the payee check ----
  const checkSeller = () =>
    run('payee', 'Asking the seller what it wants and who it says stands behind it', async () => {
      const [pay, chain] = await Promise.all([import('@/lib/app/pay'), import('@/lib/app/chain')]);
      const view = await pay.readPaymentRequired();
      stage('payee', 'Resolving the seller’s claim against the registries');
      const result = await pay.checkPayee(view, chain.makeReader());
      const r = result.resolution;
      update({
        payeeAccepted: undefined,
        payee: {
          advertised: result.advertised,
          why: result.advertWhy ?? null,
          accountable: r === null ? null : r.accountable,
          reason: r === null ? null : r.reason,
          owner: r?.owner ?? null,
          token: r?.token ?? null,
          payTo: view.requirement.payTo,
          amount: view.requirement.amount,
          network: view.requirement.network,
        },
      });
    });

  // ---- e. pay ----
  const payNow = () =>
    run('pay', 'Checking your USDC balance on Base Sepolia', async () => {
      if (evm === null) throw new AppError('metamask_missing');
      const pay = await import('@/lib/app/pay');
      const metamask = await import('@/lib/app/metamask');
      const balance = await pay.usdcBalance(evm.address);
      if (balance < 1000n) throw new AppError('usdc_short', `you hold ${pay.formatUsdc(balance)} USDC`);
      await metamask.ensureBaseSepolia(evm.provider);
      const outcome = await pay.pay({
        provider: evm.provider,
        address: evm.address,
        onStage: (s) => stage('pay', pay.PAY_STAGE_TEXT[s]),
      });
      if (outcome.status !== 200 || outcome.settlement === null) {
        // not accepted: the refusal is shown, with its receipt when the seller kept one
        throw new AppError(
          outcome.reason ?? 'backend_unreachable',
          outcome.receiptId ? `receipt ${outcome.receiptId.slice(0, 12)}` : undefined,
          outcome.status,
        );
      }
      let receipt: unknown;
      if (outcome.receiptId !== null) {
        stage('pay', 'Fetching the receipt the seller kept');
        receipt = await pay.fetchReceipt(outcome.receiptId).catch(() => undefined);
      }
      update({
        payment: { receiptId: outcome.receiptId, settlementTx: outcome.settlement.transaction },
        paymentReceipt: receipt,
      });
    });

  // ---- f. replay (and the replay of the refusal receipt) ----
  const replayOf = (which: 'replay' | 'refusalReplay', receipt: unknown) => () =>
    run(
      which === 'replay' ? 'replay' : 'refusal',
      'Reading each chain read the receipt recorded, again, from a Concordium node',
      async () => {
        const [rep, chain] = await Promise.all([import('@/lib/app/replay'), import('@/lib/app/chain')]);
        const report = await rep.replayReceipt(receipt, chain.makeReader());
        update({
          [which]: { receiptId: report.receiptId, ok: report.ok, checks: report.checks as CheckLine[] },
        });
      },
    );

  // ---- g. revoke ----
  const revokeAgent = () =>
    run('revoke', 'Reading the sponsor’s terms', async () => {
      if (ccd === null || journey.tokenId === undefined) throw new AppError('agent_unknown');
      const [{ callApi }, chain, tx, wallet, binding] = await Promise.all([
        import('@/lib/app/api'),
        import('@/lib/app/chain'),
        import('@/lib/app/tx'),
        import('@/lib/app/concordium-wallet'),
        import('@allegedly-autonomous/binding'),
      ]);
      const info = (await callApi<import('@/lib/app/api').SponsorInfo>('GET', 'sponsor/info')).body;
      const result = await tx.runSponsoredCall(
        {
          info,
          sender: ccd.account,
          reader: chain.makeReader(),
          facts: chain.nodeFacts(),
          wallet: {
            signMessage: (a, m) => wallet.signMessageAs(ccd.provider, a, m),
            sendSponsored: (a, t, s) => wallet.sendSponsored(ccd.provider, a, t, s),
          },
          onStage: (s: Stage, detail?: string) =>
            stage('revoke', detail && s === 'finalize' ? `${STAGE_TEXT[s]} (${detail}s)` : STAGE_TEXT[s]),
        },
        {
          contractName: 'CIS-8004',
          entrypoint: 'revoke',
          json: binding.revokeAgentParameter({ tokenId: journey.tokenId, reason: info.revoke.reason }),
          tokenId: journey.tokenId,
        },
      );
      update({
        revoke: { hash: result.transaction, block: result.block, costMicroCcd: result.costMicroCcd },
      });
    });

  // ---- h. pay again ----
  const payAgain = () =>
    run('refusal', 'Asking the seller what it wants', async () => {
      if (evm === null) throw new AppError('metamask_missing');
      const pay = await import('@/lib/app/pay');
      const outcome = await pay.pay({
        provider: evm.provider,
        address: evm.address,
        onStage: (s) => stage('refusal', pay.PAY_STAGE_TEXT[s]),
      });
      let receipt: unknown;
      if (outcome.receiptId !== null) {
        stage('refusal', 'Fetching the refusal receipt the seller kept');
        receipt = await pay.fetchReceipt(outcome.receiptId).catch(() => undefined);
      }
      update({
        refusal: {
          status: outcome.status,
          reason: outcome.status === 200 ? null : outcome.reason,
          receiptId: outcome.receiptId,
        },
        refusalReceipt: receipt,
        refusalReplay: undefined,
      });
    });

  const startOver = () => {
    if (
      !window.confirm(
        'Start over? This forgets the saved progress in this browser. Nothing on any chain changes.',
      )
    )
      return;
    clearJourney();
    setJourney(emptyJourney());
    setErrors({});
  };

  const button = (
    label: string,
    onClick: () => void,
    options: { disabled?: boolean; primary?: boolean } = {},
  ) => (
    <button
      type="button"
      className={`btn${options.primary === false ? '' : ' btn--accent'} btn--small`}
      disabled={options.disabled === true || anyBusy}
      onClick={onClick}
    >
      {label}
    </button>
  );
  const progress = (id: StepId): ReactNode =>
    working(id) && busy ? <Progress text={busy.text} seconds={elapsed} /> : null;
  const afterRevoke = journey.revoke !== undefined;
  const refusalReason = journey.refusal?.reason ?? null;

  const steps = useMemo(() => STEPS, []);
  void steps;

  return (
    <div className="case">
      {service !== null && !service.ok ? (
        <div className="banner banner--refused" role="alert">
          <strong>The service behind this app is not reachable.</strong>{' '}
          {service.error ? messageFor(service.error.reason).next : ''}
        </div>
      ) : null}
      {service?.ok && service.exhausted ? (
        <div className="banner banner--refused" role="alert">
          <strong>The sponsor has reached its limit for today.</strong> {messageFor('budget_exhausted').next}{' '}
          You can still verify receipts on the <Link href="/app/verify">verifier</Link>.
        </div>
      ) : null}

      <div className="case__bar">
        <p className="mono case__who">
          Owner: <span>{ccd ? short(ccd.account, 8, 5) : 'not connected'}</span>
          {ccd && ccd.chain === 'unknown' ? (
            <em> (this wallet version does not say which network it is on)</em>
          ) : null}
        </p>
        <p className="mono case__who">
          Agent: <span>{evm ? short(evm.address) : 'not connected'}</span>
          {evm ? (
            <em>
              {' '}
              {evm.chainId === BASE_SEPOLIA.chainId ? 'Base Sepolia' : `wrong network (${evm.chainId})`}
            </em>
          ) : null}
        </p>
        <button type="button" className="btn btn--small" onClick={startOver} disabled={anyBusy}>
          Start over
        </button>
      </div>

      {/* a */}
      <StepCard letter="a" title="Connect both wallets" status={status('connect')}>
        <p>
          The owner is your Concordium account, in the Concordium Browser Wallet. The agent key is a MetaMask
          account on Base Sepolia. The two never share a key, and no key ever leaves a wallet.
        </p>
        {progress('connect')}
        <ErrorNote error={errors.connect} />
        {accountChanged ? (
          <div className="note note--refused" role="alert">
            <p className="note__title">The saved progress belongs to another Concordium account.</p>
            <p className="note__next">
              Press Start over to begin with this account, or switch the wallet back.
            </p>
          </div>
        ) : null}
        <div className="step__actions">
          {!connected
            ? button(ccd === null || evm === null ? 'Connect wallets' : 'Reconnect', connect)
            : null}
          {ccd !== null && evm !== null && evm.chainId !== BASE_SEPOLIA.chainId
            ? button('Switch MetaMask to Base Sepolia', switchNetwork)
            : null}
        </div>
        {connected && ccd && evm ? (
          <div className="step__evidence">
            <Fact label="owner" value={ccd.account} />
            <Fact label="agent key" value={evm.address} />
          </div>
        ) : null}
      </StepCard>

      {/* b */}
      <StepCard letter="b" title="Prepare the agent key" status={status('agent')}>
        <p>
          MetaMask signs two messages with the agent key: one that only reveals its public key, and the
          binding proof, which names your Concordium account, the key registry and this chain. The page checks
          the proof itself before anything is sent.
        </p>
        {progress('agent')}
        <ErrorNote error={errors.agent} />
        {needs('agent') && !done.agent ? (
          <div className="step__actions">
            {button('Sign the binding proof', prepareAgent, { disabled: !connected })}
          </div>
        ) : null}
        {journey.agent ? (
          <div className="step__evidence">
            <Fact label="agent key" value={journey.agent.address} />
            <Fact label="public key" value={`${journey.agent.compressedHex.slice(0, 18)}…`} />
            <Fact
              label="proof"
              value={
                done.agent
                  ? 'signed by the agent key and verified in this page (CAIP-2 eip155:84532)'
                  : 'not signed'
              }
            />
          </div>
        ) : null}
      </StepCard>

      {/* c */}
      <StepCard letter="c" title="Register the agent and bind the key" status={status('register')}>
        <p>
          Two transactions on Concordium testnet, with our sponsor paying the fees: the binding of the key in
          the CIS-8 key registry, and the agent in the CIS-8004 agent registry. For each, your wallet signs a
          request, then approves the transaction.
        </p>
        {progress('register')}
        <ErrorNote error={errors.register} />
        {needs('register') && !done.register ? (
          <div className="step__actions">
            {button(journey.bind ? 'Continue registering' : 'Register and bind', registerAgent, {
              disabled: !done.agent || !connected,
            })}
          </div>
        ) : null}
        {journey.bind || journey.register ? (
          <div className="step__evidence">
            {journey.bind ? <TxLine label="key bound" evidence={journey.bind} /> : null}
            {journey.register ? <TxLine label="agent registered" evidence={journey.register} /> : null}
            {journey.tokenId ? <Fact label="agent token" value={journey.tokenId} /> : null}
          </div>
        ) : null}
      </StepCard>

      {/* d */}
      <StepCard letter="d" title="Check the seller before paying" status={status('payee')}>
        <p>
          Before you pay an address, ask who stands behind it. The seller says who; the page checks that claim
          against the registries, from your browser.
        </p>
        {progress('payee')}
        <ErrorNote error={errors.payee} />
        {needs('payee') && !done.payee ? (
          <div className="step__actions">
            {button(journey.payee ? 'Check again' : 'Check the seller', checkSeller, {
              disabled: !done.register,
            })}
          </div>
        ) : null}
        {journey.payee ? (
          <div className="step__evidence">
            <Fact label="pays to" value={journey.payee.payTo} />
            <Fact label="amount" value={`${journey.payee.amount} atomic units of USDC (0.001 USDC)`} />
            {journey.payee.accountable ? (
              <>
                <Fact
                  label="who stands behind it"
                  value={`Concordium account ${journey.payee.owner ?? 'unknown'}`}
                />
                <Fact label="agent" value={journey.payee.token ?? 'unknown'} />
                <p className="note note--ok">
                  The seller’s address resolves to an active agent with an owner.
                </p>
              </>
            ) : (
              <div className="note note--refused">
                <p className="note__title">
                  {journey.payee.advertised
                    ? messageFor(journey.payee.reason ?? '').title
                    : 'The seller does not say who stands behind its address.'}
                </p>
                <p className="note__next">
                  {journey.payee.advertised
                    ? messageFor(journey.payee.reason ?? '').next
                    : (journey.payee.why ?? 'It sent no claim to check.')}
                </p>
                {!journey.payeeAccepted ? (
                  <div className="step__actions">
                    {button('Pay anyway, knowing this', () => update({ payeeAccepted: true }), {
                      primary: false,
                    })}
                  </div>
                ) : (
                  <p className="mono">You chose to continue.</p>
                )}
              </div>
            )}
          </div>
        ) : null}
      </StepCard>

      {/* e */}
      <StepCard letter="e" title="Pay 0.001 USDC" status={status('pay')}>
        <p>
          MetaMask signs a payment authorization (EIP-3009, typed data) for 0.001 USDC. The seller checks who
          stands behind your key, and only then does our facilitator settle it on Base Sepolia, paying the
          gas. You need testnet USDC, not ETH.
        </p>
        <p className="muted">
          Short of USDC? Circle gives testnet USDC for free at{' '}
          <a href={CIRCLE_FAUCET} target="_blank" rel="noopener noreferrer">
            faucet.circle.com<span className="visually-hidden"> (opens in a new tab)</span>
          </a>
          : choose Base Sepolia, USDC, and your MetaMask address. We cannot send it to you.
        </p>
        {progress('pay')}
        <ErrorNote error={errors.pay} />
        {needs('pay') && !done.pay ? (
          <div className="step__actions">
            {button('Pay 0.001 USDC', payNow, { disabled: !done.payee || !connected })}
          </div>
        ) : null}
        {journey.payment ? (
          <div className="step__evidence">
            {journey.payment.settlementTx ? (
              <TxLine label="settlement" evidence={{ hash: journey.payment.settlementTx }} chain="base" />
            ) : null}
            {journey.payment.receiptId ? <Fact label="receipt id" value={journey.payment.receiptId} /> : null}
            {journey.paymentReceipt ? (
              <ReceiptView
                receipt={journey.paymentReceipt}
                replay={journey.replay ? (journey.replay.ok ? 'pass' : 'fail') : undefined}
              />
            ) : (
              <p className="note">
                The seller did not return its receipt by id, so there is no card to show. The payment itself
                went through.
              </p>
            )}
          </div>
        ) : null}
      </StepCard>

      {/* f */}
      <StepCard letter="f" title="Replay the receipt" status={status('replay')}>
        <p>
          A receipt is a claim: at one finalized block, this key was bound to an active agent with the same
          owner. A replay makes every chain read it recorded again, from a Concordium node, in this browser,
          and compares them byte for byte.
        </p>
        {progress('replay')}
        <ErrorNote error={errors.replay} />
        {needs('replay') && !done.replay && journey.paymentReceipt ? (
          <div className="step__actions">
            {button(
              journey.replay ? 'Replay again' : 'Replay in this browser',
              replayOf('replay', journey.paymentReceipt),
              { disabled: !done.pay },
            )}
          </div>
        ) : null}
        {done.pay && !journey.paymentReceipt ? (
          <p className="note">There is no receipt to replay: the seller did not return it by id.</p>
        ) : null}
        {journey.replay ? (
          <div className="step__evidence">
            <Checks checks={journey.replay.checks} ok={journey.replay.ok} />
          </div>
        ) : null}
      </StepCard>

      {/* g */}
      <StepCard letter="g" title="Revoke the agent" status={status('revoke')}>
        <p>
          The owner can revoke the agent at any time. It is one more sponsored transaction. After it
          finalizes, a payment from the same key should be refused: that is the point of the whole case file.
        </p>
        {progress('revoke')}
        <ErrorNote error={errors.revoke} />
        {needs('revoke') && !done.revoke ? (
          <div className="step__actions">
            {button('Revoke the agent', revokeAgent, { disabled: !done.replay || !connected })}
          </div>
        ) : null}
        {journey.revoke ? (
          <div className="step__evidence">
            <TxLine label="agent revoked" evidence={journey.revoke} />
          </div>
        ) : null}
      </StepCard>

      {/* h */}
      <StepCard letter="h" title="Try to pay again" status={status('refusal')}>
        <p>
          Pay the same seller again with the same key. It should be refused, and the refusal is itself a
          receipt that anyone can replay.
        </p>
        {progress('refusal')}
        <ErrorNote error={errors.refusal} />
        {needs('refusal') && afterRevoke ? (
          <div className="step__actions">
            {button(journey.refusal ? 'Try again' : 'Try to pay again', payAgain, { disabled: !connected })}
          </div>
        ) : null}
        {journey.refusal ? (
          <div className="step__evidence">
            {journey.refusal.status === 200 ? (
              <div className="note note--refused">
                <p className="note__title">The seller accepted the payment.</p>
                <p className="note__next">
                  The revocation may not be visible to the seller yet (it reads the chain at a finalized
                  block). Wait a minute and try again. We are not claiming a refusal we did not get.
                </p>
              </div>
            ) : (
              <div className="note note--refused" role="alert">
                <p className="note__title">Refused: {messageFor(refusalReason ?? undefined).title}</p>
                <p className="note__next">{messageFor(refusalReason ?? undefined).next}</p>
                <p className="note__code mono">
                  {refusalReason ?? 'no reason given'} (HTTP {journey.refusal.status})
                </p>
              </div>
            )}
            {journey.refusalReceipt ? (
              <ReceiptView
                receipt={journey.refusalReceipt}
                title="REFUSAL"
                replay={journey.refusalReplay ? (journey.refusalReplay.ok ? 'pass' : 'fail') : undefined}
              />
            ) : journey.refusal.status !== 200 ? (
              <p className="note">The seller did not return a receipt for this refusal by id.</p>
            ) : null}
            {journey.refusalReceipt && !journey.refusalReplay ? (
              <div className="step__actions">
                {button('Replay the refusal receipt', replayOf('refusalReplay', journey.refusalReceipt))}
              </div>
            ) : null}
            {journey.refusalReplay ? (
              <Checks checks={journey.refusalReplay.checks} ok={journey.refusalReplay.ok} />
            ) : null}
          </div>
        ) : null}
      </StepCard>

      {done.refusal ? (
        <p className="case__end mono">
          Case closed. Replay any receipt, yours or the repository’s, on the{' '}
          <Link href="/app/verify">verifier</Link>. Your settlement:{' '}
          {journey.payment?.settlementTx ? (
            <a href={baseTxUrl(journey.payment.settlementTx)} target="_blank" rel="noopener noreferrer">
              on BaseScan<span className="visually-hidden"> (opens in a new tab)</span>
            </a>
          ) : (
            'none'
          )}
          .
        </p>
      ) : null}
    </div>
  );
}
