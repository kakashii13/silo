// Primitivas de UI del sistema visual V3. Uso y ejemplos en docs/UI-31.md.
import type { LucideIcon } from 'lucide-react';
import { ChevronLeft, ChevronRight, Loader2 } from 'lucide-react';
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import type { Kind, Scope } from '../lib/types';
import { Bell, Briefcase, Check, FileText, Home, Lightbulb, ListChecks, StickyNote } from 'lucide-react';

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

type Variant = 'primary' | 'accent' | 'secondary' | 'tint' | 'ghost' | 'danger';
type Size = 'sm' | 'md';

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
      className={cx('silo-btn', `silo-btn-${variant}`, size === 'sm' && 'silo-btn-sm', className)}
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
        data-active={active || undefined}
        className={cx('silo-icon-btn', size === 'sm' && 'silo-icon-btn-sm', className)}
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
    <div role="group" aria-label={label} className="silo-segmented">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          title={o.title}
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx('silo-segment', size === 'sm' && 'silo-segment-sm', o.className)}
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
      className="silo-chip"
    >
      {children}
    </button>
  );
}

export function Empty({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-line-strong px-6 py-10 text-center">
      <IconTile icon={Icon} className="mb-1" />
      <p className="font-semibold text-fg">{title}</p>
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
    <div className="mb-2.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
      <h2 className={cx('silo-section-title', tone === 'danger' && 'text-danger')}>{title}</h2>
      {count !== undefined ? <span className={cx('silo-count', tone === 'danger' && 'bg-danger/12 text-danger')}>{count}</span> : null}
      {children}
    </div>
  );
}

export const KIND_ICONS: Record<Kind, LucideIcon> = { task: ListChecks, reminder: Bell, idea: Lightbulb, note: StickyNote, doc: FileText };
export const SCOPE_ICONS: Record<Scope, LucideIcon> = { work: Briefcase, personal: Home };

export function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={cx('flex flex-col gap-1', className)}>
      <span className="silo-label">{label}</span>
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
        'grid shrink-0 place-items-center max-md:-my-3 max-md:-ml-2.5 max-md:size-11 md:mt-0.5 md:size-5 [@media(pointer:coarse)]:-my-3 [@media(pointer:coarse)]:-ml-2.5 [@media(pointer:coarse)]:size-11',
        className,
      )}
    >
      <span
        className={cx(
          'grid size-5 place-items-center rounded-md border-[1.5px] transition-colors',
          checked ? 'border-accent bg-accent text-accent-fg' : 'border-line-strong text-transparent hover:border-accent',
        )}
      >
        <Check className="size-3" strokeWidth={3} aria-hidden />
      </span>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Composición de vistas V3
// ---------------------------------------------------------------------------

/**
 * Encabezado de página. La barra superior ya muestra un h1 en casi todas las
 * vistas: usar level={1} solo donde no haya otro.
 */
