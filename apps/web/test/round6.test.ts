import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createSingleFlight,
  isExpectedRefusal,
  noticeKind,
  railMark,
  toastForPatch,
  type UiStatus,
} from '../src/lib/app/case-model';
import { emptyJourney, type Journey } from '../src/lib/app/journey';
import {
  RING_ACCOUNTABLE,
  RING_REFUSED,
  keyOwnerLine,
  receiptFields,
  ringTextOf,
  verdictMeaning,
} from '../src/lib/app/receipt-fields';
import { messageFor } from '../src/lib/app/refusals';

// Round 6, the parts that are logic: the expected refusal, what a receipt card says of a refusal, and the rail's mark.
const web = fileURLToPath(new URL('..', import.meta.url));
const sample = (file: string): unknown => JSON.parse(readFileSync(join(web, 'public/samples', file), 'utf8'));
const DASH = String.fromCharCode(0x2014);

const refusedJourney = (reason: string | null, status = 402): Journey => ({
  ...emptyJourney(),
  refusal: { status, reason, receiptId: 'f'.repeat(64) },
});

describe('the expected refusal of step H', () => {
  const live = 'aa_not_accountable:key_bound_no_active_agent';

  it('is the refusal for no active agent, with or without the gate’s prefix', () => {
    expect(isExpectedRefusal('key_bound_no_active_agent')).toBe(true);
    expect(isExpectedRefusal(live)).toBe(true);
    expect(isExpectedRefusal(`${live}:detail`)).toBe(true);
    for (const other of [
      'aa_not_accountable:key_revoked',
      'aa_not_accountable:chain_read_failed:crosscheck',
      'aa_unavailable:store',
      'aa_throttled:client',
      'throttled',
      'something_new',
      '',
      null,
      undefined,
    ])
      expect(isExpectedRefusal(other), String(other)).toBe(false);
  });

  it('is a success toast with no error wording, and not a refusal or an error', () => {
    const toast = toastForPatch({ refusal: { status: 402, reason: live, receiptId: 'f'.repeat(64) } });
    expect(toast?.kind).toBe('success');
    expect(toast?.title).toBe('Refused, as it should be');
    expect(`${toast?.title} ${toast?.body}`).not.toMatch(/error|no explanation|try again|code/i);
  });

  it('leaves every other refusal a refusal, in the words of its own reason, and an acceptance a warning', () => {
    const other = toastForPatch({
      refusal: { status: 402, reason: 'aa_not_accountable:key_revoked', receiptId: null },
    });
    expect(other?.kind).toBe('refusal');
    expect(other?.body).toBe(messageFor('key_revoked').title);
    expect(toastForPatch({ refusal: { status: 200, reason: null, receiptId: null } })?.kind).toBe('warning');
    // a code the page truly does not know is shown as itself, honestly
    expect(
      toastForPatch({ refusal: { status: 402, reason: 'brand_new_code', receiptId: null } })?.body,
    ).toContain('brand_new_code');
  });

  it('is explained in plain words, never as an unknown code', () => {
    const message = messageFor(live);
    expect(message.title).not.toMatch(/no explanation/);
    expect(message.title).toMatch(/no active agent/);
    expect(noticeKind('key_bound_no_active_agent')).toBe('refusal');
  });
});

