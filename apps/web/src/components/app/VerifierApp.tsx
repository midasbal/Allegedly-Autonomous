'use client';

import { useEffect, useRef, useState } from 'react';
import { toAppError, type AppError } from '@/lib/app/errors';
import type { CheckLine } from '@/lib/app/journey';
import { messageFor } from '@/lib/app/refusals';
import { Checks, ErrorNote, Progress } from './parts';
import { ReceiptView } from './ReceiptView';

// The counterparty console: paste or load a receipt (or a dispute bundle) and replay it live, in this browser, from a Concordium
// node. No call goes to our service: the receipt is read here, the chain is read by the browser, and the verdict is derived here.

interface Sample {
  file: string;
  title: string;
  kind: 'receipt' | 'bundle';
  source: string;
}

type Outcome =
  | { kind: 'receipt'; receipt: unknown; ok: boolean; checks: CheckLine[] }
  | { kind: 'bundle'; ok: boolean; checks: CheckLine[]; scope: string };

const MAX_BYTES = 2_000_000;

export function VerifierApp() {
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

  const loadSample = async (file: string) => {
    setOutcome(null);
    setError(null);
    setProblem(null);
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
    setOutcome(null);
    setError(null);
    setProblem(null);
    setText(await file.text());
    setSource(file.name);
  };

  const replay = async () => {
    setOutcome(null);
    setError(null);
    setProblem(null);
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
        });
      } else {
        const report = await rep.replayBundle(parsed.value, reader);
        setOutcome({
          kind: 'bundle',
          ok: report.ok,
          checks: report.checks as CheckLine[],
          scope: report.scope,
        });
      }
    } catch (e) {
      setError(toAppError(e, 'replay_failed'));
    } finally {
      setBusy(null);
    }
  };

  const seconds = busy === null ? 0 : Math.round((now - busy.since) / 1000);

  return (
    <div className="verify">
      <div className="verify__input">
        <label htmlFor="receipt-text" className="mono verify__label">
          A receipt or a dispute bundle (JSON)
        </label>
        <textarea
          id="receipt-text"
          className="verify__text mono"
          rows={10}
          spellCheck={false}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            setSource(null);
          }}
          placeholder="Paste a receipt here, or load one below."
        />
        <div className="verify__actions">
          <button
            type="button"
            className="btn btn--accent btn--small"
            onClick={replay}
            disabled={busy !== null || text.trim() === ''}
          >
            Replay live from a Concordium node
          </button>
          <button
            type="button"
            className="btn btn--small"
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
        {samples.length > 0 ? (
          <fieldset className="verify__samples">
            <legend className="mono">Or pick a real one from the repository&rsquo;s evidence</legend>
            <ul>
              {samples.map((s) => (
                <li key={s.file}>
                  <button
                    type="button"
                    className="verify__sample"
                    onClick={() => void loadSample(s.file)}
                    disabled={busy !== null}
                  >
                    <span>{s.title}</span>
                    <span className="mono">{s.source}</span>
                  </button>
                </li>
              ))}
            </ul>
          </fieldset>
        ) : null}
        {source ? <p className="mono verify__source">Loaded: {source}</p> : null}
      </div>

      {busy ? (
        <Progress
          text="Making every chain read the receipt recorded again, from a Concordium node"
          seconds={seconds}
        />
      ) : null}
      {problem ? (
        <div className="note note--refused" role="alert">
          <p className="note__title">{problem}</p>
        </div>
      ) : null}
      <ErrorNote error={error ?? undefined} />
      {error ? <p className="muted">{messageFor(error.reason).next}</p> : null}

      {outcome ? (
        <div className="verify__result">
          {outcome.kind === 'receipt' ? (
            <ReceiptView receipt={outcome.receipt} replay={outcome.ok ? 'pass' : 'fail'} />
          ) : (
            <p className="note">{outcome.scope}</p>
          )}
          <Checks checks={outcome.checks} ok={outcome.ok} />
        </div>
      ) : null}
    </div>
  );
}
