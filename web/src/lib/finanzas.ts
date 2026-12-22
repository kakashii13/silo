// Finanzas: formatos, comparación con el mes anterior y contexto para el panel de Silo.
// Todo se calcula con lo que la vista ya cargó. Los pedidos los hace la vista.
import type { SiloAnswer, SiloContext, SiloFact, SiloQuestion } from './contexto';
import { comparePeriods, cumulative, monthName, periodCut, periodNote, sum, upTo, type PeriodComparison } from './periodos';
import type { FinanzasOverview, FinanzasTransaction } from './types';

const ARS_FMT = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', maximumFractionDigits: 0 });
const ARS_DEC_FMT = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const USD_FMT = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function fmtArs(n: number | null | undefined, dec = false): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return (dec ? ARS_DEC_FMT : ARS_FMT).format(n);
}

export function fmtUsd(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  // "$" solo se confunde con pesos en la misma pantalla.
  return USD_FMT.format(n).replace('$', 'US$');
}

export function isUsdCur(currency: string): boolean {
  return ['USD', 'USDT', 'USDC', 'DAI'].includes(currency.toUpperCase());
}

export function fmtMoney(amount: number, currency: string): string {
  const c = currency.toUpperCase();
  return isUsdCur(c) ? `${fmtUsd(amount)}${c !== 'USD' ? ` ${c}` : ''}` : fmtArs(amount, true);
}

