'use client';

/**
 * Accessible interface primitives.
 *
 * Hand-built rather than pulled from a component library so every control has
 * a visible focus state, a real label, and one consistent set of design tokens.
 */
import {
  createContext, useCallback, useContext, useEffect, useId, useMemo, useRef,
  useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode,
  type SelectHTMLAttributes, type TextareaHTMLAttributes,
} from 'react';

export const cx = (...parts: (string | false | undefined | null)[]): string =>
  parts.filter(Boolean).join(' ');

/* ------------------------------------------------------------- button */

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'accent';
type Size = 'sm' | 'md' | 'lg';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-[var(--primary)] text-[var(--primary-ink)] hover:bg-[var(--primary-hover)] border-transparent',
  accent: 'bg-[var(--accent)] text-[var(--ink-inverse)] hover:opacity-90 border-transparent',
  secondary: 'bg-[var(--surface)] text-[var(--ink)] hover:bg-[var(--surface-2)] border-[var(--line-strong)]',
  ghost: 'bg-transparent text-[var(--ink-2)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)] border-transparent',
  danger: 'bg-[var(--danger)] text-white hover:opacity-90 border-transparent',
};

const SIZES: Record<Size, string> = {
  sm: 'text-[13px] px-3 py-1.5 gap-1.5',
  md: 'text-sm px-4 py-2.5 gap-2',
  lg: 'text-[15px] px-5 py-3 gap-2',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: ReactNode;
}

export function Button({
  variant = 'secondary', size = 'md', loading, icon, children, className, disabled, ...rest
}: ButtonProps) {
  return (
    <button
      {...rest}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        'inline-flex items-center justify-center rounded-[var(--radius-control)] border font-medium',
        'transition-colors duration-150 disabled:opacity-55 disabled:cursor-not-allowed',
        VARIANTS[variant], SIZES[size], className,
      )}
    >
      {loading ? <Spinner size={size === 'lg' ? 18 : 14} /> : icon}
      {children}
    </button>
  );
}

export function Spinner({ size = 16, label }: { size?: number; label?: string }) {
  return (
    <span role="status" aria-live="polite" className="inline-flex items-center gap-2">
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className="animate-spin">
        <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" opacity="0.25" />
        <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
      </svg>
      {label ? <span className="text-sm text-[var(--ink-3)]">{label}</span> : <span className="sr-only">Loading</span>}
    </span>
  );
}

/* --------------------------------------------------------------- card */

export function Card({
  children, className, as: Tag = 'div',
}: { children: ReactNode; className?: string; as?: 'div' | 'section' | 'article' | 'li' }) {
  return <Tag className={cx('card', className)}>{children}</Tag>;
}

