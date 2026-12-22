// Períodos comparables, contexto de Finanzas y Compras, y render de los modales. Datos solo de prueba.
import { parseHTML } from 'linkedom';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Caja } from '../src/components/Caja';
import { GastoPanel } from '../src/components/GastoPanel';
import { catalogoContext, compareProduct, despensaContext, listaContext, pendingEstimate, productoContext, ticketsContext } from '../src/lib/compras';
import { answerOf, type SiloContext } from '../src/lib/contexto';
import { buildSpending, carteraContext, cuentasContext, cuotasContext, gastosContext, loadMonthExpenses, type ExpensePair } from '../src/lib/finanzas';
import { comparePeriods, cumulative, periodCut } from '../src/lib/periodos';
import type { ComprasOverview, ComprasPrice, ComprasProduct, ComprasStockItem, ComprasStore, FinanzasOverview, FinanzasTransaction } from '../src/lib/types';

const TODAY = '2026-12-21';
const ask = (c: SiloContext, id: string) => {
  const q = c.questions.find((x) => x.id === id);
  return q ? answerOf(q) : undefined;
};

describe('períodos', () => {
  it('corta los dos meses en el mismo día si el elegido está en curso', () => {
    expect(periodCut('2026-12', TODAY)).toEqual({ previousMonth: '2026-11', day: 21, previousDay: 21, partial: true });
    expect(periodCut('2026-03', '2026-03-30')).toMatchObject({ day: 30, previousDay: 28 });
    expect(periodCut('2026-12', '2026-12-31')).toMatchObject({ day: 31, previousDay: 30, partial: false });
    expect(periodCut('2026-01', TODAY)).toMatchObject({ previousMonth: '2025-12', day: 31, previousDay: 31, partial: false });
    expect(periodCut('2027-01', TODAY)).toBeNull();
  });
  it('no toma un mes sin datos como cero y no divide por cero', () => {
    expect(comparePeriods([{ date: '2026-12-01', amount: 5 }], '2026-12', TODAY)).toBeNull();
    expect(comparePeriods([{ date: '2026-12-01', amount: 5 }, { date: '2026-11-30', amount: 9 }], '2026-12', TODAY)).toMatchObject({ now: 5, previous: 0, pct: null });
  });
  it('acumula por día', () => {
    expect(cumulative([{ date: '2026-12-02', amount: 5 }, { date: '2026-12-04', amount: 1 }], '2026-12', 4)).toEqual([0, 5, 5, 6]);
  });
});

let id = 0;
const tx = (occurred_at: string, category: string, amount: number, over: Partial<FinanzasTransaction> = {}) =>
  ({ id: ++id, kind: 'expense', status: 'confirmed', currency: 'ARS', occurred_at, category, amount, description: `${category} ${amount}`, ...over }) as FinanzasTransaction;
const NOW = [tx('2026-12-02', 'Comida', 180), tx('2026-12-10', 'Servicios', 1, { currency: 'USD' }), tx('2026-12-28', 'Comida', 20), tx('2026-12-05', 'Comida', 999, { status: 'pending' })];
const PREV = [tx('2026-11-03', 'Comida', 100), tx('2026-11-04', 'Servicios', 60), tx('2026-11-29', 'Comida', 500)];
const pair = (now = NOW, previous = PREV): ExpensePair => ({
  current: { month: '2026-12', transactions: now, complete: true },
  previous: { month: '2026-11', transactions: previous, complete: true },
});
const overview = (over: Partial<FinanzasOverview> = {}): FinanzasOverview =>
  ({
    month: '2026-12', cutoff_date: '2026-12-31', settings: { usd_rate: 50, mp_reserve: { include_in_available: false } },
    kpis: { expense_month_ars: 250, available_ars: 900, mp_reserve_ars: 100 },
    history: [{ month: '2026-11', expense_ars: 660 }, { month: '2026-12', expense_ars: 250 }],
    categories: [{ category: 'Comida', spent_ars: 200, budget_ars: 150, pct: 133, over_budget: true }, { category: 'Servicios', spent_ars: 50, budget_ars: null, pct: null, over_budget: false }],
    pending_summary: { count: 1, month_count: 1 }, accounts: [{ id: 1, name: 'Caja', active: true, balance: 900, currency: 'ARS' }], positions: [],
    portfolio_breakdown: { by_platform: [], by_asset_type: [] },
    installment_projection: [{ month: '2027-01', total_ars: 40, count: 1 }, { month: '2027-02', total_ars: 0, count: 0 }],
    ...over,
  }) as unknown as FinanzasOverview;
