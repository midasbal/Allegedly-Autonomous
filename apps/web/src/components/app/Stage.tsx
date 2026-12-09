'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AnimatePresence } from 'motion/react';
import * as m from 'motion/react-m';
import type { CSSProperties, ReactNode } from 'react';
import { BASE_SEPOLIA, CIRCLE_FAUCET, baseTxUrl } from '@/lib/app/config';
import type { AppError } from '@/lib/app/errors';
import { STEPS, type StepId } from '@/lib/app/journey';
import {
  ACTION_LABEL,
  copyOf,
  evidenceOfStep,
  noticeAction,
  noticeKind,
  phaseOf,
  isExpectedRefusal,
  refusalOutcome,
  type ActionId,
  type StepCopy,
  type UiStatus,
} from '@/lib/app/case-model';
import { liveLimitNote, messageFor } from '@/lib/app/refusals';
import { MaskHeading } from '../MaskHeading';
import { Rule } from '../Rule';
import { SealMark } from '../SealMark';
import { useCase, type CaseApi } from './case-context';
import { CardBody, ExhibitCard } from './EvidenceColumn';
import { Notice, type NoticeAction } from './notify';
import { Checks, Fact, ReplayNotice } from './parts';
import { ReceiptView } from './ReceiptView';
import { ResetControl } from './StepRail';
import { Waiting } from './Waiting';

const short = (value: string, head = 8, tail = 5) =>
  value.length > head + tail + 1 ? `${value.slice(0, head)}…${value.slice(-tail)}` : value;
const rise = (i: number): CSSProperties => ({ '--i': i }) as CSSProperties;

const STATUS_WORD: Record<UiStatus, string> = {
  todo: 'To do',
  active: 'In progress',
  done: 'Done',
  refused: 'Refused',
  blocked: 'Not yet possible',
};

// ---- notices from errors ----

/** What the visitor can do about an error, as a notice action this page can carry out. */
function useActionFor(c: CaseApi): (id: ActionId) => NoticeAction {
  const router = useRouter();
  return (id) => {
    switch (id) {
      case 'switch_network':
        return { label: ACTION_LABEL[id], onClick: () => void c.switchNetwork() };
      case 'faucet':
        return { label: ACTION_LABEL[id], href: CIRCLE_FAUCET, external: true };
      case 'recheck_service':
        return { label: ACTION_LABEL[id], onClick: () => void c.recheckService() };
      case 'open_verifier':
        return { label: ACTION_LABEL[id], onClick: () => router.push('/app/verify') };
      case 'start_over':
        return { label: ACTION_LABEL[id], onClick: () => c.setConfirmingReset(true) };
    }
  };
}

function ErrorNotice({ error }: { error: AppError }) {
  const c = useCase();
  const actionFor = useActionFor(c);
  const message = messageFor(error.reason);
  const act = noticeAction(error.reason);
  // a daily-limit refusal says the number only when the service has reported it (GET /sponsor/info), never from this page's memory
  const live = liveLimitNote(error.reason, c.service?.limits);
  return (
    <Notice
      kind={noticeKind(error.reason)}
      title={message.title}
      body={live ? `${message.next} ${live}` : message.next}
      {...(act ? { action: actionFor(act) } : {})}
      code={`${error.reason}${error.detail ? `: ${error.detail}` : ''}`}
    />
  );
}

// ---- the heading of a step ----

function StepHeader({ copy, status, index }: { copy: StepCopy; status: UiStatus; index: number }) {
  return (
    <header className="stage__head">
      <p className="stage__letter" aria-hidden="true">
        {copy.letter}
      </p>
      <div className="stage__headtext">
        <p className="stage__tag mono">
          <span>EXHIBIT {copy.letter}</span>
          <span className="stage__of">
            STEP {index + 1} OF {STEPS.length}
          </span>
          <span className="stage__status" data-status={status}>
            {STATUS_WORD[status]}
          </span>
        </p>
        <MaskHeading as="h2" className="stage__title display" lines={copy.lines} duration={0.7} />
        <Rule className="stage__rule" delay={0.35} />
      </div>
    </header>
  );
}

function Sentence({ copy }: { copy: StepCopy }) {
  return (
    <div className="rise" style={rise(1)}>
      <p className="stage__sentence">{copy.sentence}</p>
      <details className="stage__detail">
        <summary className="mono">How this works</summary>
        <p>{copy.detail}</p>
      </details>
    </div>
  );
}