describe('the receipt card of a refusal', () => {
  const refusal = sample('live-run-refusal.json');
  const payment = sample('live-run-payment.json');

  it('sets a ring of text that follows the verdict: a refusal never says it is bound to an owner', () => {
    const r = receiptFields(refusal)!;
    const p = receiptFields(payment)!;
    expect(ringTextOf(r)).toBe(RING_REFUSED);
    expect(ringTextOf(p)).toBe(RING_ACCOUNTABLE);
    expect(RING_REFUSED).not.toMatch(/BOUND|OWNER/);
    expect(RING_ACCOUNTABLE).toMatch(/BOUND TO AN OWNER/);
    // the same length (the ring is drawn to a fixed length) within a few characters
    expect(Math.abs(RING_REFUSED.length - RING_ACCOUNTABLE.length)).toBeLessThan(14);
  });

  it('shows the key’s owner when the receipt records one, with the status of the key and of the agent as recorded', () => {
    const r = receiptFields(refusal)!;
    expect(r.accountable).toBe(false);
    expect(r.owner).toBeNull();
    expect(r.keyOwner).toBe('3KQ3JmhB4dHvroZDZX62qLLkJZxeJwaHUSdjeRGM7JyNHByfhw');
    expect(r.keyStatus).toBe('Active');
    expect(r.agentStatus).toBeNull();
    // the owner's address ends in "fhw" (the last three characters, as the card shortens every address)
    expect(keyOwnerLine(r)).toBe('3KQ3…fhw, key active, no active agent');
  });

  it('says an agent is revoked only when the receipt says so, and shows no owner when the receipt names none', () => {
    const base = receiptFields(refusal)!;
    expect(keyOwnerLine({ ...base, agentStatus: 'Revoked' })).toBe('3KQ3…fhw, key active, agent revoked');
    expect(keyOwnerLine({ ...base, keyOwner: null })).toBeNull();
    expect(keyOwnerLine({ ...base, accountable: true })).toBeNull();
    expect(keyOwnerLine({ ...base, keyStatus: null, agentStatus: null, reason: 'key_revoked' })).toBe(
      '3KQ3…fhw',
    );
  });

  it('says in one plain line what the refusal means, for each reason, and says nothing on an accountable receipt', () => {
    const r = receiptFields(refusal)!;
    expect(verdictMeaning(r)).toMatch(/no active agent stands behind it/);
    expect(verdictMeaning(r)).toMatch(/owner is on the record/);
    expect(verdictMeaning({ ...r, keyOwner: null })).not.toMatch(/owner shown/);
    for (const reason of ['key_not_bound', 'key_revoked', 'owner_mismatch', 'mandate_violation', 'unknown'])
      expect(verdictMeaning({ ...r, reason, keyOwner: null })?.length, reason).toBeGreaterThan(30);
    expect(verdictMeaning(receiptFields(payment)!)).toBeNull();
    for (const line of [verdictMeaning(r), keyOwnerLine(r), RING_REFUSED, RING_ACCOUNTABLE])
      expect(line?.includes(DASH)).toBe(false);
  });

  it('reads the owner of an accountable receipt as before', () => {
    const p = receiptFields(payment)!;
    expect(p.owner).toBe('3KQ3JmhB4dHvroZDZX62qLLkJZxeJwaHUSdjeRGM7JyNHByfhw');
    expect(p.keyOwner).toBe(p.owner);
    expect(keyOwnerLine(p)).toBeNull();
  });
});

describe('the mark of the last step on the rail and the strip', () => {
  const done: UiStatus = 'done';

  it('is a stamp, not a cross, when the step ends in the refusal it was built for', () => {
    const j = refusedJourney('aa_not_accountable:key_bound_no_active_agent');
    expect(railMark('refusal', done, j)).toEqual({ status: 'done', stamp: true });
  });

  it('is the refusal mark (the cross) for a refusal for another reason, and plain for everything else', () => {
    expect(railMark('refusal', done, refusedJourney('aa_not_accountable:key_revoked'))).toEqual({
      status: 'refused',
      stamp: false,
    });
    expect(railMark('refusal', done, refusedJourney(null, 200))).toEqual({ status: 'done', stamp: false });
    expect(railMark('refusal', 'active', refusedJourney('key_bound_no_active_agent'))).toEqual({
      status: 'active',
      stamp: false,
    });
    expect(railMark('revoke', done, refusedJourney('key_bound_no_active_agent'))).toEqual({
      status: 'done',
      stamp: false,
    });
  });

  it('is drawn as a labelled seal impression in the verdict colour, not as a cross', () => {
    const rail = readFileSync(join(web, 'src/components/app/StepRail.tsx'), 'utf8');
    expect(rail).toContain('aria-label="Refused, as expected"');
    expect(rail).toContain('data-stamp="true"');
    // the cross (two diagonal strokes) is left for a refusal that was not expected
    const stampBlock = rail.slice(
      rail.indexOf('if (stamp)'),
      rail.indexOf('return (', rail.indexOf('if (stamp)') + 40),
    );
    expect(stampBlock).not.toContain('M4 4l8 8');
    const css = readFileSync(join(web, 'src/styles/app.css'), 'utf8');
    expect(css).toMatch(/\.rail__marker\[data-status='done'\]\s*\{[^}]*var\(--verdict\)/);
  });
});

