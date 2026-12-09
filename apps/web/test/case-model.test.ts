import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  ACTION_LABEL,
  BLOCKING_REASONS,
  SPONSORED_PHASES,
  STEP_COPY,
  activeStep,
  clock,
  copyOf,
  doneCount,
  evidenceItems,
  evidenceOfStep,
  noticeAction,
  noticeKind,
  phaseOf,
  refusalOutcome,
  replayToast,
  replayVerdict,
  toastForPatch,
  toastForStage,
  uiStatuses,
} from '../src/lib/app/case-model';
import { STEPS, doneSteps, emptyJourney, type Journey, type StepId } from '../src/lib/app/journey';
import { KNOWN_REASONS } from '../src/lib/app/refusals';
import { FOOTER_COLUMNS, NAV } from '../src/lib/site';

const web = fileURLToPath(new URL('..', import.meta.url));
const read = (p: string) => readFileSync(join(web, p), 'utf8');
const repo = join(web, '../..');

const TX = { hash: 'a'.repeat(64), block: 'b'.repeat(64), costMicroCcd: '4120' };
const checks = [{ name: 'receipt.id', result: 'pass' as const, detail: 'ok' }];

/** A journey that has got as far as `upTo` (inclusive), in the order of the case. */
function journeyTo(upTo: StepId | null): Journey {
  const order: StepId[] = ['agent', 'register', 'payee', 'pay', 'replay', 'revoke', 'refusal'];
  const j: Journey = { v: 1, account: '4AT18jNHmozqpapX5xrbxWnhxrhnmEwfJPckwHtuu2wg9VuwAR' };
  const reached = (s: StepId) => upTo !== null && order.indexOf(s) <= order.indexOf(upTo);
  if (reached('agent')) {
    j.agent = {
      address: '0x' + '1'.repeat(40),
      uncompressedHex: '04' + 'a'.repeat(128),
      compressedHex: '02' + 'b'.repeat(64),
    };
    j.proofSignatureHex = '0x' + 'c'.repeat(130);
  }
  if (reached('register')) {
    j.bind = TX;
    j.register = TX;
    j.tokenId = '6b06000000000000';
  }
  if (reached('payee'))
    j.payee = {
      advertised: true,
      why: null,
      accountable: true,
      reason: 'accountable',
      owner: 'x',
      token: 't',
      payTo: '0xabc',
      amount: '1000',
      network: 'eip155:84532',
    };
  if (reached('pay')) j.payment = { receiptId: 'd'.repeat(64), settlementTx: '0x' + 'e'.repeat(64) };
  if (reached('replay')) j.replay = { receiptId: 'd'.repeat(64), ok: true, checks };
  if (reached('revoke')) j.revoke = TX;
  if (reached('refusal'))
    j.refusal = { status: 402, reason: 'key_bound_no_active_agent', receiptId: 'f'.repeat(64) };
  return j;
}

const facts = (j: Journey, over: Partial<Parameters<typeof uiStatuses>[1]> = {}) => ({
  done: doneSteps(j, true),
  errors: {},
  busy: null,
  serviceDown: false,
  ...over,
});

describe('the copy of the eight steps', () => {
  it('has one entry for each step, lettered A to H in order, with a sentence, details and an action', () => {
    expect(STEP_COPY.map((s) => s.id)).toEqual(STEPS.map((s) => s.id));
    expect(STEP_COPY.map((s) => s.letter).join('')).toBe('ABCDEFGH');
    for (const s of STEP_COPY) {
      expect(s.lines.length, s.id).toBeGreaterThanOrEqual(2);
      expect(s.sentence.length, s.id).toBeGreaterThan(30);
      expect(s.detail.length, s.id).toBeGreaterThan(60);
      expect(s.action.length, s.id).toBeGreaterThan(5);
      expect(
        `${s.lines.join(' ')} ${s.sentence} ${s.detail}`.includes(String.fromCharCode(0x2014)),
        s.id,
      ).toBe(false);
    }
    expect(copyOf('pay').letter).toBe('E');
  });
});

