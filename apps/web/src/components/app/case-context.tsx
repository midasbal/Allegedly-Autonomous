'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { BASE_SEPOLIA } from '@/lib/app/config';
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
} from '@/lib/app/journey';
import {
  activeStep,
  createSingleFlight,
  phaseOf,
  toastForPatch,
  toastForStage,
  uiStatuses,
  type SponsoredPhase,
  type UiStatus,
} from '@/lib/app/case-model';
import type { SponsorDailyLimits } from '@/lib/app/api';
import type { ConcordiumConnection } from '@/lib/app/concordium-wallet';
import type { MetaMaskConnection } from '@/lib/app/metamask';
import { useNotify } from './notify';

// The case file's state and actions, shared by the app bar, the rail, the stage and the evidence column. The handlers below are
// the ones the case file always had (the same imports, the same calls into lib/app/*): moved here from the old single component,
// not changed. What is new is only the glue around them: which phase a wait is in, the toasts, the wallets' change events,
// the review of a finished step and the confirmation of "start over".

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export interface Busy {
  step: StepId;
  text: string;
  since: number;
  /** the phase of a sponsored call, when the step is one */
  phase?: SponsoredPhase;
  /** the hash of the transaction the wallet has submitted, once it has */
  hash?: string;
}

export interface ServiceState {
  ok: boolean;
  error?: AppError;
  exhausted?: boolean;
  remaining?: number;
  /** the daily limits the service reported in GET /sponsor/info, when it did */
  limits?: SponsorDailyLimits;
}

/** A moment that gets the seal: the agent was bound, or a payment was refused. */
export interface Moment {
  kind: 'bound' | 'refused';
  key: number;
}

export interface CaseApi {
  loaded: boolean;
  journey: Journey;
  ccd: ConcordiumConnection | null;
  evm: MetaMaskConnection | null;
  connected: boolean;
  accountChanged: boolean;
  busy: Busy | null;
  elapsed: number;
  errors: Partial<Record<StepId, AppError>>;
  service: ServiceState | null;
  serviceDown: boolean;
  done: Record<StepId, boolean>;
  statuses: Record<StepId, UiStatus>;
  active: StepId;
  /** a finished step the visitor opened from the rail, or null */
  review: StepId | null;
  setReview: (step: StepId | null) => void;
  moment: Moment | null;
  confirmingReset: boolean;
  setConfirmingReset: (value: boolean) => void;
  copy: (text: string, what: string) => void;
  connect: () => Promise<void>;
  switchNetwork: () => Promise<void>;
  prepareAgent: () => Promise<void>;
  registerAgent: () => Promise<void>;
  checkSeller: () => Promise<void>;
  acceptPayee: () => void;
  payNow: () => Promise<void>;
  replayPayment: () => Promise<void>;
  revokeAgent: () => Promise<void>;
  payAgain: () => Promise<void>;
  replayRefusal: () => Promise<void>;
  recheckService: () => Promise<void>;
  startOver: () => void;
}

const CaseContext = createContext<CaseApi | null>(null);

export function useCase(): CaseApi {
  const value = useContext(CaseContext);
  if (value === null) throw new Error('useCase needs a CaseProvider');
  return value;
}