export const fmtDiff = (n: number): string => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtArs(Math.abs(n))}`;

// ---------------------------------------------------------------------------
// Gastos del mes y del anterior
// ---------------------------------------------------------------------------

/** Gastos de un mes tal como los devuelve la API. `complete` es false si no se llegaron a traer todos. */
export type MonthExpenses = { month: string; transactions: readonly FinanzasTransaction[]; complete: boolean };
export type ExpensePair = { current: MonthExpenses; previous: MonthExpenses };
export type Expense = { date: string; amount: number; category: string; description: string };

type Page = { transactions: FinanzasTransaction[]; has_more?: boolean };
const PAGE = 500;
const MAX_PAGES = 10;

export async function loadMonthExpenses(month: string, fetchPage: (limit: number, offset: number) => Promise<Page>): Promise<MonthExpenses> {
  const transactions: FinanzasTransaction[] = [];
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await fetchPage(PAGE, transactions.length);
    transactions.push(...page.transactions);
    if (!page.has_more || !page.transactions.length) return { month, transactions, complete: !page.has_more };
  }
  return { month, transactions, complete: false };
}

/** Mismo criterio que el resumen: gastos sin pendientes, en pesos al tipo de cambio guardado. */
export function toExpenses(list: readonly FinanzasTransaction[], usdRate: number): Expense[] {
  return list
    .filter((t) => t.kind === 'expense' && t.status !== 'pending')
    .map((t) => ({
      date: t.occurred_at.slice(0, 10),
      amount: Math.round((isUsdCur(t.currency) ? t.amount * usdRate : t.amount) * 100) / 100,
      category: t.category || 'Otros',
      description: t.description,
    }));
}

export type Spending = {
  /** Gastos del mes elegido y del anterior, ya filtrados por categoría. */
  rows: readonly Expense[];
  comparison: PeriodComparison;
  series: { now: number[]; previous: number[] };
  /** Todas las categorías con movimiento en alguno de los dos períodos. */
  byCategory: ReadonlyArray<{ category: string; now: number; previous: number; diff: number }>;
  /** Gasto confirmado con fecha posterior a hoy: está en el total del mes, no en la comparación. */
  later: number;
};

export type SpendingResult = { ok: true; value: Spending } | { ok: false; reason: string };

const MISMATCH = 'Los movimientos cargados no coinciden con el resumen. Actualizá para volver a comparar.';
const near = (a: number, b: number | undefined) => b !== undefined && Math.abs(a - b) <= 1;

/** Compara solo si el detalle suma lo mismo que el resumen en los dos meses. */
export function buildSpending(d: FinanzasOverview, pair: ExpensePair, category: string | null, today: string): SpendingResult {
  const cut = periodCut(d.month, today);
  if (!cut) return { ok: false, reason: 'El mes todavía no empezó.' };
  const year = today.slice(0, 4);
  if (pair.current.month !== d.month || pair.previous.month !== cut.previousMonth || !pair.current.complete || !pair.previous.complete) return { ok: false, reason: MISMATCH };
  const now = toExpenses(pair.current.transactions, d.settings.usd_rate);
  const previous = toExpenses(pair.previous.transactions, d.settings.usd_rate);
  const known = d.history.find((h) => h.month === cut.previousMonth);
  if (!near(sum(now), d.kpis.expense_month_ars) || !near(sum(previous), known?.expense_ars)) return { ok: false, reason: MISMATCH };
  if (!previous.length) return { ok: false, reason: `No hay gastos cargados en ${monthName(cut.previousMonth, year)} para comparar.` };

  const all = [...now, ...previous];
  const inCategory = (e: Expense) => category === null || e.category === category;
  const rows = all.filter(inCategory);
  const nowCut = upTo(all, d.month, cut.day);
  const previousCut = upTo(all, cut.previousMonth, cut.previousDay);
  const total = (list: readonly Expense[], c: string) => sum(list.filter((e) => e.category === c));
  const byCategory = [...new Set([...nowCut, ...previousCut].map((e) => e.category))]
    .map((c) => {
      const a = total(nowCut, c);
      const b = total(previousCut, c);
      return { category: c, now: a, previous: b, diff: Math.round((a - b) * 100) / 100 };
    })
    .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff));
  // El mes anterior tiene gastos: si la categoría no aparece, su gasto cargado es cero.
  const comparison = comparePeriods(rows, d.month, today) ?? { month: d.month, ...cut, now: sum(upTo(rows, d.month, cut.day)), previous: 0, diff: sum(upTo(rows, d.month, cut.day)), pct: null };
  return {
    ok: true,
    value: {
      rows,
      comparison,
      series: { now: cumulative(rows, d.month, cut.day), previous: cumulative(rows, cut.previousMonth, cut.previousDay) },
      byCategory,
      later: Math.round((sum(rows.filter((e) => e.date.startsWith(d.month))) - comparison.now) * 100) / 100,
    },
  };
}

// ---------------------------------------------------------------------------
// Contexto
// ---------------------------------------------------------------------------

const SOURCE = 'Movimientos confirmados y conciliados en Finanzas';
const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Respuesta con al menos un dato, o null. */
export function answer(text: string, facts: readonly SiloFact[], source: string, notes: readonly string[] = []): SiloAnswer | null {
  const [first, ...rest] = facts;
  const note = notes.filter(Boolean).join(' ');
  return first ? { text, facts: [first, ...rest], source, ...(note ? { note } : {}) } : null;
}

export function gastosContext(d: FinanzasOverview, spending: Spending | null, category: string | null, today: string): SiloContext {
  const year = today.slice(0, 4);
  const name = monthName(d.month, year);
  const prev = monthName(periodCut(d.month, today)?.previousMonth ?? d.month, year);
  const inCat = category ? ` en ${category}` : '';
  const c = spending?.comparison;
  const notes = c && spending
    ? [periodNote(c, year), spending.later > 0 ? `Dejo afuera ${fmtArs(spending.later)} con fecha posterior a hoy.` : '']
    : [];
  const questions: SiloQuestion[] = [];
  if (d.month <= today.slice(0, 7))
    questions.push({
      id: 'variacion',
      label: `¿Gasté más${inCat} que en ${prev}?`,
      keywords: ['gasto', 'diferencia', 'comparar', 'aumento', 'anterior'],
      answer: () => {
        if (!c) return null;
        const same = c.partial ? `en el mismo período de ${prev}` : `en ${prev}`;
        const text = c.diff === 0 ? `Gastaste lo mismo${inCat} que ${same}.` : `Gastaste ${fmtArs(Math.abs(c.diff))} ${c.diff > 0 ? 'más' : 'menos'}${inCat} que ${same}${c.pct === null ? '' : ` (${c.pct > 0 ? '+' : ''}${c.pct} %)`}.`;
        return answer(text, [{ label: capital(name), value: fmtArs(c.now) }, { label: capital(prev), value: fmtArs(c.previous) }], SOURCE, notes);
      },
    });
  if (category === null) {
    if (questions.length)
      questions.push({
        id: 'cambios',
        label: '¿Qué categorías cambiaron más?',
        keywords: ['suba', 'subio', 'bajo', 'rubro', 'explica'],
        answer: () => {
          const moved = spending?.byCategory.filter((x) => x.diff !== 0) ?? [];
          const [top] = moved;
          if (!spending) return null;
          if (!top) return answer('Ninguna categoría cambió.', [{ label: 'Categorías revisadas', value: String(spending.byCategory.length) }], SOURCE, notes);
          return answer(
            `El mayor cambio es ${top.category}: pasó de ${fmtArs(top.previous)} a ${fmtArs(top.now)}.`,
            moved.slice(0, 4).map((x) => ({ label: x.category, value: fmtDiff(x.diff) })),
            SOURCE,
            [...notes, moved.length > 4 ? `Se muestran 4 de ${moved.length} categorías con cambios.` : ''],
          );
        },
      });
    questions.push({
      id: 'mayores',
      label: '¿En qué categorías gasté más?',
      keywords: ['mayor', 'principal', 'plata'],
      answer: () => {
        const list = d.categories.filter((x) => x.spent_ars > 0);
        return list[0]
          ? answer(`La mayor es ${list[0].category}.`, list.slice(0, 4).map((x) => ({ label: x.category, value: fmtArs(x.spent_ars) })), `Categorías de ${name} en Finanzas`, [`Total del mes: ${fmtArs(d.kpis.expense_month_ars)}.`])
          : null;
      },
    });
  } else {
    questions.push({
      id: 'movimientos',
      label: `¿Cuáles fueron los gastos más grandes en ${category}?`,
      keywords: ['mayor', 'movimientos', 'compras'],
      answer: () => {
        const list = spending?.rows.filter((e) => e.date.startsWith(d.month)).sort((a, b) => b.amount - a.amount) ?? [];
        return list[0]
          ? answer(`El más grande es ${list[0].description}.`, list.slice(0, 4).map((e) => ({ label: `${e.description} · ${Number(e.date.slice(8))}/${Number(e.date.slice(5, 7))}`, value: fmtArs(e.amount) })), SOURCE, [
              list.length > 4 ? `Se muestran 4 de ${list.length} gastos de ${name}.` : '',
            ])
          : null;
      },
    });
    const cat = d.categories.find((x) => x.category === category);
    const budget = cat?.budget_ars;
    if (cat && budget)
      questions.push({
        id: 'presupuesto',
        label: `¿Cuánto me queda del presupuesto de ${category}?`,
        keywords: ['limite', 'queda'],
        answer: () => {
          const left = budget - cat.spent_ars;
          return answer(left >= 0 ? `Quedan ${fmtArs(left)}.` : `Te pasaste por ${fmtArs(-left)}.`, [{ label: 'Presupuesto', value: fmtArs(budget) }, { label: 'Gastado', value: fmtArs(cat.spent_ars) }], `Presupuestos y gastos de ${name} en Finanzas`);
        },
      });
  }
  const pending = d.pending_summary.month_count;
  return {
    key: JSON.stringify(['gastos', d.month, category]),
    area: 'personal',
    title: capital(name),
    detail: category ?? 'Todos los gastos',
    questions,
    limits: [
      'Muestro qué cambió, no por qué.',
      `No cuento transferencias, pagos de tarjeta ni pendientes${pending ? ` (${pending} en el mes)` : ''}.`,
      'Los dólares se pasan a pesos con el tipo de cambio guardado, no con el de cada fecha.',
    ],
  };
}

export function cuotasContext(d: FinanzasOverview, today: string): SiloContext {
  const next = d.installment_projection.slice(0, 3);
  const year = today.slice(0, 4);
  return {
    key: `cuotas:${d.month}`,
    area: 'personal',
    title: 'Tarjetas y cuotas',
    detail: `Después de ${monthName(d.month, year)}`,
    limits: ['Solo conozco las cuotas cargadas o proyectadas en Finanzas.'],
    questions: [
      {
        id: 'cuotas',
        label: '¿Cuánto tengo en cuotas los próximos tres meses?',
        keywords: ['debo', 'deuda', 'pagar', 'proyeccion'],
        answer: () => {
          const count = next.reduce((a, p) => a + p.count, 0);
          return count ? answer(`Suman ${fmtArs(next.reduce((a, p) => a + p.total_ars, 0))} en ${count} ${count === 1 ? 'cuota' : 'cuotas'}.`, next.map((p) => ({ label: capital(monthName(p.month, year)), value: fmtArs(p.total_ars) })), 'Cuotas registradas en Finanzas') : null;
        },
      },
    ],
  };
}

export function carteraContext(d: FinanzasOverview): SiloContext {
  const share = (id: string, label: string, keywords: string[], list: FinanzasOverview['portfolio_breakdown']['by_platform']): SiloQuestion => ({
    id,
    label,
    keywords,
    answer: () => {
      const slices = list.filter((s) => s.usd > 0);
      const dates = d.positions.map((p) => p.updated_at.slice(0, 10)).sort();
      return slices[0]
        ? answer(`La mayor parte está en ${slices[0].label}: ${slices[0].pct} %.`, slices.slice(0, 5).map((s) => ({ label: s.label, value: `${fmtUsd(s.usd)} · ${s.pct} %` })), 'Posiciones cargadas en Finanzas', [
            dates[0] ? `La posición con datos más viejos se actualizó el ${dates[0]}.` : '',
          ])
        : null;
    },
  });
  return {
    key: 'cartera',
    area: 'personal',
    title: 'Inversiones',
    detail: 'Posiciones actuales, sin importar el mes',
    limits: ['Uso los precios guardados. No consulto cotizaciones ni recomiendo inversiones.'],
    questions: [
      share('plataforma', '¿Cómo se reparte por plataforma?', ['broker', 'donde'], d.portfolio_breakdown.by_platform),
      share('tipo', '¿Cómo se reparte por tipo de activo?', ['diversificada', 'clase'], d.portfolio_breakdown.by_asset_type),
    ],
  };
}

export function cuentasContext(d: FinanzasOverview): SiloContext {
  return {
    key: `cuentas:${d.month}`,
    area: 'personal',
    title: 'Cuentas',
    detail: `Saldos al ${d.cutoff_date}`,
    limits: ['Los saldos salen del saldo inicial y los movimientos cargados. No consulto a los bancos.'],
    questions: [
      {
        id: 'disponible',
        label: '¿Cuánto tengo disponible?',
        keywords: ['saldo', 'plata', 'cuentas'],
        answer: () => {
          const active = d.accounts.filter((a) => a.active);
          return active.length ? answer(`Tenés ${fmtArs(d.kpis.available_ars)} disponibles.`, active.slice(0, 6).map((a) => ({ label: a.name, value: fmtMoney(a.balance, a.currency) })), 'Saldos por cuenta en Finanzas', [
                active.length > 6 ? `Se muestran 6 de ${active.length} cuentas.` : '',
                d.kpis.mp_reserve_ars > 0 ? `La reserva de ${fmtArs(d.kpis.mp_reserve_ars)} ${d.settings.mp_reserve.include_in_available ? 'está incluida en el disponible' : 'no está en el disponible'}.` : '',
              ]) : null;
        },
      },
    ],
  };
}