function Primary({
  label,
  onClick,
  disabled,
  tone = 'accent',
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  tone?: 'accent' | 'plain';
}) {
  return (
    <button
      type="button"
      className={`btn${tone === 'accent' ? ' btn--accent' : ''} stage__button`}
      disabled={disabled}
      onClick={onClick}
    >
      {label}
      <span className="btn__arrow" aria-hidden="true">
        →
      </span>
    </button>
  );
}

// ---- the wallet slots of step A ----

type SlotState = 'off' | 'ok' | 'warn' | 'problem';

function Slot({ role, name, state, line }: { role: string; name: string; state: SlotState; line: string }) {
  return (
    <div className="slot" data-state={state}>
      <p className="slot__role mono">{role}</p>
      <p className="slot__name">{name}</p>
      <p className="slot__line mono">
        <span className="slot__dot" aria-hidden="true" />
        {line}
      </p>
    </div>
  );
}

function WalletSlots() {
  const { ccd, evm, errors } = useCase();
  const reason = errors.connect?.reason ?? '';
  const ownerProblem = reason.startsWith('concordium_');
  const agentProblem = reason.startsWith('metamask_');
  const evmWrong = evm !== null && evm.chainId !== BASE_SEPOLIA.chainId;
  return (
    <div className="slots rise" style={rise(2)}>
      <Slot
        role="OWNER"
        name="Concordium Browser Wallet"
        state={ownerProblem ? 'problem' : ccd ? 'ok' : 'off'}
        line={
          ownerProblem ? 'needs attention' : ccd ? `${short(ccd.account, 8, 5)} · testnet` : 'not connected'
        }
      />
      <Slot
        role="AGENT KEY"
        name="MetaMask"
        state={agentProblem ? 'problem' : evmWrong ? 'warn' : evm ? 'ok' : 'off'}
        line={
          agentProblem
            ? 'needs attention'
            : evm
              ? `${short(evm.address, 6, 4)} · ${evmWrong ? 'wrong network' : 'Base Sepolia'}`
              : 'not connected'
        }
      />
    </div>
  );
}

// ---- the active step ----

function ServiceDown() {
  const c = useCase();
  const actionFor = useActionFor(c);
  const exhausted = c.service?.ok === true && c.service.exhausted === true;
  const reason = exhausted ? 'budget_exhausted' : (c.service?.error?.reason ?? 'backend_unreachable');
  const message = messageFor(reason);
  const recheck = actionFor('recheck_service');
  const verify = actionFor('open_verifier');
  return (
    <div className="closed rise" style={rise(2)} role="alert">
      <SealMark className="closed__seal" size="7.5rem" mark="var(--graphite)" text="" />
      <div>
        <p className="closed__title">
          {exhausted
            ? 'The sponsor has reached its limit for today.'
            : 'The service behind this app is not reachable.'}
        </p>
        <p className="closed__body">
          {message.next} Nothing in your browser is lost, and receipts can still be verified without the
          service.
        </p>
        <div className="stage__actions">
          <Primary label={recheck.label} onClick={() => recheck.onClick?.()} tone="plain" />
          <Primary label={verify.label} onClick={() => verify.onClick?.()} tone="plain" />
        </div>
      </div>
    </div>
  );
}