describe('the state of each step', () => {
  it('starts with the first step active and the rest to do', () => {
    const s = uiStatuses(emptyJourney(), {
      ...facts(emptyJourney(), { done: doneSteps(emptyJourney(), false) }),
    });
    expect(s.connect).toBe('active');
    expect(STEPS.slice(1).every((x) => s[x.id] === 'todo')).toBe(true);
  });

  it('marks what is done and makes the next one active', () => {
    const j = journeyTo('register');
    const s = uiStatuses(j, facts(j));
    expect(s.connect).toBe('done');
    expect(s.agent).toBe('done');
    expect(s.register).toBe('done');
    expect(s.payee).toBe('active');
    expect(s.pay).toBe('todo');
    expect(activeStep(doneSteps(j, true))).toBe('payee');
    expect(doneCount(doneSteps(j, true))).toBe(3);
  });

  it('USDC short is "not yet possible", not refused; a refusal by the sponsor is refused', () => {
    const j = journeyTo('payee');
    expect(uiStatuses(j, facts(j, { errors: { pay: 'usdc_short' } })).pay).toBe('blocked');
    expect(uiStatuses(j, facts(j, { errors: { pay: 'key_revoked' } })).pay).toBe('refused');
    const j2 = journeyTo('agent');
    expect(uiStatuses(j2, facts(j2, { errors: { register: 'rate_limited_client' } })).register).toBe(
      'refused',
    );
    expect(uiStatuses(j2, facts(j2, { errors: { register: 'concordium_wallet_locked' } })).register).toBe(
      'blocked',
    );
  });

  it('a step being worked on is active, and a seller that names nobody is a finding (refused) until the visitor decides', () => {
    const j = journeyTo('register');
    expect(uiStatuses(j, facts(j, { busy: 'payee' })).payee).toBe('active');
    j.payee = {
      advertised: false,
      why: 'no claim',
      accountable: null,
      reason: null,
      owner: null,
      token: null,
      payTo: '0xabc',
      amount: '1000',
      network: 'eip155:84532',
    };
    expect(uiStatuses(j, facts(j)).payee).toBe('refused');
    j.payeeAccepted = true;
    expect(uiStatuses(j, facts(j)).payee).toBe('done');
  });

  it('blocks the active step that needs the service when it is down, but never the replay or the connection', () => {
    const j = journeyTo('agent');
    expect(uiStatuses(j, facts(j, { serviceDown: true })).register).toBe('blocked');
    const none = emptyJourney();
    expect(uiStatuses(none, facts(none, { done: doneSteps(none, false), serviceDown: true })).connect).toBe(
      'active',
    );
    const j2 = journeyTo('pay');
    expect(uiStatuses(j2, facts(j2, { serviceDown: true })).replay).toBe('active');
  });

  it('shows the connection as behind a finished case that is opened again without the wallets', () => {
    const j = journeyTo('refusal');
    const s = uiStatuses(j, facts(j, { done: doneSteps(j, false) }));
    expect(s.connect).toBe('done');
    expect(STEPS.every((x) => s[x.id] === 'done')).toBe(true);
    // but a case with no refusal yet still asks for the wallets
    const open = journeyTo('revoke');
    expect(uiStatuses(open, facts(open, { done: doneSteps(open, false) })).connect).toBe('active');
  });

  it('knows what the last payment came to', () => {
    expect(refusalOutcome(emptyJourney())).toBe('none');
    expect(refusalOutcome(journeyTo('refusal'))).toBe('refused');
    const accepted = journeyTo('revoke');
    accepted.refusal = { status: 200, reason: null, receiptId: null };
    expect(refusalOutcome(accepted)).toBe('accepted');
  });
});

