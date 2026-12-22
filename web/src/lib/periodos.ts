// Comparación entre un mes y el anterior con períodos equivalentes. Cálculo puro: la fecha de hoy llega como parámetro.
import { shiftMonth } from '../components/ui';

export type Dated = { date: string; amount: number };

const NAMES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

export function daysIn(month: string): number {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** "noviembre", o "noviembre de 2025" si el año no es el de referencia. */
export function monthName(month: string, year: string): string {
  const name = NAMES[Number(month.slice(5, 7)) - 1] ?? month;
  return month.slice(0, 4) === year ? name : `${name} de ${month.slice(0, 4)}`;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
export const sum = (rows: readonly Dated[]): number => round2(rows.reduce((a, r) => a + r.amount, 0));

export type PeriodComparison = {
  month: string;
  previousMonth: string;
  /** Último día incluido en cada mes. */
  day: number;
  previousDay: number;
  /** El mes elegido está en curso: los dos meses se cortan en el mismo día. */
  partial: boolean;
  now: number;
  previous: number;
  diff: number;
  /** null si el período anterior suma cero. */
  pct: number | null;
};

/** Corte de cada mes. null si el mes elegido todavía no empezó. */
export function periodCut(month: string, today: string): { previousMonth: string; day: number; previousDay: number; partial: boolean } | null {
  const current = today.slice(0, 7);
  if (month > current) return null;
  const previousMonth = shiftMonth(month, -1);
  const last = daysIn(month);
  const day = month === current ? Math.min(last, Number(today.slice(8, 10))) : last;
  const partial = day < last;
  return { previousMonth, day, previousDay: partial ? Math.min(day, daysIn(previousMonth)) : daysIn(previousMonth), partial };
}

export function upTo<T extends { date: string }>(rows: readonly T[], month: string, day: number): T[] {
  const limit = `${month}-${String(day).padStart(2, '0')}`;
  return rows.filter((r) => r.date.slice(0, 7) === month && r.date.slice(0, 10) <= limit);
}

/** Compara un mes con el anterior. null si es futuro o si el anterior no tiene nada cargado: cero puede ser un mes sin cargar. */
export function comparePeriods(rows: readonly Dated[], month: string, today: string): PeriodComparison | null {
  const cut = periodCut(month, today);
  if (!cut || !rows.some((r) => r.date.slice(0, 7) === cut.previousMonth)) return null;
  const now = sum(upTo(rows, month, cut.day));
  const previous = sum(upTo(rows, cut.previousMonth, cut.previousDay));
  const diff = round2(now - previous);
  return { month, ...cut, now, previous, diff, pct: previous > 0 ? Math.round((diff / previous) * 100) : null };
}

/** Total acumulado por día, del 1 a `day`. */
export function cumulative(rows: readonly Dated[], month: string, day: number): number[] {
  const out = Array.from({ length: day }, () => 0);
  for (const r of upTo(rows, month, day)) out[Number(r.date.slice(8, 10)) - 1]! += r.amount;
  let total = 0;
  return out.map((n) => (total = round2(total + n)));
}

/** "1 al 21 de noviembre", o el mes completo. */
export function periodText(month: string, day: number, partial: boolean, year: string): string {
  return partial ? `1 al ${day} de ${monthName(month, year)}` : monthName(month, year);
}

/** Explica qué días entran en la comparación. */
export function periodNote(c: PeriodComparison, year: string): string {
  if (!c.partial) return `Comparo ${monthName(c.month, year)} completo (${c.day} días) con ${monthName(c.previousMonth, year)} completo (${c.previousDay} días).`;
  const cut = c.previousDay < c.day ? `${monthName(c.previousMonth, year)} completo (${c.previousDay} días)` : periodText(c.previousMonth, c.previousDay, true, year);
  return `El mes está en curso. Períodos comparados: ${periodText(c.month, c.day, true, year)} y ${cut}.`;
}
