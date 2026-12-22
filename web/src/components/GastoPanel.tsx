// Importe del mes y acumulado diario contra el mes anterior, hasta el mismo día.
import { Caja } from './Caja';
import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { fmtArs, type SpendingResult } from '../lib/finanzas';
import { monthName, periodText } from '../lib/periodos';
import { cx } from './ui';

const W = 640;
const H = 150;
const PAD = 8;

export function GastoPanel({ title, amount, result, failed, year }: { title: string; amount: string; result: SpendingResult | null; failed: boolean; year: string }) {
  const value = result?.ok ? result.value : null;
  const c = value?.comparison;
  const reason = failed ? 'No se pudieron cargar los movimientos para comparar. Actualizá para reintentar.' : result && !result.ok ? result.reason : null;
  return (
    <Caja mint>
      <p className="text-xs text-fg-3">{title}</p>
      <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <strong className="silo-amount">{amount}</strong>
        {c ? (
          <span className={cx('text-xs font-medium tabular-nums', c.diff > 0 ? 'text-amber' : c.diff < 0 ? 'text-accent' : 'text-fg-3')}>
            {c.diff === 0 ? 'Igual' : c.pct === null ? `${fmtArs(c.diff)} más` : `${c.pct > 0 ? '+' : ''}${c.pct} %`} vs. {periodText(c.previousMonth, c.previousDay, c.partial, year)}
          </span>
        ) : null}
      </div>
      {value ? <Trend key={`${title}`} value={value} year={year} /> : <p className="mt-2 text-xs text-fg-3" role="status">{reason ?? 'Comparando con el mes anterior…'}</p>}
      {value && value.later > 0 ? <p className="mt-2 text-xs text-fg-3">El importe incluye {fmtArs(value.later)} con fecha posterior a hoy. La comparación no.</p> : null}
    </Caja>
  );
}

function Trend({ value, year }: { value: Extract<SpendingResult, { ok: true }>['value']; year: string }) {
  const { series, comparison: c } = value;
  const [day, setDay] = useState<number | null>(null);
  const days = Math.max(series.now.length, series.previous.length);
  const max = Math.max(1, ...series.now, ...series.previous);
  const x = (d: number) => (days > 1 ? PAD + ((d - 1) / (days - 1)) * (W - PAD * 2) : W / 2);
  const y = (n: number) => H - PAD - (n / max) * (H - PAD * 2);
  const points = (list: number[]) => list.map((n, i) => `${x(i + 1).toFixed(1)},${y(n).toFixed(1)}`).join(' ');
  const at = Math.min(day ?? days, days);
  const valueAt = (list: number[]) => list[Math.min(at, list.length) - 1] ?? 0;
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const ratio = ((e.clientX - box.left) / box.width * W - PAD) / (W - PAD * 2);
    setDay(Math.min(days, Math.max(1, Math.round(ratio * (days - 1)) + 1)));
  };
  const key = (e: KeyboardEvent) => {
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 1, End: days }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setDay(Math.min(days, Math.max(1, next)));
  };
  const names = [monthName(c.month, year), monthName(c.previousMonth, year)] as const;
  const readout = `Día ${at}: ${names[0]} ${fmtArs(valueAt(series.now))}, ${names[1]} ${fmtArs(valueAt(series.previous))}`;
  return (
    <div className="mt-3">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="block h-auto w-full touch-pan-y text-accent"
        role="slider"
        tabIndex={0}
        aria-label="Gasto acumulado por día, comparado con el mes anterior"
        aria-valuemin={1}
        aria-valuemax={days}
        aria-valuenow={at}
        aria-valuetext={readout}
        onPointerMove={move}
        onPointerDown={move}
        onPointerLeave={() => setDay(null)}
        onKeyDown={key}
        onBlur={() => setDay(null)}
      >
        {[PAD, H / 2, H - PAD].map((g) => (
          <line key={g} x1={PAD} x2={W - PAD} y1={g} y2={g} stroke="var(--border)" vectorEffect="non-scaling-stroke" />
        ))}
        <polygon points={`${x(1)},${H - PAD} ${points(series.now)} ${x(series.now.length)},${H - PAD}`} fill="currentColor" opacity="0.12" />
        <polyline points={points(series.previous)} fill="none" stroke="var(--text-3)" strokeWidth="1.6" strokeDasharray="4 5" vectorEffect="non-scaling-stroke" />
        <polyline points={points(series.now)} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        {day !== null ? <line x1={x(at)} x2={x(at)} y1={PAD} y2={H - PAD} stroke="var(--text-3)" vectorEffect="non-scaling-stroke" /> : null}
        <circle cx={x(Math.min(at, series.now.length))} cy={y(valueAt(series.now))} r="5" fill="currentColor" stroke="var(--bg-elev)" strokeWidth="2" />
      </svg>
      <div className="mt-1.5 flex flex-wrap justify-between gap-x-4 gap-y-1 text-xs text-fg-3 tabular-nums">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded bg-accent" aria-hidden />
          <span className="capitalize">{names[0]}</span> {fmtArs(valueAt(series.now))}
        </span>
        <span>al día {at}</span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-4 border-t-2 border-dashed border-fg-3" aria-hidden />
          <span className="capitalize">{names[1]}</span> {fmtArs(valueAt(series.previous))}
        </span>
      </div>
    </div>
  );
}