export function CaseProvider({ children }: { children: ReactNode }) {
  const notify = useNotify();
  const [journey, setJourney] = useState<Journey>(emptyJourney);
  const [loaded, setLoaded] = useState(false);
  const [ccd, setCcd] = useState<ConcordiumConnection | null>(null);
  const [evm, setEvm] = useState<MetaMaskConnection | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [errors, setErrors] = useState<Partial<Record<StepId, AppError>>>({});
  const [now, setNow] = useState(() => Date.now());
  const [service, setService] = useState<ServiceState | null>(null);
  const [review, setReview] = useState<StepId | null>(null);
  const [moment, setMoment] = useState<Moment | null>(null);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const journeyRef = useRef(journey);
  journeyRef.current = journey;
  const momentKey = useRef(1);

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
  // the seal's moment lasts a little over a second and a half
  useEffect(() => {
    if (moment === null) return;
    const timer = setTimeout(() => setMoment(null), 2600);
    return () => clearTimeout(timer);
  }, [moment]);

  // is the service there, and has it budget left
  const recheckService = useCallback(async () => {
    setService(null);
    try {
      const { callApi, sponsorDailyLimits } = await import('@/lib/app/api');
      const info = (
        await callApi<{ budget: { exhausted: boolean; remainingCount: number } }>('GET', 'sponsor/info')
      ).body;
      const limits = sponsorDailyLimits(info);
      setService({
        ok: true,
        exhausted: info.budget.exhausted,
        remaining: info.budget.remainingCount,
        ...(limits ? { limits } : {}),
      });
    } catch (error) {
      setService({ ok: false, error: toAppError(error, 'backend_unreachable') });
    }
  }, []);
  useEffect(() => {
    void recheckService();
  }, [recheckService]);

  const update = useCallback(
    (patch: Partial<Journey>) => {
      setJourney((j) => ({ ...j, ...patch }));
      // the stage pauses on the payment (the receipt) and on a passed replay (its checks), with a button to go on
      setReview(patch.payment !== undefined ? 'pay' : patch.replay?.ok === true ? 'replay' : null);
      const toast = toastForPatch(patch);
      if (toast !== null) notify.push(toast);
      if (patch.tokenId !== undefined) setMoment({ kind: 'bound', key: momentKey.current++ });
      if (patch.refusal !== undefined && patch.refusal.status !== 200)
        setMoment({ kind: 'refused', key: momentKey.current++ });
    },
    [notify],
  );

  const stage = useCallback(
    (step: StepId, text: string, phase?: SponsoredPhase, hash?: string) =>
      setBusy((b) => {
        if (b === null || b.step !== step) return b;
        const next: Busy = { ...b, text, ...(phase !== undefined ? { phase } : {}) };
        // a new transaction starts at "reading the chain": the previous one's hash is not this one's
        if (phase === 'prepare') delete next.hash;
        if (hash !== undefined) next.hash = hash;
        return next;
      }),
    [],
  );

  // One step runs at a time. The button of a step is disabled while one runs, but a double press (or an Enter held down) reaches the
  // handler twice in one task, before the page has rendered the disabled button: without this, each press started the step, so a
  // sponsored call was made twice (two wallet prompts, two sponsor reservations, two reports and two "Transaction submitted" toasts).
  const [singleFlight] = useState(createSingleFlight);
  const run = useCallback(
    async (step: StepId, first: string, work: () => Promise<void>): Promise<void> => {
      await singleFlight(async () => {
        setBusy({ step, text: first, since: Date.now() });
        setErrors((e) => ({ ...e, [step]: undefined }));
        try {
          await work();
        } catch (error) {
          setErrors((e) => ({ ...e, [step]: toAppError(error, 'page_error') }));
        } finally {
          setBusy(null);
        }
      });
    },
    [singleFlight],
  );

  const connected = ccd !== null && evm !== null && evm.chainId === BASE_SEPOLIA.chainId;
  const done = doneSteps(journey, connected);
  const serviceDown = service !== null && (!service.ok || service.exhausted === true);
  const reasons = useMemo(() => {
    const out: Partial<Record<StepId, string>> = {};
    for (const { id } of STEPS) {
      const error = errors[id];
      if (error !== undefined) out[id] = error.reason;
    }
    return out;
  }, [errors]);
  const statuses = uiStatuses(journey, { done, errors: reasons, busy: busy?.step ?? null, serviceDown });
  const active = activeStep(done);
  const elapsed = busy === null ? 0 : Math.max(0, Math.round((now - busy.since) / 1000));
  const accountChanged = journey.account !== undefined && ccd !== null && journey.account !== ccd.account;

  // ---- the wallets' own change events: an account or network switch updates the screen at once ----
  const ccdProvider = ccd?.provider ?? null;
  useEffect(() => {
    if (ccdProvider === null) return;
    let stop: () => void = () => undefined;
    let cancelled = false;
    const refresh = async () => {
      const wallet = await import('@/lib/app/concordium-wallet');
      try {
        const next = await wallet.connectConcordium();
        if (cancelled) return;
        setCcd(next);
        setErrors((e) => ({ ...e, connect: undefined }));
      } catch (error) {
        if (cancelled) return;
        const mapped = toAppError(error, 'concordium_wallet_locked');
        setCcd(null);
        setErrors((e) => ({ ...e, connect: mapped }));
      }
    };
    void import('@/lib/app/concordium-wallet').then((wallet) => {
      if (cancelled) return;
      stop = wallet.onWalletChange(ccdProvider, () => void refresh());
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [ccdProvider]);

  const evmProvider = evm?.provider ?? null;
  useEffect(() => {
    if (evmProvider === null) return;
    let stop: () => void = () => undefined;
    let cancelled = false;
    const refresh = async () => {
      const metamask = await import('@/lib/app/metamask');
      try {
        const next = await metamask.connectMetaMask();
        if (cancelled) return;
        setEvm(next);
        setErrors((e) => ({ ...e, connect: undefined }));
      } catch (error) {
        if (cancelled) return;
        setEvm(null);
        setErrors((e) => ({ ...e, connect: toAppError(error, 'metamask_no_account') }));
      }
    };
    void import('@/lib/app/metamask').then((metamask) => {
      if (cancelled) return;
      stop = metamask.onMetaMaskChange(evmProvider, () => void refresh());
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [evmProvider]);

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
      notify.push({
        kind: 'success',
        title: 'Wallets connected',
        body: 'Owner on Concordium testnet, agent key in MetaMask.',
      });
    });

  const switchNetwork = () =>
    run('connect', 'Asking MetaMask to switch to Base Sepolia', async () => {
      const metamask = await import('@/lib/app/metamask');
      if (evm === null) throw new AppError('metamask_missing');
      await metamask.ensureBaseSepolia(evm.provider);
      setEvm({ ...evm, chainId: BASE_SEPOLIA.chainId });
      // the site's permission is per account and per network: make sure it holds on Base Sepolia before anything is signed
      stage('connect', 'Checking that MetaMask lets this site use the account on Base Sepolia');
      await metamask.ensureSitePermission(evm.provider, evm.address);
    });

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
      // MetaMask permits a site per account and per network: check it holds here before asking for a signature
      const metamask = await import('@/lib/app/metamask');
      await metamask.ensureSitePermission(evm.provider, evm.address);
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

  /** The stage callback of a sponsored call: the text of the wait, its phase, and a toast when the transaction is submitted. */
  const sponsoredStage =
    (step: StepId, texts: Record<string, string>) =>
    (s: string, detail?: string): void => {
      const base = texts[s] ?? '';
      stage(
        step,
        detail && s === 'finalize' ? `${base} (${detail}s)` : base,
        phaseOf(s, detail),
        s === 'report' ? detail : undefined,
      );
      const toast = toastForStage(s, detail);
      if (toast !== null)
        notify.push({
          kind: toast.kind,
          title: toast.title,
          body: toast.body,
          ...(toast.link ? { action: { ...toast.link, external: true } } : {}),
          ...(toast.key ? { key: toast.key } : {}),
        });
    };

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
          sendSponsored: (a, t) => wallet.sendSponsored(ccd.provider, a, t),
        },
        onStage: sponsoredStage('register', tx.STAGE_TEXT),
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

  const acceptPayee = () => {
    update({ payeeAccepted: true });
    notify.push({
      kind: 'info',
      title: 'Going on without a named owner',
      body: 'You chose to pay an address that no registry stands behind. The receipt records who paid, not who was paid, so it will not mention this choice.',
    });
  };

  // ---- e. pay ----
  const payNow = () =>
    run('pay', 'Checking your USDC balance on Base Sepolia', async () => {
      if (evm === null) throw new AppError('metamask_missing');
      const pay = await import('@/lib/app/pay');
      const metamask = await import('@/lib/app/metamask');
      const balance = await pay.usdcBalance(evm.address);
      if (balance < 1000n) throw new AppError('usdc_short', `you hold ${pay.formatUsdc(balance)} USDC`);
      await metamask.ensureBaseSepolia(evm.provider);
      await metamask.ensureSitePermission(evm.provider, evm.address);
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
  const replayOf = (which: 'replay' | 'refusalReplay', receipt: unknown) =>
    run(
      which === 'replay' ? 'replay' : 'refusal',
      'Reading each chain read the receipt recorded, again, from a Concordium node',
      async () => {
        const [rep, chain] = await Promise.all([import('@/lib/app/replay'), import('@/lib/app/chain')]);
        const reader = chain.makeReader();
        const report = await rep.replayReceipt(receipt, reader);
        const relayed = chain.relayReadsOf(reader);
        update({
          [which]: {
            receiptId: report.receiptId,
            ok: report.ok,
            checks: report.checks as CheckLine[],
            ...(relayed > 0 ? { relayed } : {}),
          },
        });
      },
    );
  const replayPayment = () => replayOf('replay', journey.paymentReceipt);
  const replayRefusal = () => replayOf('refusalReplay', journey.refusalReceipt);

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
            sendSponsored: (a, t) => wallet.sendSponsored(ccd.provider, a, t),
          },
          onStage: sponsoredStage('revoke', tx.STAGE_TEXT),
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
      const metamask = await import('@/lib/app/metamask');
      await metamask.ensureSitePermission(evm.provider, evm.address);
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
    clearJourney();
    setJourney(emptyJourney());
    setErrors({});
    setReview(null);
    setConfirmingReset(false);
    notify.push({
      kind: 'info',
      title: 'Started over',
      body: 'The saved progress in this browser is cleared. Nothing on any chain changed.',
    });
  };

  const copy = useCallback(
    (text: string, what: string) => {
      void navigator.clipboard
        ?.writeText(text)
        .then(() => notify.push({ kind: 'info', title: 'Copied', body: `${what} is on your clipboard.` }))
        .catch(() =>
          notify.push({
            kind: 'warning',
            title: 'Could not copy',
            body: 'Your browser did not allow it. Select the text and copy it by hand.',
          }),
        );
    },
    [notify],
  );

  const value: CaseApi = {
    loaded,
    journey,
    ccd,
    evm,
    connected,
    accountChanged,
    busy,
    elapsed,
    errors,
    service,
    serviceDown,
    done,
    statuses,
    active,
    review,
    setReview,
    moment,
    confirmingReset,
    setConfirmingReset,
    copy,
    connect,
    switchNetwork,
    prepareAgent,
    registerAgent,
    checkSeller,
    acceptPayee,
    payNow,
    replayPayment,
    revokeAgent,
    payAgain,
    replayRefusal,
    recheckService,
    startOver,
  };
  return <CaseContext.Provider value={value}>{children}</CaseContext.Provider>;
}
