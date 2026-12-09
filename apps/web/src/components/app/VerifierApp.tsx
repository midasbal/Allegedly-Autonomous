'use client';

import { useEffect, useRef, useState } from 'react';
import { toAppError, type AppError } from '@/lib/app/errors';
import type { CheckLine } from '@/lib/app/journey';
import { noticeKind, replayToast } from '@/lib/app/case-model';
import { messageFor } from '@/lib/app/refusals';
import { MaskHeading } from '../MaskHeading';
import { Rule } from '../Rule';
import { SealMark } from '../SealMark';
import { Notice, useNotify } from './notify';
import { Checks, ReplayNotice } from './parts';
import { ReceiptView } from './ReceiptView';
import { Waiting } from './Waiting';

// The counterparty console: paste or load a receipt (or a dispute bundle) and replay it live, in this browser, from a Concordium
// node. No call goes to our service: the receipt is read here, the chain is read by the browser, and the verdict is derived here.

interface Sample {
  file: string;
  title: string;
  kind: 'receipt' | 'bundle';
  source: string;
}

type Outcome =
  | { kind: 'receipt'; receipt: unknown; ok: boolean; checks: CheckLine[]; relayed: number }
  | { kind: 'bundle'; ok: boolean; checks: CheckLine[]; scope: string; relayed: number };

const MAX_BYTES = 2_000_000;