function ActiveStep({ step }: { step: StepId }) {
  const c = useCase();
  const copy = copyOf(step);
  const index = STEPS.findIndex((s) => s.id === step);
  const status = c.statuses[step];
  const busyHere = c.busy?.step === step;
  const error = c.errors[step];
  const anyBusy = c.busy !== null;
  const needsService = step !== 'connect' && step !== 'replay';
  const j = c.journey;
  const outcome = refusalOutcome(j);

  let action: ReactNode = null;
  switch (step) {
    case 'connect':
      action = (
        <>
          {!c.connected ? (
            <Primary
              label={c.ccd === null || c.evm === null ? copy.action : 'Reconnect'}
              onClick={() => void c.connect()}
              disabled={anyBusy}
            />
          ) : null}
          {c.ccd !== null && c.evm !== null && c.evm.chainId !== BASE_SEPOLIA.chainId ? (
            <Primary
              label="Switch MetaMask to Base Sepolia"
              onClick={() => void c.switchNetwork()}
              disabled={anyBusy}
            />
          ) : null}
        </>
      );
      break;
    case 'agent':
      action = (
        <Primary
          label={copy.action}
          onClick={() => void c.prepareAgent()}
          disabled={anyBusy || !c.connected}
        />
      );
      break;
    case 'register':
      action = (
        <Primary
          label={j.bind ? 'Continue: register the agent' : copy.action}
          onClick={() => void c.registerAgent()}
          disabled={anyBusy || !c.connected}
        />
      );
      break;
    case 'payee':
      action = (
        <>
          <Primary
            label={j.payee ? 'Check again' : copy.action}
            onClick={() => void c.checkSeller()}
            disabled={anyBusy}
          />
          {j.payee && !j.payee.accountable && !j.payeeAccepted ? (
            <Primary
              label="Pay anyway, knowing this"
              onClick={c.acceptPayee}
              disabled={anyBusy}
              tone="plain"
            />
          ) : null}
        </>
      );
      break;
    case 'pay':
      action = (
        <Primary label={copy.action} onClick={() => void c.payNow()} disabled={anyBusy || !c.connected} />
      );
      break;
    case 'replay':
      action = j.paymentReceipt ? (
        <Primary
          label={j.replay ? 'Replay again' : copy.action}
          onClick={() => void c.replayPayment()}
          disabled={anyBusy}
        />
      ) : null;
      break;
    case 'revoke':
      action = (
        <Primary
          label={copy.action}
          onClick={() => void c.revokeAgent()}
          disabled={anyBusy || !c.connected}
        />
      );
      break;
    case 'refusal':
      action = (
        <Primary
          label={j.refusal ? 'Try again' : copy.action}
          onClick={() => void c.payAgain()}
          disabled={anyBusy || !c.connected}
        />
      );
      break;
  }

  const sponsored = step === 'register' || step === 'revoke';
  const down = c.serviceDown && needsService;

  return (
    <>
      <StepHeader copy={copy} status={status} index={index} />
      <Sentence copy={copy} />

      {step === 'connect' ? <WalletSlots /> : null}

      {c.serviceDown && step === 'connect' ? (
        <div className="rise" style={rise(3)}>
          <Notice
            kind="warning"
            title={
              c.service?.ok
                ? 'The sponsor has reached its limit for today.'
                : 'The service behind this app is not reachable.'
            }
            body={`${messageFor(c.service?.ok ? 'budget_exhausted' : (c.service?.error?.reason ?? 'backend_unreachable')).next} You can connect your wallets now; the steps that need the service will wait.`}
            action={{ label: 'Check again', onClick: () => void c.recheckService() }}
          />
        </div>
      ) : null}

      {c.accountChanged && step === 'connect' ? (
        <div className="rise" style={rise(3)}>
          <Notice
            kind="warning"
            title="The saved progress belongs to another Concordium account."
            body="Switch the wallet back to that account, or start over with this one."
            action={{ label: 'Start over', onClick: () => c.setConfirmingReset(true) }}
          />
        </div>
      ) : null}

      {step === 'pay' ? (
        <p className="stage__help rise mono" style={rise(2)}>
          Short of USDC? Circle gives testnet USDC for free at{' '}
          <a href={CIRCLE_FAUCET} target="_blank" rel="noopener noreferrer">
            faucet.circle.com<span className="visually-hidden"> (opens in a new tab)</span>
          </a>
          : choose Base Sepolia, USDC and your MetaMask address. We cannot send it to you.
        </p>
      ) : null}

      {step === 'payee' && j.payee && !j.payee.accountable ? (
        <div className="rise" style={rise(3)}>
          <Notice
            kind="warning"
            title={
              j.payee.advertised
                ? messageFor(j.payee.reason ?? '').title
                : 'The seller does not say who stands behind its address.'
            }
            body={
              j.payee.advertised
                ? messageFor(j.payee.reason ?? '').next
                : (j.payee.why ?? 'It sent no claim to check. You can still pay, knowing that.')
            }
          />
        </div>
      ) : null}

      {step === 'replay' && !j.paymentReceipt ? (
        <div className="rise" style={rise(3)}>
          <Notice
            kind="warning"
            title="There is no receipt to replay."
            body="The seller did not return its receipt by id. The payment itself went through; the settlement is in the evidence."
          />
        </div>
      ) : null}

      {step === 'replay' && j.replay && !j.replay.ok ? (
        <div className="rise" style={rise(3)}>
          <ReplayNotice replay={j.replay} />
        </div>
      ) : null}

      {step === 'refusal' && outcome === 'accepted' ? (
        <div className="rise" style={rise(3)}>
          <Notice
            kind="warning"
            title="The seller accepted the payment."
            body="The revocation may not be visible to the seller yet, because it reads a finalized block. Wait a minute and try again. No refusal is claimed."
          />
        </div>
      ) : null}

      {down ? <ServiceDown /> : null}

      {error ? (
        <div className="rise" style={rise(3)}>
          <ErrorNotice error={error} />
        </div>
      ) : null}

      {busyHere && c.busy ? (
        <div className="rise" style={rise(3)}>
          <Waiting
            text={c.busy.text}
            seconds={c.elapsed}
            {...(sponsored ? { phase: c.busy.phase ?? phaseOf('prepare') } : {})}
            {...(c.busy.hash ? { hash: c.busy.hash } : {})}
            {...(step === 'register' ? { tag: j.bind ? 'TRANSACTION 2 OF 2' : 'TRANSACTION 1 OF 2' } : {})}
            {...(step === 'revoke' ? { tag: 'TRANSACTION 1 OF 1' } : {})}
          />
        </div>
      ) : down ? null : action ? (
        <div className="stage__actions rise" style={rise(3)}>
          {action}
        </div>
      ) : null}

      {step === 'replay' && j.replay && !j.replay.ok && !busyHere ? (
        <div className="rise" style={rise(4)}>
          <Checks checks={j.replay.checks} ok={j.replay.ok} relayed={j.replay.relayed ?? 0} />
        </div>
      ) : null}
    </>
  );
}

