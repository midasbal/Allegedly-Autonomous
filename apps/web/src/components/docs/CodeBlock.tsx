'use client';

import { useRef, useState } from 'react';

// A code block: our mono type, a title strip with the language and a copy button, and light highlighting that needs no library
// (strings, comments, flags and the keys of JSON; nothing is parsed). It scrolls sideways, so a long line never widens the page.

type Lang = 'bash' | 'json' | 'text' | 'ts';

const RULES: Record<Lang, { cls: string; re: RegExp }[]> = {
  bash: [
    { cls: 'c', re: /^#.*$/m },
    { cls: 's', re: /"[^"\n]*"|'[^'\n]*'/ },
    { cls: 'f', re: /(?<=\s)--?[A-Za-z][\w-]*/ },
    { cls: 'p', re: /^\$ |^pnpm |^allegedly /m },
  ],
  json: [
    { cls: 'k', re: /"[^"\n]*"(?=\s*:)/ },
    { cls: 's', re: /"[^"\n]*"/ },
    { cls: 'n', re: /\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?\b/ },
  ],
  ts: [
    { cls: 'c', re: /\/\/.*$/m },
    { cls: 's', re: /'[^'\n]*'|"[^"\n]*"|`[^`\n]*`/ },
    { cls: 'p', re: /\b(?:import|export|const|let|new|from|await|async|return|type|interface|function)\b/ },
  ],
  text: [],
};

/** Splits a line into [class | null, text] pieces by the first rule that matches, left to right. */
function pieces(source: string, lang: Lang): { cls: string | null; text: string }[] {
  const rules = RULES[lang];
  if (rules.length === 0) return [{ cls: null, text: source }];
  const out: { cls: string | null; text: string }[] = [];
  let rest = source;
  while (rest.length > 0) {
    let best: { cls: string; index: number; length: number } | null = null;
    for (const { cls, re } of rules) {
      const m = re.exec(rest);
      if (m && m[0].length > 0 && (best === null || m.index < best.index))
        best = { cls, index: m.index, length: m[0].length };
    }
    if (best === null) {
      out.push({ cls: null, text: rest });
      break;
    }
    if (best.index > 0) out.push({ cls: null, text: rest.slice(0, best.index) });
    out.push({ cls: best.cls, text: rest.slice(best.index, best.index + best.length) });
    rest = rest.slice(best.index + best.length);
  }
  return out;
}

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  return (
    <button
      type="button"
      className="dx-copy mono"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(
          () => {
            setDone(true);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => setDone(false), 1800);
          },
          () => setDone(false),
        );
      }}
    >
      {done ? 'Copied' : 'Copy'}
      <span className="visually-hidden"> {label}</span>
      <span className="visually-hidden" role="status" aria-live="polite">
        {done ? 'Copied to the clipboard.' : ''}
      </span>
    </button>
  );
}

export function CodeBlock({ code, lang, title }: { code: string; lang: Lang; title?: string }) {
  const text = code.replace(/\n$/, '');
  return (
    <figure className="dx-codeblock">
      <figcaption className="dx-codeblock__bar mono">
        <span>{title ?? (lang === 'text' ? 'OUTPUT' : lang.toUpperCase())}</span>
        <CopyButton text={text} label={`the code${title ? `: ${title}` : ''}`} />
      </figcaption>
      <pre className="dx-codeblock__pre" tabIndex={0}>
        <code>
          {text.split('\n').map((line, i, all) => (
            <span key={i}>
              {pieces(line, lang).map((p, j) =>
                p.cls === null ? (
                  p.text
                ) : (
                  <span key={j} className={`hl-${p.cls}`}>
                    {p.text}
                  </span>
                ),
              )}
              {i < all.length - 1 ? '\n' : ''}
            </span>
          ))}
        </code>
      </pre>
    </figure>
  );
}