describe('the dossier', () => {
  it('has only the cards whose evidence exists, numbered in the order of the case', () => {
    expect(evidenceItems(emptyJourney())).toEqual([]);
    const items = evidenceItems(journeyTo('pay'));
    expect(items.map((i) => i.id)).toEqual(['proof', 'bind', 'register', 'payee', 'payment']);
    expect(items.map((i) => i.exhibit)).toEqual([1, 2, 3, 4, 5]);
    expect(evidenceItems(journeyTo('refusal')).map((i) => i.id)).toEqual([
      'proof',
      'bind',
      'register',
      'payee',
      'payment',
      'replay',
      'revoke',
      'refusal',
    ]);
  });

  it('says which step produced each card, for the review of a finished step', () => {
    const j = journeyTo('refusal');
    expect(evidenceOfStep(j, 'register').map((i) => i.id)).toEqual(['bind', 'register']);
    expect(evidenceOfStep(j, 'connect')).toEqual([]);
    expect(evidenceOfStep(j, 'revoke').map((i) => i.id)).toEqual(['revoke']);
  });
});

describe('what kind of notice a reason makes', () => {
  it('gives every reason the app can show one of the four kinds', () => {
    for (const code of KNOWN_REASONS)
      expect(['info', 'success', 'warning', 'refusal']).toContain(noticeKind(code));
  });

  it('a decline is information; wallets, networks, USDC and connections are warnings; the sponsor and the seller refuse', () => {
    expect(noticeKind('user_rejected')).toBe('info');
    for (const code of [
      'usdc_short',
      'concordium_wallet_locked',
      'concordium_wrong_network',
      'metamask_missing',
      'node_unreachable',
      'backend_unreachable',
      'finalization_timeout',
    ])
      expect(noticeKind(code), code).toBe('warning');
    for (const code of [
      'key_revoked',
      'rate_limited_client',
      'budget_exhausted',
      'would_fail',
      'key_not_bound',
    ].filter((c) => !BLOCKING_REASONS.has(c)))
      expect(noticeKind(code), code).toBe('refusal');
    // a code that nobody knows is shown as a refusal, never as a success
    expect(noticeKind('something_new')).toBe('refusal');
  });

  it('every blocking reason has a message in the table (so the notice is never empty)', () => {
    for (const code of BLOCKING_REASONS) expect(KNOWN_REASONS, code).toContain(code);
  });

  it('offers an action only where this page can carry it out', () => {
    expect(noticeAction('metamask_wrong_network')).toBe('switch_network');
    expect(noticeAction('usdc_short')).toBe('faucet');
    expect(noticeAction('backend_unreachable')).toBe('recheck_service');
    expect(noticeAction('budget_exhausted')).toBe('open_verifier');
    expect(noticeAction('key_revoked')).toBeNull();
    for (const label of Object.values(ACTION_LABEL)) expect(label.length).toBeGreaterThan(5);
  });
});

describe('toasts', () => {
  it('says each thing that happens, once, with the right kind', () => {
    expect(toastForPatch({ proofSignatureHex: '0x' })?.kind).toBe('success');
    expect(toastForPatch({ bind: TX })?.title).toBe('Key bound on Concordium');
    expect(toastForPatch({ register: TX })?.title).toBe('Agent registered');
    expect(toastForPatch({ revoke: TX })?.title).toBe('Agent revoked');
    expect(toastForPatch({ payment: { receiptId: 'd'.repeat(64), settlementTx: '0x1' } })?.title).toMatch(
      /receipt issued/,
    );
    expect(toastForPatch({ replay: { receiptId: 'x', ok: true, checks } })?.kind).toBe('success');
    expect(toastForPatch({ replay: { receiptId: 'x', ok: false, checks } })?.kind).toBe('warning');
    expect(toastForPatch({ refusal: { status: 402, reason: 'key_revoked', receiptId: null } })?.kind).toBe(
      'refusal',
    );
    expect(toastForPatch({ refusal: { status: 200, reason: null, receiptId: null } })?.kind).toBe('warning');
    expect(toastForPatch({ account: 'x' })).toBeNull();
    expect(toastForStage('report')?.title).toBe('Transaction submitted');
    expect(toastForStage('sign_request')).toBeNull();
    // with the hash the toast names the transaction and links the explorer
    const named = toastForStage('report', 'ab'.repeat(32));
    expect(named?.body).toContain('abababab…ababab');
    expect(named?.link?.href).toBe(`https://ccdexplorer.io/testnet/transaction/${'ab'.repeat(32)}`);
    // a detail that is not a hash is not trusted into a link
    expect(toastForStage('report', 'not a hash')?.link).toBeUndefined();
  });

  it('never claims a transaction was finalized in the "submitted" toast, and names the hash in the finalized ones', () => {
    expect(toastForStage('report')?.body).not.toMatch(/finalized\b(?! )/);
    expect(toastForPatch({ bind: TX })?.body).toContain(TX.hash.slice(0, 8));
  });
});