// ---- the review of a finished step ----

function Review({ step }: { step: StepId }) {
  const c = useCase();
  const copy = copyOf(step);
  const index = STEPS.findIndex((s) => s.id === step);
  const items = evidenceOfStep(c.journey, step);
  const next = copyOf(c.active);
  const j = c.journey;
  // after a long result (the receipt, the list of checks) the button to go on would be far below the fold: it comes first
  const early = step === 'pay' || step === 'replay';
  const actions = (
    <div className="stage__actions rise" style={rise(early ? 2 : 3)}>
      <Primary
        label={`Continue to step ${next.letter}`}
        onClick={() => c.setReview(null)}
        tone={c.review === step ? 'accent' : 'plain'}
      />
    </div>
  );
  return (
    <>
      <StepHeader copy={copy} status="done" index={index} />
      <Sentence copy={copy} />
      {step === 'connect' ? <WalletSlots /> : null}
      {early ? actions : null}

      {step === 'pay' && j.paymentReceipt ? (
        <div className="stage__receipt rise" style={rise(2)}>
          <ReceiptView
            receipt={j.paymentReceipt}
            {...(j.replay ? { replay: j.replay.ok ? ('pass' as const) : ('fail' as const) } : {})}
          />
          <div className="stage__receipt-notes">
            <p className="stage__help mono">
              This is the seller’s receipt for your payment: a claim about one finalized block, not proof that
              money moved. The settlement is a separate transaction.
            </p>
            {j.payment?.settlementTx ? (
              <a
                className="btn stage__button"
                href={baseTxUrl(j.payment.settlementTx)}
                target="_blank"
                rel="noopener noreferrer"
              >
                Settlement on BaseScan
                <span className="btn__arrow" aria-hidden="true">
                  ↗
                </span>
                <span className="visually-hidden"> (opens in a new tab)</span>
              </a>
            ) : null}
          </div>
        </div>
      ) : null}

      {step === 'replay' && j.replay ? (
        <div className="rise" style={rise(2)}>
          <Checks checks={j.replay.checks} ok={j.replay.ok} relayed={j.replay.relayed ?? 0} />
        </div>
      ) : null}

      {step !== 'pay' && step !== 'replay' && items.length > 0 ? (
        <div className="stage__cards rise" style={rise(2)}>
          {items.map((item, i) => (
            <ExhibitCard key={item.id} item={item} index={i}>
              <CardBody id={item.id} journey={j} />
            </ExhibitCard>
          ))}
        </div>
      ) : null}

      {early ? null : actions}
    </>
  );
}

// ---- the end ----