export function VerifierApp() {
  const notify = useNotify();
  const [text, setText] = useState('');
  const [samples, setSamples] = useState<Sample[]>([]);
  const [source, setSource] = useState<string | null>(null);
  const [busy, setBusy] = useState<{ since: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<AppError | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void fetch('/samples/index.json')
      .then((r) => (r.ok ? r.json() : []))
      .then((list: Sample[]) => setSamples(list))
      .catch(() => setSamples([]));
  }, []);
  useEffect(() => {
    if (busy === null) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  const clear = () => {
    setOutcome(null);
    setError(null);
    setProblem(null);
  };

  const loadSample = async (file: string) => {
    clear();
    try {
      const response = await fetch(`/samples/${file}`);
      if (!response.ok) throw new Error('missing');
      setText(await response.text());
      setSource(samples.find((s) => s.file === file)?.source ?? file);
    } catch {
      setProblem('That sample could not be loaded.');
    }
  };

  const loadFile = async (file: File | undefined) => {
    if (file === undefined) return;
    if (file.size > MAX_BYTES) {
      setProblem('That file is larger than 2 MB. Receipts are a few kilobytes and bundles a few hundred.');
      return;
    }
    clear();
    setText(await file.text());
    setSource(file.name);
  };

  const replay = async () => {
    clear();
    if (text.length > MAX_BYTES) {
      setProblem('That is larger than 2 MB.');
      return;
    }
    setBusy({ since: Date.now() });
    try {
      const [rep, chain] = await Promise.all([import('@/lib/app/replay'), import('@/lib/app/chain')]);
      const parsed = rep.classify(text);
      if (parsed.kind === 'unknown') {
        setProblem(parsed.why);
        return;
      }
      const reader = chain.makeReader();
      if (parsed.kind === 'receipt') {
        const report = await rep.replayReceipt(parsed.value, reader);
        setOutcome({
          kind: 'receipt',
          receipt: parsed.value,
          ok: report.ok,
          checks: report.checks as CheckLine[],
          relayed: chain.relayReadsOf(reader),
        });
        notify.push(replayToast('Replay', { ok: report.ok, checks: report.checks as CheckLine[] }));
      } else {
        const report = await rep.replayBundle(parsed.value, reader);
        setOutcome({
          kind: 'bundle',
          ok: report.ok,
          checks: report.checks as CheckLine[],
          scope: report.scope,
          relayed: chain.relayReadsOf(reader),
        });
        notify.push(replayToast('Bundle replay', { ok: report.ok, checks: report.checks as CheckLine[] }));
      }
    } catch (e) {
      setError(toAppError(e, 'replay_failed'));
    } finally {
      setBusy(null);
    }
  };

  const seconds = busy === null ? 0 : Math.round((now - busy.since) / 1000);
  const message = error ? messageFor(error.reason) : null;

  return (
    <div className="vf">
      <header className="vf__head">
        <p className="stage__tag mono">
          <span>VERIFIER</span>
          <span className="stage__of">NO ACCOUNT NEEDED</span>
        </p>
        <MaskHeading
          as="h1"
          className="stage__title display"
          lines={['Verify a', 'receipt.']}
          duration={0.7}
        />
        <Rule className="stage__rule" delay={0.35} />
        <p className="stage__sentence">
          Replay a receipt or a dispute bundle against Concordium, in this browser. Nothing is sent to us: the
          page reads the chain itself and derives the verdict again. A pass means the receipt agrees with the
          registries it names, not that those are the right registries.
        </p>
      </header>

      <div className="vf__grid">
        <section className="vf__in" aria-label="The receipt to verify">
          <label htmlFor="receipt-text" className="vf__label mono">
            A RECEIPT OR A DISPUTE BUNDLE (JSON)
          </label>
          <textarea
            id="receipt-text"
            className="vf__text mono"
            rows={9}
            spellCheck={false}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setSource(null);
            }}
            placeholder="Paste a receipt here, or pick one below."
          />
          <div className="stage__actions">
            <button
              type="button"
              className="btn btn--accent stage__button"
              onClick={() => void replay()}
              disabled={busy !== null || text.trim() === ''}
            >
              Replay live from a Concordium node
              <span className="btn__arrow" aria-hidden="true">
                →
              </span>
            </button>
            <button
              type="button"
              className="btn stage__button"
              onClick={() => fileInput.current?.click()}
              disabled={busy !== null}
            >
              Load a file
            </button>
            <input
              ref={fileInput}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(e) => void loadFile(e.target.files?.[0])}
            />
          </div>
          {source ? <p className="vf__source mono">Loaded: {source}</p> : null}

          {samples.length > 0 ? (
            <div className="vf__samples">
              <p className="vf__label mono">OR PICK A REAL ONE FROM THE REPOSITORY’S EVIDENCE</p>
              <ul className="vf__cards">
                {samples.map((s, i) => (
                  <li key={s.file}>
                    <button
                      type="button"
                      className="sample"
                      onClick={() => void loadSample(s.file)}
                      disabled={busy !== null}
                    >
                      <span className="sample__marks" aria-hidden="true" />
                      <span className="sample__head mono">
                        <span>EXHIBIT S{i + 1}</span>
                        <span>{s.kind === 'bundle' ? 'BUNDLE' : 'RECEIPT'}</span>
                      </span>
                      <span className="sample__title">{s.title}</span>
                      <span className="sample__source mono">{s.source}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>

        <section className="vf__out" aria-label="The result" aria-live="polite">
          {busy ? (
            <Waiting
              text="Making every chain read the receipt recorded again, from a Concordium node"
              seconds={seconds}
            />
          ) : null}
          {problem ? (
            <Notice
              kind="warning"
              title={problem}
              body="Check what was pasted, or pick one of the samples."
            />
          ) : null}
          {error && message ? (
            <Notice
              kind={noticeKind(error.reason)}
              title={message.title}
              body={message.next}
              code={`${error.reason}${error.detail ? `: ${error.detail}` : ''}`}
            />
          ) : null}
          {outcome ? (
            <div className="vf__result">
              {outcome.kind === 'receipt' ? (
                <ReceiptView receipt={outcome.receipt} replay={outcome.ok ? 'pass' : 'fail'} />
              ) : (
                <p className="vf__scope">{outcome.scope}</p>
              )}
              {outcome.ok ? null : <ReplayNotice replay={outcome} />}
              <Checks checks={outcome.checks} ok={outcome.ok} relayed={outcome.relayed} />
            </div>
          ) : !busy && !problem && !error ? (
            <div className="ev__empty vf__empty">
              <SealMark className="ev__seal" size="11rem" mark="var(--graphite)" />
              <p className="ev__empty-title">Nothing to verify yet.</p>
              <p className="ev__empty-body">
                Paste a receipt or pick a sample. The replay runs here, in your browser, against a Concordium
                node, and lists every check it makes.
              </p>
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}