const spend = (category: string | null = null, d = overview(), p = pair()) => {
  const r = buildSpending(d, p, category, TODAY);
  return r.ok ? r.value : null;
};

describe('Finanzas', () => {
  it('compara el mismo tramo, sin pendientes y con dólares al cambio guardado', () => {
    expect(spend()).toMatchObject({ comparison: { now: 230, previous: 160, diff: 70, pct: 44 }, later: 20 });
    expect(spend()!.byCategory).toEqual([{ category: 'Comida', now: 180, previous: 100, diff: 80 }, { category: 'Servicios', now: 50, previous: 60, diff: -10 }]);
    expect(spend('Servicios')).toMatchObject({ comparison: { now: 50, previous: 60 }, later: 0 });
  });
  it('trata como cero una categoría ausente solo si el mes anterior tiene gastos', () => {
    const d = overview({ history: [{ month: '2026-11', expense_ars: 60 }] as never });
    expect(spend('Comida', d, pair(NOW, [PREV[1]!]))).toMatchObject({ comparison: { now: 180, previous: 0, pct: null } });
    const empty = buildSpending(overview({ history: [{ month: '2026-11', expense_ars: 0 }] as never }), pair(NOW, []), null, TODAY);
    expect(empty).toMatchObject({ ok: false, reason: expect.stringContaining('No hay gastos cargados en noviembre') });
  });
  it('no compara si el detalle no suma igual que el resumen, está cortado o es de otro mes', () => {
    expect(spend(null, overview({ kpis: { expense_month_ars: 999 } as never }))).toBeNull();
    expect(spend(null, overview(), { ...pair(), previous: { ...pair().previous, complete: false } })).toBeNull();
    expect(spend(null, overview(), { ...pair(), current: { ...pair().current, month: '2026-10' } })).toBeNull();
    expect(buildSpending(overview({ month: '2027-01' }), pair(), null, TODAY)).toMatchObject({ ok: false });
  });
  it('responde por mes y por categoría con fuente, período y límites', () => {
    const all = gastosContext(overview(), spend(), null, TODAY);
    expect(all.area).toBe('personal');
    const a = ask(all, 'variacion')!;
    expect(a.text).toMatch(/70 más que en el mismo período de noviembre \(\+44 %\)/);
    expect(a.note).toContain('1 al 21 de diciembre y 1 al 21 de noviembre');
    expect(a.note).toContain('posterior a hoy');
    expect(a.source).toContain('confirmados');
    expect(ask(all, 'cambios')!.facts.map((f) => f.label)).toEqual(['Comida', 'Servicios']);
    expect(all.limits!.join(' ')).toMatch(/no por qué.*pendientes \(1 en el mes\)/);

    const food = gastosContext(overview(), spend('Comida'), 'Comida', TODAY);
    expect(food.key).not.toBe(all.key);
    expect(food.detail).toBe('Comida');
    expect(ask(food, 'variacion')!.text).toContain('en Comida');
    expect(ask(food, 'movimientos')!.facts).toHaveLength(2);
    expect(ask(food, 'presupuesto')!.text).toContain('Te pasaste');
  });
  it('no contesta la variación sin comparación ni la ofrece en un mes futuro', () => {
    const c = gastosContext(overview(), null, null, TODAY);
    expect(ask(c, 'variacion')).toBeNull();
    expect(ask(c, 'mayores')).not.toBeNull();
    expect(gastosContext(overview({ month: '2027-01' }), null, null, TODAY).questions.map((q) => q.id)).toEqual(['mayores']);
  });
  it('arma contexto para cuotas, cuentas y cartera', () => {
    expect(ask(cuotasContext(overview(), TODAY), 'cuotas')!.text).toContain('1 cuota');
    expect(ask(cuentasContext(overview()), 'disponible')!.note).toContain('no está en el disponible');
    expect(ask(carteraContext(overview()), 'plataforma')).toBeNull();
  });
  it('trae todas las páginas y avisa si no terminó', async () => {
    const fetchPage = vi.fn(async (_l: number, offset: number) => ({ transactions: [NOW[0]!], has_more: offset < 2 }));
    await expect(loadMonthExpenses('2026-12', fetchPage)).resolves.toMatchObject({ complete: true, transactions: { length: 3 } });
    await expect(loadMonthExpenses('2026-12', async () => ({ transactions: [NOW[0]!], has_more: true }))).resolves.toMatchObject({ complete: false });
  });
  it('muestra la comparación o el motivo por el que falta', () => {
    const html = (r: Parameters<typeof GastoPanel>[0]['result'], failed = false) => renderToStaticMarkup(<GastoPanel title="Diciembre" amount="$ 250" result={r} failed={failed} year="2026" />);
    expect(html(buildSpending(overview(), pair(), null, TODAY))).toMatch(/\+44 %.*vs\. .*1 al 21 de noviembre/);
    expect(html({ ok: false, reason: 'Sin datos previos.' })).toContain('Sin datos previos.');
    expect(html(null, true)).toContain('No se pudieron cargar');
    expect(html(null)).not.toContain('<svg');
  });
});

