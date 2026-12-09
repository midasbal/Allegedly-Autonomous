'use client';

import { AnimatePresence } from 'motion/react';
import * as m from 'motion/react-m';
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
import { createAnnouncer, type NoticeKind } from '@/lib/app/case-model';

// One notification system for the whole app. Toasts say what happened (submitted, finalized, issued, copied) and leave by
// themselves; inline notices (below) sit in the stage and say what the visitor must do. Both have a type (info, success,
// warning, refusal), an icon, a title, one sentence and, where there is one, an action.

export interface NoticeAction {
  label: string;
  href?: string;
  external?: boolean;
  onClick?: () => void;
}

export interface ToastInput {
  kind: NoticeKind;
  title: string;
  body: string;
  action?: NoticeAction;
  /** a key that identifies what the toast says (for example "submitted:<hash>"): a second toast with the same key is not shown */
  key?: string;
}

interface ToastItem extends ToastInput {
  id: number;
}

interface Notify {
  push: (toast: ToastInput) => number;
  dismiss: (id: number) => void;
}

const NotifyContext = createContext<Notify | null>(null);

export function useNotify(): Notify {
  const value = useContext(NotifyContext);
  if (value === null) throw new Error('useNotify needs a NotifyProvider');
  return value;
}

const MAX_TOASTS = 4;
/** How long a toast stays: a refusal or a warning stays longer, because it asks for a decision. */
const LIFETIME_MS: Record<NoticeKind, number> = { info: 5000, success: 6500, warning: 11000, refusal: 11000 };

export function NotifyProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const next = useRef(1);

  const [announce] = useState(createAnnouncer);

  const dismiss = useCallback((id: number) => setToasts((all) => all.filter((t) => t.id !== id)), []);
  const push = useCallback(
    (toast: ToastInput) => {
      // a toast with a key (the hash of a transaction) is shown once for the life of the page, whatever calls push and how often
      if (!announce(toast.key)) return 0;
      const id = next.current++;
      // the same toast twice in a row (a double press) is shown once
      setToasts((all) => {
        const top = all[0];
        if (top !== undefined && top.title === toast.title && top.body === toast.body) return all;
        return [{ ...toast, id }, ...all].slice(0, MAX_TOASTS);
      });
      return id;
    },
    [announce],
  );

  const value = useMemo(() => ({ push, dismiss }), [push, dismiss]);
  const calm = toasts.filter((t) => t.kind === 'info' || t.kind === 'success');
  const loud = toasts.filter((t) => t.kind === 'warning' || t.kind === 'refusal');

  return (
    <NotifyContext.Provider value={value}>
      {children}
      <div className="toasts" aria-label="Notifications">
        {/* info and success are announced politely; warnings and refusals interrupt */}
        <div className="toasts__group" role="status" aria-live="polite">
          <AnimatePresence initial={false}>
            {calm.map((t) => (
              <Toast key={t.id} toast={t} onDismiss={dismiss} />
            ))}
          </AnimatePresence>
        </div>
        <div className="toasts__group" role="alert" aria-live="assertive">
          <AnimatePresence initial={false}>
            {loud.map((t) => (
              <Toast key={t.id} toast={t} onDismiss={dismiss} />
            ))}
          </AnimatePresence>
        </div>
      </div>
    </NotifyContext.Provider>
  );
}

function Toast({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: number) => void }) {
  const [paused, setPaused] = useState(false);
  const left = useRef(LIFETIME_MS[toast.kind]);
  const started = useRef(0);

  // the clock runs while the toast is not hovered or focused, and it keeps what is left when it stops
  useEffect(() => {
    if (paused) return;
    started.current = Date.now();
    const timer = setTimeout(() => onDismiss(toast.id), left.current);
    const remaining = left.current;
    return () => {
      clearTimeout(timer);
      left.current = Math.max(1200, remaining - (Date.now() - started.current));
    };
  }, [paused, onDismiss, toast.id]);

  return (
    <m.div
      layout
      className="toast"
      data-kind={toast.kind}
      initial={{ opacity: 0, y: -10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, transition: { duration: 0.18 } }}
      transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <NoticeIcon kind={toast.kind} />
      <div className="toast__text">
        <p className="toast__title">{toast.title}</p>
        <p className="toast__body">{toast.body}</p>
        {toast.action ? <ActionLink action={toast.action} onDone={() => onDismiss(toast.id)} /> : null}
      </div>
      <button
        type="button"
        className="toast__close"
        aria-label={`Dismiss: ${toast.title}`}
        onClick={() => onDismiss(toast.id)}
      >
        <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
          <path d="M3 3l10 10M13 3L3 13" fill="none" stroke="currentColor" strokeWidth="1.4" />
        </svg>
      </button>
    </m.div>
  );
}

function ActionLink({ action, onDone }: { action: NoticeAction; onDone?: () => void }) {
  const className = 'notice__action mono';
  if (action.href !== undefined)
    return (
      <a
        className={className}
        href={action.href}
        {...(action.external ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
        onClick={onDone}
      >
        {action.label}
        {action.external ? <span className="visually-hidden"> (opens in a new tab)</span> : null}
      </a>
    );
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        action.onClick?.();
        onDone?.();
      }}
    >
      {action.label}
    </button>
  );
}

/** The four icons: square-framed line drawings, no fill. They take the colour of the kind. */
export function NoticeIcon({ kind }: { kind: NoticeKind }) {
  return (
    <span className="notice__icon" data-kind={kind} aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        width="22"
        height="22"
        focusable="false"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      >
        {kind === 'info' && (
          <>
            <rect x="3.5" y="3.5" width="17" height="17" />
            <path d="M12 11v6M12 7.5v.01" strokeLinecap="square" />
          </>
        )}
        {kind === 'success' && (
          <>
            <rect x="3.5" y="3.5" width="17" height="17" />
            <path d="M7.5 12.5l3 3 6-7" strokeLinecap="square" />
          </>
        )}
        {kind === 'warning' && (
          <>
            <path d="M12 3.5l9 16H3z" strokeLinejoin="miter" />
            <path d="M12 10v4.5M12 17v.01" strokeLinecap="square" />
          </>
        )}
        {kind === 'refusal' && (
          <>
            <rect x="3.5" y="3.5" width="17" height="17" />
            <rect x="6" y="6" width="12" height="12" strokeWidth="0.8" />
            <path d="M9.5 9.5l5 5M14.5 9.5l-5 5" strokeLinecap="square" />
          </>
        )}
      </svg>
    </span>
  );
}

/**
 * An inline notice: what the visitor has to act on, in the stage. The title says what is wrong, the sentence says what to do,
 * and an action is offered where this page can do something about it. Warnings and refusals are announced as alerts.
 */
export function Notice({
  kind,
  title,
  body,
  action,
  code,
}: {
  kind: NoticeKind;
  title: string;
  body: string;
  action?: NoticeAction;
  /** the reason code, shown small, for support and for the tests */
  code?: string;
}) {
  return (
    <div
      className="notice"
      data-kind={kind}
      role={kind === 'warning' || kind === 'refusal' ? 'alert' : 'status'}
    >
      <NoticeIcon kind={kind} />
      <div className="notice__text">
        <p className="notice__title">{title}</p>
        <p className="notice__body">{body}</p>
        {action ? <ActionLink action={action} /> : null}
        {code ? <p className="notice__code mono">{code}</p> : null}
      </div>
    </div>
  );
}