export function CardHeader({
  title, description, action, level = 2,
}: { title: ReactNode; description?: ReactNode; action?: ReactNode; level?: 2 | 3 }) {
  const Heading = level === 2 ? 'h2' : 'h3';
  return (
    <div className="flex items-start justify-between gap-4 px-5 pt-5 pb-3">
      <div className="min-w-0">
        <Heading className="text-[15px] font-semibold text-[var(--ink)]">{title}</Heading>
        {description ? <p className="mt-1 text-[13px] leading-relaxed text-[var(--ink-3)]">{description}</p> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

/* -------------------------------------------------------------- badge */

type Tone = 'neutral' | 'primary' | 'accent' | 'warn' | 'danger' | 'simulated';

const TONES: Record<Tone, string> = {
  neutral: 'bg-[var(--neutral-soft)] text-[var(--ink-2)] border-[var(--line)]',
  primary: 'bg-[var(--primary-soft)] text-[var(--primary)] border-[var(--primary)]/25',
  accent: 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/25',
  warn: 'bg-[var(--warn-soft)] text-[var(--warn)] border-[var(--warn)]/25',
  danger: 'bg-[var(--danger-soft)] text-[var(--danger)] border-[var(--danger)]/25',
  simulated: 'bg-[var(--surface-3)] text-[var(--ink-2)] border-dashed border-[var(--line-strong)]',
};

export function Badge({
  children, tone = 'neutral', icon, title,
}: { children: ReactNode; tone?: Tone; icon?: ReactNode; title?: string }) {
  return (
    <span
      title={title}
      className={cx(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap',
        TONES[tone],
      )}
    >
      {icon}
      {children}
    </span>
  );
}

/**
 * Marks anything produced in demo mode.
 *
 * This is load-bearing, not decoration: a simulated AI answer or blockchain
 * transaction must never read as a live one.
 */
export function SimulatedBadge({ what = 'Simulated', title }: { what?: string; title?: string }) {
  return (
    <Badge
      tone="simulated"
      title={title ?? 'Produced in demo mode. Nothing here reached a live service or a blockchain.'}
      icon={
        <svg width="11" height="11" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="M8 1.5 14.5 13H1.5L8 1.5Z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
          <path d="M8 6.2v3.1M8 11.2h.01" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
        </svg>
      }
    >
      {what}
    </Badge>
  );
}

/* --------------------------------------------------------------- form */

export function Field({
  label, hint, error, children, required,
}: { label: string; hint?: ReactNode; error?: string; children: (id: string) => ReactNode; required?: boolean }) {
  const id = useId();
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-[13px] font-medium text-[var(--ink-2)]">
        {label}
        {required ? <span className="ml-1 text-[var(--danger)]" aria-hidden="true">*</span> : null}
      </label>
      <div aria-describedby={describedBy}>{children(id)}</div>
      {hint && !error ? <p id={`${id}-hint`} className="text-xs text-[var(--ink-3)]">{hint}</p> : null}
      {error ? <p id={`${id}-error`} role="alert" className="text-xs text-[var(--danger)]">{error}</p> : null}
    </div>
  );
}

/**
 * Shared control styling.
 *
 * Deliberately without a width: `w-full` here and `w-auto` at a call site have
 * equal specificity, so which one wins depends on the order Tailwind emits
 * them, not the order they are written. Width is set per usage instead.
 */
const CONTROL =
  'rounded-[var(--radius-control)] border border-[var(--line-strong)] bg-[var(--surface)] ' +
  'px-3 py-2.5 text-sm text-[var(--ink)] placeholder:text-[var(--ink-3)] ' +
  'transition-colors focus:border-[var(--focus)] disabled:opacity-60';

export const Input = (props: InputHTMLAttributes<HTMLInputElement>) => (
  <input {...props} className={cx(CONTROL, 'w-full', props.className)} />
);

export const Textarea = (props: TextareaHTMLAttributes<HTMLTextAreaElement>) => (
  <textarea {...props} className={cx(CONTROL, 'w-full min-h-24 resize-y', props.className)} />
);

/** Defaults to filling its container; pass `className="w-auto"` to shrink it. */
export const Select = ({ className, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) => (
  <select {...rest} className={cx(CONTROL, 'pr-8', className ?? 'w-full')} />
);

export function Checkbox({
  label, description, ...rest
}: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode; description?: ReactNode }) {
  const id = useId();
  return (
    <div className="flex gap-2.5">
      <input
        {...rest}
        id={id}
        type="checkbox"
        className="mt-0.5 h-4 w-4 shrink-0 rounded border-[var(--line-strong)] accent-[var(--primary)]"
      />
      <label htmlFor={id} className="text-[13px] leading-relaxed text-[var(--ink-2)]">
        <span className="font-medium text-[var(--ink)]">{label}</span>
        {description ? <span className="block text-[var(--ink-3)]">{description}</span> : null}
      </label>
    </div>
  );
}

/* --------------------------------------------------------------- tabs */

interface TabsContextValue { value: string; setValue: (v: string) => void; name: string }
const TabsContext = createContext<TabsContextValue | null>(null);

export function Tabs({
  value, onChange, children, className,
}: { value: string; onChange: (v: string) => void; children: ReactNode; className?: string }) {
  const name = useId();
  const context = useMemo(() => ({ value, setValue: onChange, name }), [value, onChange, name]);
  return (
    <TabsContext.Provider value={context}>
      <div className={className}>{children}</div>
    </TabsContext.Provider>
  );
}

export function TabList({ children, label }: { children: ReactNode; label: string }) {
  const ref = useRef<HTMLDivElement>(null);

  // Arrow keys move between tabs, which is what makes a tablist usable
  // without a mouse.
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;
    const tabs = Array.from(ref.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
    const index = tabs.findIndex((t) => t === document.activeElement);
    if (index < 0) return;
    event.preventDefault();
    const next =
      event.key === 'Home' ? 0
        : event.key === 'End' ? tabs.length - 1
          : event.key === 'ArrowRight' ? (index + 1) % tabs.length
            : (index - 1 + tabs.length) % tabs.length;
    tabs[next]?.focus();
    tabs[next]?.click();
  };

  return (
    <div
      ref={ref}
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
      className="flex gap-1 overflow-x-auto border-b border-[var(--line)] px-1"
    >
      {children}
    </div>
  );
}

export function Tab({ value, children, badge }: { value: string; children: ReactNode; badge?: ReactNode }) {
  const context = useContext(TabsContext);
  if (!context) throw new Error('Tab must be used inside Tabs');
  const selected = context.value === value;
  return (
    <button
      type="button"
      role="tab"
      id={`${context.name}-tab-${value}`}
      aria-selected={selected}
      aria-controls={`${context.name}-panel-${value}`}
      tabIndex={selected ? 0 : -1}
      onClick={() => context.setValue(value)}
      className={cx(
        'relative whitespace-nowrap px-3 py-2.5 text-[13px] font-medium transition-colors',
        selected ? 'text-[var(--primary)]' : 'text-[var(--ink-3)] hover:text-[var(--ink)]',
      )}
    >
      <span className="inline-flex items-center gap-1.5">{children}{badge}</span>
      {selected ? (
        <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-[var(--primary)]" aria-hidden="true" />
      ) : null}
    </button>
  );
}

export function TabPanel({ value, children, className }: { value: string; children: ReactNode; className?: string }) {
  const context = useContext(TabsContext);
  if (!context) throw new Error('TabPanel must be used inside Tabs');
  if (context.value !== value) return null;
  return (
    <div
      role="tabpanel"
      id={`${context.name}-panel-${value}`}
      aria-labelledby={`${context.name}-tab-${value}`}
      tabIndex={0}
      className={className}
    >
      {children}
    </div>
  );
}

/* ------------------------------------------------------- feedback bits */

export function EmptyState({
  title, description, action, icon,
}: { title: string; description?: ReactNode; action?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-14 text-center">
      {icon ? <div className="text-[var(--ink-3)]" aria-hidden="true">{icon}</div> : null}
      <h3 className="text-[15px] font-semibold text-[var(--ink)]">{title}</h3>
      {description ? (
        <p className="max-w-md text-[13px] leading-relaxed text-[var(--ink-3)]">{description}</p>
      ) : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}

export function Callout({
  tone = 'neutral', title, children, icon,
}: { tone?: Tone; title?: ReactNode; children: ReactNode; icon?: ReactNode }) {
  const toneClass = {
    neutral: 'bg-[var(--surface-2)] border-[var(--line)]',
    primary: 'bg-[var(--primary-soft)] border-[var(--primary)]/25',
    accent: 'bg-[var(--accent-soft)] border-[var(--accent)]/25',
    warn: 'bg-[var(--warn-soft)] border-[var(--warn)]/30',
    danger: 'bg-[var(--danger-soft)] border-[var(--danger)]/30',
    simulated: 'bg-[var(--surface-3)] border-dashed border-[var(--line-strong)]',
  }[tone];

  return (
    <div className={cx('rounded-[var(--radius-card)] border px-4 py-3', toneClass)}>
      <div className="flex gap-3">
        {icon ? <div className="mt-0.5 shrink-0" aria-hidden="true">{icon}</div> : null}
        <div className="min-w-0 space-y-1">
          {title ? <p className="text-[13px] font-semibold text-[var(--ink)]">{title}</p> : null}
          <div className="text-[13px] leading-relaxed text-[var(--ink-2)]">{children}</div>
        </div>
      </div>
    </div>
  );
}

export function ErrorNote({ error, retry }: { error: unknown; retry?: () => void }) {
  const message = error instanceof Error ? error.message : 'Something went wrong.';
  return (
    <Callout tone="danger" title="That did not work">
      <p>{message}</p>
      {retry ? (
        <Button size="sm" variant="secondary" className="mt-2" onClick={retry}>Try again</Button>
      ) : null}
    </Callout>
  );
}

export function ProgressBar({
  value, label, tone = 'accent', showValue = true,
}: { value: number; label?: string; tone?: 'accent' | 'primary' | 'warn'; showValue?: boolean }) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  const color = tone === 'accent' ? 'var(--accent)' : tone === 'warn' ? 'var(--warn)' : 'var(--primary)';
  return (
    <div className="space-y-1.5">
      {label || showValue ? (
        <div className="flex items-baseline justify-between text-[12px]">
          {label ? <span className="text-[var(--ink-3)]">{label}</span> : <span />}
          {showValue ? <span className="font-medium tabular-nums text-[var(--ink-2)]">{clamped}%</span> : null}
        </div>
      ) : null}
      <div
        role="progressbar"
        aria-valuenow={clamped}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label={label ?? 'Progress'}
        className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-3)]"
      >
        <div
          className="h-full rounded-full transition-[width] duration-500 ease-out"
          style={{ width: `${clamped}%`, background: color }}
        />
      </div>
    </div>
  );
}

/* -------------------------------------------------------------- modal */

export function Modal({
  open, onClose, title, description, children, footer, wide,
}: {
  open: boolean; onClose: () => void; title: string; description?: ReactNode;
  children: ReactNode; footer?: ReactNode; wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    const previous = document.activeElement as HTMLElement | null;
    // Move focus into the dialog so the keyboard lands somewhere sensible.
    ref.current?.querySelector<HTMLElement>('button, input, select, textarea, a[href]')?.focus();
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      previous?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <div
        className="absolute inset-0 bg-[var(--nav)]/55 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cx(
          'animate-rise relative m-0 max-h-[92vh] w-full overflow-y-auto rounded-t-[var(--radius-card)]',
          'border border-[var(--line)] bg-[var(--surface)] shadow-[var(--shadow-raised)]',
          'sm:m-4 sm:rounded-[var(--radius-card)]',
          wide ? 'sm:max-w-3xl' : 'sm:max-w-lg',
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-[var(--line)] px-5 py-4">
          <div>
            <h2 id={titleId} className="text-[15px] font-semibold text-[var(--ink)]">{title}</h2>
            {description ? <p className="mt-1 text-[13px] text-[var(--ink-3)]">{description}</p> : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-md p-1 text-[var(--ink-3)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
          >
            <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
              <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
          </button>
        </div>
        <div className="px-5 py-4">{children}</div>
        {footer ? (
          <div className="flex justify-end gap-2 border-t border-[var(--line)] px-5 py-3">{footer}</div>
        ) : null}
      </div>
    </div>
  );
}

/* -------------------------------------------------------------- toast */

interface Toast { id: number; message: string; tone: Tone }
const ToastContext = createContext<(message: string, tone?: Tone) => void>(() => {});
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const push = useCallback((message: string, tone: Tone = 'neutral') => {
    const id = Date.now() + Math.random();
    setToasts((current) => [...current, { id, message, tone }]);
    setTimeout(() => setToasts((current) => current.filter((t) => t.id !== id)), 5000);
  }, []);

  return (
    <ToastContext.Provider value={push}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        className="pointer-events-none fixed inset-x-0 bottom-4 z-[60] flex flex-col items-center gap-2 px-4"
      >
        {toasts.map((toast) => (
          <div
            key={toast.id}
            className={cx(
              'animate-rise pointer-events-auto max-w-md rounded-[var(--radius-control)] border px-4 py-2.5',
              'text-[13px] shadow-[var(--shadow-raised)]',
              TONES[toast.tone],
            )}
          >
            {toast.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

/* ------------------------------------------------------------ skeleton */

export const Skeleton = ({ className }: { className?: string }) => (
  <div className={cx('animate-pulse rounded-md bg-[var(--surface-3)]', className)} aria-hidden="true" />
);

export function LoadingPanel({ label = 'Loading' }: { label?: string }) {
  return (
    <div className="flex items-center justify-center gap-3 py-16 text-[var(--ink-3)]">
      <Spinner size={18} label={label} />
    </div>
  );
}