const store = (code: string, active = true) => ({ code, name: `Tienda ${code}`, active }) as ComprasStore;
const STORES = [store('A'), store('B'), store('C', false)];
const price = (store_code: string, p: number, per_base: number, base_unit = 'kg', over: Partial<ComprasPrice> = {}) =>
  ({ store_code, price: p, per_base, base_unit, observed_at: '2026-12-01', same_brand: true, stale: false, ...over }) as ComprasPrice;
const product = (prices: ComprasPrice[], over: Partial<ComprasProduct> = {}) =>
  ({ id: 7, name: 'Café', category: 'Almacén', size_value: 500, size_unit: 'g', weighted: false, store_lock: null, brand_lock: false, unit_label: 'u', prices: Object.fromEntries(prices.map((p) => [p.store_code, p])), ticket: null, ...over }) as ComprasProduct;
const shop = (over: Record<string, unknown> = {}): ComprasOverview =>
  ({
    stores: STORES, summary: { listItems: 3 }, tickets: [],
    list: {
      items: [
        { id: 1, checked: false, qty: 1, assigned: { amount: 100.1 } }, { id: 2, checked: true, qty: 1, assigned: { amount: 50 } }, { id: 3, checked: false, qty: 1, assigned: null },
      ],
      staleCount: 1, comparison: { best: { feasible: true, label: 'Tienda A', products: 150.1, shipping: 10, total: 160.1, warnings: ['Falta el mínimo'] }, missing: [3] }, budget: null,
    },
    ...over,
  }) as unknown as ComprasOverview;