describe('what a replay came to', () => {
  const pass = { result: 'pass', detail: 'ok' };
  const mismatch = { result: 'fail', detail: 'the recorded payment does not reproduce' };
  const unread = { result: 'fail', detail: 'could not read the node: invoke_failed: Failed to fetch' };

  it('tells a pass, a real difference and only unreadable reads apart', () => {
    expect(replayVerdict([pass], true).kind).toBe('pass');
    expect(replayVerdict([pass, mismatch], false)).toEqual({ kind: 'mismatch', failed: 1, unreadable: 0 });
    expect(replayVerdict([pass, unread, unread], false)).toEqual({
      kind: 'unreadable',
      failed: 2,
      unreadable: 2,
    });
    // one real difference among unreadable reads is still a difference
    expect(replayVerdict([unread, mismatch], false).kind).toBe('mismatch');
  });

  it('says "could not read the node", not "found a difference", when only reads failed', () => {
    const toast = replayToast('Replay', { ok: false, checks: [pass, unread] });
    expect(toast.kind).toBe('warning');
    expect(toast.title).toMatch(/could not read the node/);
    expect(toast.body).toMatch(/nothing about the receipt/);
    expect(replayToast('Replay', { ok: false, checks: [pass, mismatch] }).title).toMatch(
      /found a difference/,
    );
    expect(replayToast('Replay', { ok: true, checks: [pass] }).kind).toBe('success');
  });
});

describe('the phases of a wait', () => {
  it('goes in the order of a sponsored call, and finalize is "submitted" until a block has it', () => {
    expect(phaseOf('prepare')).toBe('prepare');
    expect(phaseOf('dry_run')).toBe('prepare');
    expect(phaseOf('challenge')).toBe('prepare');
    expect(phaseOf('sign_request')).toBe('sign_request');
    expect(phaseOf('sponsor_signs')).toBe('sponsor_signs');
    expect(phaseOf('wallet_approve')).toBe('wallet_approve');
    expect(phaseOf('report')).toBe('report');
    expect(phaseOf('finalize', '3')).toBe('report');
    expect(phaseOf('finalize', 'in a block, 7')).toBe('in_block');
    expect(SPONSORED_PHASES.map((p) => p.id)).toEqual([
      'prepare',
      'sign_request',
      'sponsor_signs',
      'wallet_approve',
      'report',
      'in_block',
      'finalized',
    ]);
  });

  it('writes a clock as m:ss', () => {
    expect(clock(0)).toBe('0:00');
    expect(clock(9)).toBe('0:09');
    expect(clock(75)).toBe('1:15');
    expect(clock(-3)).toBe('0:00');
  });
});