describe('the live-run samples of the verifier (S5 and S6)', () => {
  const evidence = (f: string) => readFileSync(join(web, '../../evidence/live-run-2026-12-09', f));
  const listed = JSON.parse(readFileSync(join(web, 'public/samples/index.json'), 'utf8')) as {
    file: string;
    title: string;
    kind: string;
    source: string;
    origin?: string;
  }[];

  it('are the fifth and the sixth sample, labelled as from the live run on 9 December', () => {
    expect(listed).toHaveLength(6);
    const [s5, s6] = [listed[4]!, listed[5]!];
    for (const s of [s5, s6]) {
      expect(s.kind).toBe('receipt');
      expect(s.title).toMatch(/live run on 9 December/);
      expect(s.origin).toBe('live run, 9 December 2026');
    }
    expect(s5.source).toBe('evidence/live-run-2026-12-09/live-payment-receipt.json');
    expect(s6.source).toBe('evidence/live-run-2026-12-09/live-refusal-receipt.json');
    // the four before them are from the repository's tests and carry no origin
    for (const s of listed.slice(0, 4)) expect(s.origin).toBeUndefined();
  });

  it('are byte for byte the receipts of the evidence folder, which are the files the service sent', () => {
    expect(
      readFileSync(join(web, 'public/samples/live-run-payment.json')).equals(
        evidence('live-payment-receipt.json'),
      ),
    ).toBe(true);
    expect(
      readFileSync(join(web, 'public/samples/live-run-refusal.json')).equals(
        evidence('live-refusal-receipt.json'),
      ),
    ).toBe(true);
  });

  it('are receipts the card reads: a payment with its settlement, and a refusal with no settlement and the key’s owner', () => {
    const payment = receiptFields(JSON.parse(evidence('live-payment-receipt.json').toString('utf8')))!;
    const refusal = receiptFields(JSON.parse(evidence('live-refusal-receipt.json').toString('utf8')))!;
    expect(payment.accountable).toBe(true);
    expect(payment.settlementTx).toBe('0xd63abdbb2567840a8667305950c727a64c6c4145a3a678a999964eb03fd6e25f');
    expect(refusal.accountable).toBe(false);
    expect(refusal.reason).toBe('key_bound_no_active_agent');
    expect(refusal.settlementTx).toBeNull();
    expect(keyOwnerLine(refusal)).not.toBeNull();
  });

  it('can be opened by id: the forwarder takes GET /receipts/<64 hex> and the verifier reads ?receipt= and loads it that way', () => {
    const forward = readFileSync(join(web, 'src/lib/forward.ts'), 'utf8');
    expect(forward).toMatch(/s\[0\] === 'receipts' && RECEIPT_ID\.test/);
    const verifier = readFileSync(join(web, 'src/components/app/VerifierApp.tsx'), 'utf8');
    expect(verifier).toContain("get('receipt')");
    expect(verifier).toContain('pay.fetchReceipt(id)');
    // it refuses an id that is not 64 hex, and a body whose id is not the one asked for
    expect(verifier).toContain('const RECEIPT_ID = /^[0-9a-f]{64}$/;');
    expect(verifier).toContain('.id !== id');
    // every receipt card of the app has the link, and the verifier's own result does not
    const card = readFileSync(join(web, 'src/components/app/ReceiptView.tsx'), 'utf8');
    expect(card).toContain('/app/verify?receipt=${f.id}');
    expect(verifier).toContain('openLink={false}');
  });
});