export function PageHeader({ title, eyebrow, description, actions, level = 2, className }: { title: ReactNode; eyebrow?: ReactNode; description?: ReactNode; actions?: ReactNode; level?: 1 | 2; className?: string }) {
  const Heading = level === 1 ? 'h1' : 'h2';
  return (
    <div className={cx('silo-page-head', className)}>
      <div className="min-w-0">
        {eyebrow ? <p className="silo-eyebrow">{eyebrow}</p> : null}
        <Heading className="silo-title">{title}</Heading>
        {description ? <div className="mt-1.5 text-fg-3">{description}</div> : null}
      </div>
      {actions ? <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const MONTH_NAMES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

/** Suma meses a un período YYYY-MM. */
export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const n = y * 12 + (m - 1) + delta;
  return `${String(Math.floor(n / 12)).padStart(4, '0')}-${String((((n % 12) + 12) % 12) + 1).padStart(2, '0')}`;
}

/** "Diciembre", o "Diciembre 2025" si el año no es el de referencia. */
export function monthLabel(month: string, currentYear: string): string {
  const [y, m] = month.split('-') as [string, string];
  const name = MONTH_NAMES[Number(m) - 1] ?? month;
  return y === currentYear ? name : `${name} ${y}`;
}

/** Meses visibles, en orden: terminan en `end` salvo que el elegido quede afuera. */
export function visibleMonths(value: string, end: string, count: number): string[] {
  const last = value > end || value <= shiftMonth(end, -count) ? value : end;
  return Array.from({ length: count }, (_, i) => shiftMonth(last, i - count + 1));
}

function thisMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** Selector de mes (YYYY-MM): flechas, meses recientes y, con `jump`, un campo para ir a cualquiera. */
export function PeriodPicker({ value, onChange, label = 'Período', min, max, count = 3, jump = false, disabled = false, className }: { value: string; onChange: (month: string) => void; label?: string; min?: string; max?: string; count?: number; jump?: boolean; disabled?: boolean; className?: string }) {
  const now = thisMonth();
  const year = now.slice(0, 4);
  const allowed = (m: string) => MONTH_RE.test(m) && (!min || m >= min) && (!max || m <= max);
  const pick = (m: string) => {
    if (m !== value && allowed(m)) onChange(m);
  };
  const prev = shiftMonth(value, -1);
  const next = shiftMonth(value, 1);
  return (
    <div role="group" aria-label={label} className={cx('silo-period', className)}>
      <IconButton icon={ChevronLeft} size="sm" label="Mes anterior" disabled={disabled || !allowed(prev)} onClick={() => pick(prev)} />
      <div className="silo-period-months">
        {visibleMonths(value, max && max < now ? max : now, Math.max(1, count))
          .filter((m) => m === value || allowed(m))
          .map((m) => (
            <button key={m} type="button" className="silo-chip" aria-pressed={m === value} disabled={disabled} onClick={() => pick(m)}>
              {monthLabel(m, year)}
            </button>
          ))}
      </div>
      <IconButton icon={ChevronRight} size="sm" label="Mes siguiente" disabled={disabled || !allowed(next)} onClick={() => pick(next)} />
      {jump ? <input type="month" aria-label={`${label}: elegir mes`} className="input w-auto" value={value} min={min} max={max} disabled={disabled} onChange={(e) => pick(e.target.value)} /> : null}
    </div>
  );
}

export type Tone = 'accent' | 'amber' | 'violet' | 'neutral' | 'danger' | 'work';
const TONE_TEXT: Record<Tone, string> = {
  accent: 'text-accent',
  amber: 'text-amber',
  violet: 'text-violet',
  neutral: 'text-fg-3',
  danger: 'text-danger',
  work: 'text-work',
};

/** Ícono sobre un fondo tenue de su mismo color. Decorativo. */
export function IconTile({ icon: Icon, tone = 'accent', className }: { icon: LucideIcon; tone?: Tone; className?: string }) {
  return (
    <span className={cx('silo-tile', TONE_TEXT[tone], className)} aria-hidden>
      <Icon className="size-[18px]" />
    </span>
  );
}

/** Bloque con borde. `mint` destaca el dato principal de la vista: uno por pantalla. */
export function Panel({ title, actions, mint = false, className, children }: { title?: string; actions?: ReactNode; mint?: boolean; className?: string; children: ReactNode }) {
  return (
    <section className={cx('silo-panel', mint && 'silo-panel-mint', className)}>
      {title ? <SectionHead title={title}>{actions ? <div className="ml-auto flex items-center gap-2">{actions}</div> : null}</SectionHead> : null}
      {children}
    </section>
  );
}

type RowProps = {
  title: ReactNode;
  meta?: ReactNode;
  icon?: LucideIcon;
  tone?: Tone;
  /** Dato a la derecha: importe, estado. */
  trailing?: ReactNode;
  selected?: boolean;
  className?: string;
  /** Contenido extra bajo el texto, sin elementos interactivos. */
  children?: ReactNode;
} & ({ href: string; onClick?: () => void } | { href?: undefined; onClick?: () => void });

/** Fila de lista. Es enlace con `href`, botón con `onClick` y texto sin ninguno. */
export function Row({ title, meta, icon, tone, trailing, selected, className, children, href, onClick }: RowProps) {
  const cls = cx('silo-row', className);
  const body = (
    <>
      {icon ? <IconTile icon={icon} tone={tone} /> : null}
      <span className="silo-row-body">
        <span className="silo-row-title">{title}</span>
        {meta ? <span className="silo-row-meta">{meta}</span> : null}
        {children}
      </span>
      {trailing !== undefined && trailing !== null ? <span className="silo-row-trailing">{trailing}</span> : null}
      {href !== undefined ? <ChevronRight className="size-4 shrink-0 text-fg-3" aria-hidden /> : null}
    </>
  );
  if (href !== undefined) {
    return (
      <a href={href} onClick={onClick} className={cls} data-selected={selected || undefined} aria-current={selected || undefined}>
        {body}
      </a>
    );
  }
  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={cls} data-selected={selected || undefined} aria-pressed={selected}>
        {body}
      </button>
    );
  }
  return (
    <div className={cls} data-selected={selected || undefined}>
      {body}
    </div>
  );
}

/** Barra de proporción. Con `max` inválido o cero queda vacía. */
export function Meter({ value, max = 100, label, tone = 'accent', className }: { value: number; max?: number; label: string; tone?: Tone; className?: string }) {
  const raw = max > 0 ? (value / max) * 100 : 0;
  const pct = Number.isFinite(raw) ? Math.min(100, Math.max(0, raw)) : 0;
  return (
    <span role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} className={cx('silo-meter', TONE_TEXT[tone], className)}>
      <span style={{ width: `${pct}%` }} />
    </span>
  );
}

/** Aviso en línea. Para errores de carga seguir usando ErrorBox. */
export function Notice({ tone = 'ok', icon: Icon, children, className }: { tone?: 'ok' | 'warn' | 'danger'; icon?: LucideIcon; children: ReactNode; className?: string }) {
  const tones = { ok: 'border-ok/30 bg-ok/8 text-ok', warn: 'border-warn/30 bg-warn/8 text-warn', danger: 'border-danger/30 bg-danger/8 text-danger' };
  return (
    <div role="status" className={cx('flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5 text-sm', tones[tone], className)}>
      {Icon ? <Icon className="size-4 shrink-0" aria-hidden /> : null}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