function Closed() {
  const c = useCase();
  const j = c.journey;
  const refusalBusy = c.busy?.step === 'refusal';
  const reason = j.refusal?.reason ?? null;
  const message = messageFor(reason ?? undefined);
  const expected = isExpectedRefusal(reason);
  const error = c.errors.refusal;
  return (
    <>
      <header className="stage__head">
        <p className="stage__letter" aria-hidden="true">
          ✓
        </p>
        <div className="stage__headtext">
          <p className="stage__tag mono">
            <span>CASE CLOSED</span>
            <span className="stage__status" data-status="done">
              Done
            </span>
          </p>
          <MaskHeading
            as="h2"
            className="stage__title display"
            lines={['Bound, paid,', 'refused.']}
            duration={0.7}
          />
          <Rule className="stage__rule" delay={0.35} />
        </div>
      </header>
      <div className="rise" style={rise(1)}>
        <p className="stage__sentence">
          The agent was bound to your account, paid, replayed, revoked, and then refused. Every step left
          evidence in the dossier, and anyone can replay it without trusting this page.
        </p>
      </div>
      <div className="rise" style={rise(2)}>
        {expected ? (
          <Notice
            kind="success"
            title="Refused, as it should be."
            body={`${message.title} That is the result this step was after: the owner ended the agent, and the seller noticed.`}
            code={`${reason ?? ''} (HTTP ${j.refusal?.status ?? '?'})`}
          />
        ) : (
          <Notice
            kind="refusal"
            title={message.title}
            body={message.next}
            code={`${reason ?? 'no reason given'} (HTTP ${j.refusal?.status ?? '?'})`}
          />
        )}
      </div>
      {error ? (
        <div className="rise" style={rise(3)}>
          <ErrorNotice error={error} />
        </div>
      ) : null}
      {refusalBusy && c.busy ? (
        <div className="rise" style={rise(3)}>
          <Waiting text={c.busy.text} seconds={c.elapsed} />
        </div>
      ) : null}
      {j.refusalReceipt && !(j.refusalReplay && j.refusalReplay.ok) && !refusalBusy ? (
        <div className="stage__actions rise" style={rise(3)}>
          <Primary
            label={j.refusalReplay ? 'Replay again' : 'Replay the refusal receipt'}
            onClick={() => void c.replayRefusal()}
          />
        </div>
      ) : null}
      {j.refusalReplay && !j.refusalReplay.ok && !refusalBusy ? (
        <div className="rise" style={rise(3)}>
          <ReplayNotice replay={j.refusalReplay} />
        </div>
      ) : null}
      {j.refusalReplay && !refusalBusy ? (
        <div className="rise" style={rise(3)}>
          <Checks
            checks={j.refusalReplay.checks}
            ok={j.refusalReplay.ok}
            relayed={j.refusalReplay.relayed ?? 0}
          />
        </div>
      ) : null}
      <div className="stage__actions stage__actions--end rise" style={rise(4)}>
        <Link href="/app/verify" className="btn stage__button">
          Verify another receipt
          <span className="btn__arrow" aria-hidden="true">
            →
          </span>
        </Link>
      </div>
      <Fact label="seller" value={short(j.payee?.payTo ?? 'unknown', 8, 6)} />
    </>
  );
}

/** The seal's moment: the agent is bound, or a payment is refused. One quiet turn-in, then it fades. */
function SealMoment() {
  const { moment } = useCase();
  return (
    <div className="moment" aria-hidden="true">
      <AnimatePresence>
        {moment ? (
          <m.div
            key={moment.key}
            className="moment__inner"
            data-kind={moment.kind}
            initial={{ opacity: 0, scale: 0.86, rotate: -24 }}
            animate={{ opacity: 1, scale: 1, rotate: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.5 } }}
            transition={{ duration: 0.9, ease: [0.22, 1, 0.36, 1] }}
          >
            <SealMark
              className="moment__seal"
              size="15rem"
              mark={moment.kind === 'bound' ? 'var(--accent)' : 'var(--refused)'}
            />
            <span className="moment__word mono">{moment.kind === 'bound' ? 'BOUND' : 'REFUSED'}</span>
          </m.div>
        ) : null}
      </AnimatePresence>
      <span className="visually-hidden" role="status">
        {moment
          ? moment.kind === 'bound'
            ? 'The agent is bound to your account.'
            : 'The payment was refused.'
          : ''}
      </span>
    </div>
  );
}

/**
 * The stage: only one step is open, large and focused. When the step changes, the old content leaves toward the evidence
 * column and the new one rises in (the first one waits for the last to be gone). A finished step opened from the rail is a
 * review; after the payment and the replay the stage pauses on them, with a button to go on.
 */
export function Stage() {
  const c = useCase();
  const reviewing = c.review !== null && c.review !== c.active;
  const closed = !reviewing && c.done.refusal && refusalOutcome(c.journey) === 'refused';
  const view = reviewing ? (c.review as StepId) : c.active;
  const key = reviewing ? `review-${view}` : closed ? 'closed' : `step-${view}`;

  return (
    <section className="stage" aria-label="The current step">
      <SealMark className="stage__watermark" size="26rem" mark="var(--line)" text="" />
      <SealMoment />
      <AnimatePresence mode="wait" initial={false}>
        <m.div
          key={key}
          className="stage__panel"
          initial={{ opacity: 0, y: 26 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, x: 36, transition: { duration: 0.24, ease: [0.4, 0, 1, 1] } }}
          transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
        >
          {closed ? <Closed /> : reviewing ? <Review step={view} /> : <ActiveStep step={view} />}
        </m.div>
      </AnimatePresence>
      <ResetControl className="reset--stage" />
    </section>
  );
}