describe('the headers', () => {
  it('the landing header has the three sections and the button; Docs and GitHub are in the footer', () => {
    expect(NAV.map((n) => n.label)).toEqual(['How it works', 'Capabilities', 'Evidence']);
    const footer = FOOTER_COLUMNS.flatMap((c) => c.links.map((l) => l.label));
    expect(footer).toContain('Docs');
    expect(footer).toContain('GitHub');
    const header = read('src/components/LandingHeader.tsx');
    expect(header).toContain('Enter app');
    expect(header).not.toMatch(/Docs|GitHub/);
  });

  it('the site header steps aside inside the app, and imports no app code', () => {
    const header = read('src/components/Header.tsx');
    expect(header).toMatch(/pathname === '\/app'/);
    expect(header).toContain("pathname.startsWith('/app/')");
    expect(header).not.toMatch(/components\/app|lib\/app/);
  });

  it('the app has one bar, opaque and sticky, and the old sticky case bar is gone', () => {
    const css = read('src/styles/app.css');
    const bar = /\.ab \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(bar).toContain('position: sticky');
    expect(bar).toContain('background: var(--ink)');
    expect(bar).not.toContain('backdrop-filter');
    expect(css).not.toContain('case__bar');
    for (const f of [
      'src/components/app/CaseView.tsx',
      'src/components/app/Stage.tsx',
      'src/components/app/AppBar.tsx',
    ])
      expect(read(f)).not.toContain('case__bar');
  });

  it('on a phone only the bar is sticky: the progress strip scrolls away', () => {
    const css = read('src/styles/app.css');
    // the media block opens with the strip's height variable (round 6), then the rail
    const phone =
      /@media \(max-width: 1023px\) \{\s*:root \{[^}]*\}\s*\.rail \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(phone).toContain('position: static');
    expect(phone).not.toContain('sticky');
    // the strip has its height from 1023 px down (it had none from 900 to 1023, where its step label fell on the case header),
    // and it grows with its content instead of letting it spill
    const root = /@media \(max-width: 1023px\) \{\s*:root \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(root).toContain('--strip-h: 4.4rem');
    expect(phone).toContain('height: auto');
    expect(phone).toContain('min-height: var(--strip-h)');
    // and the toasts sit under the bar alone, since the strip is no longer fixed under it
    expect(/\.toasts \{[^}]*top: calc\(var\(--ab-h\) \+ 0\.75rem\)/.test(css)).toBe(true);
  });

  it('the landing header morphs through one transition on the same element, and its transitions wait for the first reading', () => {
    const css = read('src/styles/header.css');
    expect(css).toMatch(/\.lh\[data-ready='true'\] \.lh__bar \{[^}]*transition:/);
    for (const prop of ['width', 'margin-top', 'padding', 'border-radius', 'background-color'])
      expect(css).toContain(prop);
    expect(css).toMatch(/\.lh\[data-compact='true'\] \.lh__nav \{[^}]*opacity: 0/);
    expect(css).not.toMatch(/gradient\(/);
  });
});

describe('the network switch', () => {
  const source = read('src/components/app/NetworkSwitch.tsx');
  const readme = readFileSync(join(repo, 'README.md'), 'utf8');

  it('has Testnet selected and Mainnet disabled but reachable by keyboard, with a tooltip tied to it', () => {
    expect(source).toContain('aria-pressed="true"');
    expect(source).toContain('aria-disabled="true"');
    expect(source).toContain('aria-describedby={tipId}');
    expect(source).toContain('role="tooltip"');
    expect(source).toContain('onFocus');
    expect(source).toContain("'Escape'");
    // a disabled button cannot take focus: the option must not use the disabled attribute
    expect(source).not.toMatch(/<button[^>]*\sdisabled[\s>]/);
  });

  it('says what the README says about mainnet, and promises nothing the README does not', () => {
    expect(readme).toContain('Mainnet is read only');
    const text = source.replace(/\s+/g, ' ');
    expect(text).toMatch(/mainnet registries are already read/);
    expect(text).toMatch(/testnet only/);
    expect(text).not.toMatch(/Mainnet is (next|coming|soon)/i);
  });
});

describe('the notification system', () => {
  const source = read('src/components/app/notify.tsx');
  it('announces info and success politely and warnings and refusals as alerts, and toasts can be dismissed', () => {
    expect(source).toContain('role="status" aria-live="polite"');
    expect(source).toContain('role="alert" aria-live="assertive"');
    expect(source).toContain('aria-label={`Dismiss: ${toast.title}`}');
    expect(source).toContain("kind === 'warning' || kind === 'refusal' ? 'alert' : 'status'");
  });

  it('has an icon for each of the four kinds', () => {
    for (const kind of ['info', 'success', 'warning', 'refusal'])
      expect(source).toContain(`kind === '${kind}'`);
  });

  it('every animation the app adds is covered by the reduced-motion rule', () => {
    const base = read('src/styles/base.css');
    expect(base).toMatch(/prefers-reduced-motion: reduce[\s\S]*animation-duration: 0\.001ms !important/);
    expect(base).toMatch(/transition-duration: 0\.001ms !important/);
    expect(read('src/styles/app.css')).not.toMatch(/gradient\(|text-shadow|drop-shadow/);
  });
});