describe('one step at a time (the root of the duplicate "Transaction submitted")', () => {
  it('ignores a second press while a step is running, and runs the next one when it has ended, however it ended', async () => {
    const flight = createSingleFlight();
    let started = 0;
    let release: () => void = () => undefined;
    const slow = () =>
      new Promise<void>((resolve) => {
        started += 1;
        release = resolve;
      });
    // two presses in one task: the second does nothing
    const first = flight(slow);
    const second = flight(slow);
    expect(await second).toBe(false);
    expect(started).toBe(1);
    release();
    expect(await first).toBe(true);
    // after it ended, the next press runs
    const third = flight(() => Promise.resolve());
    expect(await third).toBe(true);
    // and after one that threw
    await expect(flight(() => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(await flight(() => Promise.resolve())).toBe(true);
  });

  it('is what every step of the case file runs through', () => {
    const text = readFileSync(join(web, 'src/components/app/case-context.tsx'), 'utf8');
    expect(text).toContain('useState(createSingleFlight)');
    expect(text).toMatch(/singleFlight\(async \(\) => \{\s+setBusy\(\{ step, text: first/);
  });

  it('shows the toast of a submitted transaction once per hash, by key, however it is raised', () => {
    const notify = readFileSync(join(web, 'src/components/app/notify.tsx'), 'utf8');
    expect(notify).toContain('if (!announce(toast.key)) return 0;');
    const context = readFileSync(join(web, 'src/components/app/case-context.tsx'), 'utf8');
    expect(context).toContain('...(toast.key ? { key: toast.key } : {})');
  });
});

describe('the landing header’s capsule and its button', () => {
  const css = readFileSync(join(web, 'src/styles/header.css'), 'utf8');

  it('gives the content one gap on every side, and the button the capsule’s radius minus that gap', () => {
    expect(css).toMatch(/--lh-g:\s*[\d.]+rem/);
    expect(css).toMatch(/--lh-btn:\s*[\d.]+rem/);
    expect(css).toContain('--lh-r: calc(var(--lh-btn) / 2 + var(--lh-g));');
    expect(css).toContain('--lh-r-btn: calc(var(--lh-r) - var(--lh-g));');
    // the compact bar: equal padding on all four sides (so the wordmark's left gap is the button's top, bottom and right gap)
    expect(css).toMatch(
      /\.lh\[data-compact='true'\] \.lh__bar \{[^}]*padding: var\(--lh-g\);[^}]*border-radius: var\(--lh-r\);/,
    );
    // the button follows: its radius in the capsule, and a transition of it in step with the header's own
    expect(css).toMatch(/\.lh\[data-compact='true'\] \.lh__cta \{[^}]*border-radius: var\(--lh-r-btn\);/);
    expect(css).toMatch(
      /\.lh\[data-ready='true'\] \.lh__cta \{[^}]*transition:[^}]*border-radius 0\.6s var\(--lh-ease\)/,
    );
    // and it is as tall as the variable says, so the gaps are exactly the gap
    expect(css).toMatch(/\.lh__cta \{[^}]*height: var\(--lh-btn\);/);
  });

  it('uses no 999px radius on the bar, which only shows its curve at the very end of the transition', () => {
    const bar = css.slice(css.indexOf('.lh__bar {'), css.indexOf('.lh__brand {'));
    expect(bar).not.toContain('999px');
    expect(css).toContain('border-radius: var(--lh-r);');
  });

  it('keeps the same radii on a phone, where the bar is a capsule from the start', () => {
    const phone = css.slice(css.indexOf('@media (max-width: 899px)'));
    expect(phone).toContain('padding: var(--lh-g);');
    expect(phone).toContain('border-radius: var(--lh-r);');
    expect(phone).toMatch(/\.lh \.lh__cta \{\s*border-radius: var\(--lh-r-btn\);/);
  });
});

describe('the words about what a receipt records', () => {
  it('does not say the receipt will record that a seller was not vouched for: it records who paid, not who was paid', () => {
    const text = readFileSync(join(web, 'src/components/app/case-context.tsx'), 'utf8');
    expect(text).not.toContain('The receipt will say so');
    expect(text).toContain('The receipt records who paid, not who was paid');
  });

  it('makes no claim in the app that a receipt "will" say, show or record anything', () => {
    const files = [
      'src/components/app/case-context.tsx',
      'src/components/app/Stage.tsx',
      'src/components/app/EvidenceColumn.tsx',
      'src/lib/app/case-model.ts',
      'src/lib/app/refusals.ts',
    ];
    for (const f of files) {
      const text = readFileSync(join(web, f), 'utf8');
      expect(text, f).not.toMatch(/receipt (?:will|would) (?:say|show|record|name|state)/i);
    }
  });
});
