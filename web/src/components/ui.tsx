// Primitivas de UI (botones, badges, segmentados, estados vacíos).
import type { LucideIcon } from 'lucide-react';
import { Loader2 } from 'lucide-react';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { Kind, Scope } from '../lib/types';
import { Bell, Briefcase, Check, FileText, Home, Lightbulb, ListChecks, StickyNote } from 'lucide-react';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';
type Size = 'sm' | 'md';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-fg text-canvas hover:opacity-90 border border-transparent shadow-sm',
  secondary: 'silo-card text-fg hover:bg-hover/75',
  ghost: 'bg-transparent text-fg-2 border border-transparent hover:bg-hover/75 hover:text-fg',
  danger: 'bg-transparent text-danger border border-transparent hover:bg-danger/10',
};
const SIZES: Record<Size, string> = {
  sm: 'h-8 px-3 text-[0.82rem] gap-1.5 rounded-xl',
  md: 'h-9 px-3.5 text-[0.9rem] gap-2 rounded-xl',
};

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: Variant;
  size?: Size;
  icon?: LucideIcon;
  loading?: boolean;
};

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon: Icon, loading, className, children, type = 'button', disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={cx(
        'inline-flex shrink-0 items-center justify-center font-medium whitespace-nowrap transition-colors select-none disabled:opacity-50',
        VARIANTS[variant],
        SIZES[size],
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : Icon ? <Icon className="size-4" aria-hidden /> : null}
      {children}
    </button>
  );
});

export const IconButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { icon: LucideIcon; label: string; active?: boolean; size?: Size }>(
  function IconButton({ icon: Icon, label, active, className, size = 'md', type = 'button', ...rest }, ref) {
    return (
      <button
        ref={ref}
        type={type}
        title={label}
        aria-label={label}
        className={cx(
          'inline-flex shrink-0 items-center justify-center rounded-lg text-fg-2 transition-colors hover:bg-hover hover:text-fg disabled:opacity-50',
          size === 'sm' ? 'size-7' : 'size-9',
          active && 'bg-hover text-fg',
          className,
        )}
        {...rest}
      >
        <Icon className={size === 'sm' ? 'size-3.5' : 'size-[18px]'} aria-hidden />
      </button>
    );
  },
);

export function Badge({ children, tone = 'neutral', icon: Icon, className, title }: { children: ReactNode; tone?: 'neutral' | 'accent' | 'warn' | 'danger' | 'ok' | 'work' | 'personal'; icon?: LucideIcon; className?: string; title?: string }) {
  const tones: Record<string, string> = {
    neutral: 'bg-surface-2 text-fg-2 border-line',
    accent: 'bg-accent/10 text-accent border-accent/25',
    warn: 'bg-warn/10 text-warn border-warn/25',
    danger: 'bg-danger/10 text-danger border-danger/25',
    ok: 'bg-ok/10 text-ok border-ok/25',
    work: 'bg-work/10 text-work border-work/25',
    personal: 'bg-personal/10 text-personal border-personal/25',
  };
  return (
    <span title={title} className={cx('inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-px text-[0.74rem] leading-5 font-medium', tones[tone], className)}>
      {Icon ? <Icon className="size-3 shrink-0" aria-hidden /> : null}
      <span className="truncate">{children}</span>
    </span>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label, size = 'md' }: { value: T; options: Array<{ value: T; label: ReactNode; title?: string; className?: string }>; onChange: (v: T) => void; label: string; size?: Size }) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-full border border-line bg-surface-2/85 p-0.5 backdrop-blur-md">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx(
            'inline-flex items-center gap-1.5 rounded-full font-medium whitespace-nowrap transition-colors',
            size === 'sm' ? 'h-7 px-2.5 text-[0.8rem]' : 'h-8 px-3 text-[0.85rem]',
            value === o.value ? 'bg-surface text-fg shadow-sm ring-1 ring-line' : 'text-fg-3 hover:text-fg',
            o.className,
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Pill({ active, onClick, children, title }: { active: boolean; onClick: () => void; children: ReactNode; title?: string }) {
  return (
    <button
      type="button"
      title={title}
      aria-pressed={active}
      onClick={onClick}
      className={cx(
        'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[0.82rem] font-medium whitespace-nowrap transition-colors',
        active ? 'border-accent/50 bg-surface text-fg ring-1 ring-accent/25' : 'border-line bg-surface text-fg-2 hover:border-line-strong hover:text-fg',
      )}
    >
      {children}
    </button>
  );
}

export function Empty({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <div className="silo-glass flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-line-strong/70 px-6 py-12 text-center">
      <div className="mb-1 grid size-11 place-items-center rounded-2xl border border-line bg-surface-2/80 text-accent">
        <Icon className="size-5" aria-hidden />
      </div>
      <p className="font-medium text-fg">{title}</p>
      {children ? <div className="max-w-sm text-sm text-fg-3">{children}</div> : null}
    </div>
  );
}

export function Loading({ label = 'Cargando…' }: { label?: string }) {
  return (
    <div className="flex items-center gap-2 py-10 text-sm text-fg-3" role="status">
      <Loader2 className="size-4 animate-spin" aria-hidden />
      {label}
    </div>
  );
}

export function ErrorBox({ children }: { children: ReactNode }) {
  return <div className="rounded-xl border border-danger/30 bg-danger/8 px-4 py-3 text-sm text-danger">{children}</div>;
}

export function SectionHead({ title, count, tone, children }: { title: string; count?: number; tone?: 'danger'; children?: ReactNode }) {
  return (
    <div className="mb-2.5 flex items-center gap-2">
      <h2 className={cx('text-[0.78rem] font-semibold tracking-wider uppercase', tone === 'danger' ? 'text-danger' : 'text-fg-3')}>{title}</h2>
      {count !== undefined ? (
        <span
          className={cx(
            'rounded-full px-2 py-px text-[0.72rem] font-semibold tabular-nums',
            tone === 'danger' ? 'bg-danger/12 text-danger' : 'bg-surface-2 text-fg-3',
          )}
        >
          {count}
        </span>
      ) : null}
      {children}
    </div>
  );
}

export const KIND_ICONS: Record<Kind, LucideIcon> = { task: ListChecks, reminder: Bell, idea: Lightbulb, note: StickyNote, doc: FileText };
export const SCOPE_ICONS: Record<Scope, LucideIcon> = { work: Briefcase, personal: Home };

export function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={cx('flex flex-col gap-1', className)}>
      <span className="text-[0.75rem] font-medium text-fg-3">{label}</span>
      {children}
    </label>
  );
}

/** Checkbox de selección múltiple (tarjetas en modo selección). */
export function SelectBox({ checked, label, onToggle, className }: { checked: boolean; label: string; onToggle: () => void; className?: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={`Seleccionar: ${label}`}
      data-select-box
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      onKeyDown={(e) => e.stopPropagation()}
      className={cx(
        'mt-0.5 grid size-5 shrink-0 place-items-center rounded-md border-[1.5px] transition-colors',
        checked ? 'border-accent bg-accent text-accent-fg' : 'border-line-strong text-transparent hover:border-accent',
        className,
      )}
    >
      <Check className="size-3" strokeWidth={3} aria-hidden />
    </button>
  );
}