describe('Compras', () => {
  it('compara por unidad y no por envase', () => {
    const c = compareProduct(product([price('A', 900, 3000), price('B', 1000, 2000)]), STORES)!;
    expect(c.offers.map((o) => o.store)).toEqual(['B', 'A']);
    expect(c.diff).toBe(1000);
  });
  it('no compara unidades distintas, inactivos, contenido desconocido ni otro comercio fijo', () => {
    expect(compareProduct(product([price('A', 1, 1), price('B', 1, 1, 'l')]), STORES)).toBeNull();
    expect(compareProduct(product([price('A', 1, 1), price('C', 1, 1)]), STORES)).toBeNull();
    expect(compareProduct(product([price('A', 1, 1, 'pack'), price('B', 1, 1, 'pack')]), STORES)).toBeNull();
    expect(compareProduct(product([price('A', 1, 1), price('B', 1, 1)], { store_lock: 'A' }), STORES)).toBeNull();
  });
  it('estima solo lo pendiente y avisa lo que no tiene precio', () => {
    expect(pendingEstimate(shop())).toEqual({ count: 2, priced: 1, unpriced: 1, amount: 100.1 });
    const c = listaContext(shop());
    expect(ask(c, 'pendiente')!.note).toContain('1 producto no tiene precio');
    expect(ask(c, 'lista-total')!.note).toMatch(/tildaste.*no tiene precio.*30 días.*Falta el mínimo\./);
    expect(ask(c, 'presupuesto')).toBeUndefined();
  });
  it('responde por producto, con fecha y advertencias', () => {
    const p = product([price('A', 900, 3000, 'kg', { stale: true }), price('B', 1000, 2000)], { ticket: price('A', 800, 1600) });
    const c = productoContext(p, shop(), 'lista');
    expect(c).toMatchObject({ key: 'lista:producto:7', area: 'personal', title: 'Café · 500 g' });
    expect(ask(c, 'mas-barato')).toMatchObject({ text: expect.stringContaining('En Tienda B'), note: expect.stringMatching(/envío.*30 días/) });
    expect(ask(c, 'ultimo-ticket')!.facts[0].value).toBe('Tienda A');
    expect(productoContext(p, shop(), 'catalogo').questions).toHaveLength(2);
    expect(ask(productoContext(product([]), shop(), 'lista'), 'mas-barato')).toBeNull();
  });
  it('arma contexto para catálogo, despensa y tickets', () => {
    const p = product([price('A', 1, 1, 'kg', { stale: true })]);
    expect(ask(catalogoContext([p], ['', '', ''], STORES), 'viejos')!.facts).toHaveLength(1);
    expect(catalogoContext([p], ['café', '', ''], STORES).key).not.toBe(catalogoContext([p], ['', '', ''], STORES).key);
    expect(ask(despensaContext([{ name: 'Arroz', missing: 2, unit_label: 'u' } as ComprasStockItem]), 'faltantes')!.facts[0].value).toBe('2 u');
    const t = ticketsContext(shop({ tickets: [{ date: '2026-12-03', total: 10 }, { date: '2026-11-03', total: null, lines_total: 4 }, { date: '2026-11-25', total: 100 }] }), TODAY);
    expect(ask(t, 'variacion')!.facts.map((f) => f.value)).toEqual([expect.stringContaining('10,00'), expect.stringContaining('4,00')]);
    expect(ask(ticketsContext(shop(), TODAY), 'variacion')).toBeNull();
  });
});

describe('superficies', () => {
  it('no usan la clase del panel contextual, que tiene posición fija', () => {
    const html = renderToStaticMarkup(<><Caja mint title="Prueba">x</Caja><GastoPanel title="Diciembre" amount="$ 1" result={null} failed={false} year="2026" /></>);
    expect(html).toContain('silo-panel-mint');
    expect(html).not.toMatch(/silo-panel["' ]/);
  });
});

describe('gráfico', () => {
  it('permite recorrer los días con el teclado', async () => {
    const { document, window } = parseHTML('<html><body><div id="r"></div></body></html>');
    vi.stubGlobal('window', window);
    vi.stubGlobal('document', document);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.getElementById('r')!;
    const root = createRoot(host as unknown as Element);
    await act(async () => root.render(<GastoPanel title="Diciembre" amount="$ 250" result={buildSpending(overview(), pair(), null, TODAY)} failed={false} year="2026" />));
    const chart = () => host.querySelector('[role="slider"]')!;
    expect(chart().getAttribute('aria-valuenow')).toBe('21');
    await act(async () => {
      const e = new window.Event('keydown', { bubbles: true, cancelable: true });
      Object.assign(e, { key: 'Home' });
      chart().dispatchEvent(e);
    });
    expect(chart().getAttribute('aria-valuetext')).toMatch(/^Día 1: diciembre/);
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
});
