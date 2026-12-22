// Compras: formatos, comparación de precios y contexto para el panel de Silo. Solo usa lo que la vista ya cargó.
import type { SiloContext, SiloQuestion } from './contexto';
import { answer } from './finanzas';
import { comparePeriods, monthName, periodNote } from './periodos';
import type { ComprasOverview, ComprasPrice, ComprasProduct, ComprasStockItem, ComprasStore } from './types';

const MONEY_FMT = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS', minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function money(n: number | null | undefined): string {
  return n === null || n === undefined || !Number.isFinite(n) ? '—' : MONEY_FMT.format(n);
}

export function qtyText(qty: number, unit: 'kg' | 'u'): string {
  return `${Number.isInteger(qty) ? String(qty) : qty.toLocaleString('es-AR', { maximumFractionDigits: 3 })} ${unit}`;
}

export function sizeText(p: Pick<ComprasProduct, 'weighted' | 'size_value' | 'size_unit'>): string | null {
  if (p.weighted) return 'por kg';
  if (!p.size_value || !p.size_unit) return null;
  if (p.size_unit === 'g' && p.size_value >= 1000) return `${+(p.size_value / 1000).toFixed(2)} kg`;
  if (p.size_unit === 'ml' && p.size_value >= 1000) return `${+(p.size_value / 1000).toFixed(2)} l`;
  return `${p.size_value} ${p.size_unit}`;
}

export type Offer = { store: string; name: string; price: ComprasPrice };

/** Precios guardados del producto, con el nombre del comercio. */
export function offersOf(p: ComprasProduct, stores: readonly ComprasStore[]): Offer[] {
  return Object.entries(p.prices).map(([store, price]) => ({ store, name: stores.find((s) => s.code === store)?.name ?? store, price }));
}

export type ProductComparison = { unit: string; offers: Offer[]; diff: number; excluded: number };

/**
 * Ordena los comercios por precio de la misma unidad (kg, l o u): comparar envases mezclaría tamaños.
 * Respeta el comercio fijo y omite los inactivos. null si no hay dos precios comparables.
 */
export function compareProduct(p: ComprasProduct, stores: readonly ComprasStore[]): ProductComparison | null {
  const all = offersOf(p, stores);
  const usable = all.filter((o) => stores.some((s) => s.code === o.store && s.active) && (!p.store_lock || p.store_lock === o.store) && o.price.per_base > 0 && o.price.base_unit !== 'pack');
  const groups = new Map<string, Offer[]>();
  for (const o of usable) groups.set(o.price.base_unit, [...(groups.get(o.price.base_unit) ?? []), o]);
  const [best] = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  if (!best || best[1].length < 2) return null;
  const offers = best[1].sort((a, b) => a.price.per_base - b.price.per_base);
  return { unit: best[0], offers, diff: Math.round((offers[1]!.price.per_base - offers[0]!.price.per_base) * 100) / 100, excluded: all.length - offers.length };
}

export type PendingEstimate = { count: number; priced: number; unpriced: number; amount: number };

/** Lo que falta tildar, con el importe asignado en la opción sugerida. Sin envío. */
export function pendingEstimate(d: ComprasOverview): PendingEstimate {
  const pending = d.list.items.filter((i) => !i.checked);
  const priced = pending.filter((i) => i.assigned);
  return {
    count: pending.length,
    priced: priced.length,
    unpriced: pending.filter((i) => !i.assigned && i.qty > 0).length,
    amount: Math.round(priced.reduce((a, i) => a + i.assigned!.amount, 0) * 100) / 100,
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const SAVED = 'Uso los precios guardados. No consulto las tiendas.';

function listQuestions(d: ComprasOverview): SiloQuestion[] {
  const { best, missing } = d.list.comparison;
  const budget = d.list.budget;
  const questions: SiloQuestion[] = [
    {
      id: 'lista-total',
      label: '¿Dónde me sale más barata la lista?',
      keywords: ['total', 'escenario', 'envio'],
      answer: () =>
        best?.feasible
          ? answer(`La opción más barata para toda la lista es ${best.label}.`, [{ label: 'Productos', value: money(best.products) }, { label: 'Envío', value: money(best.shipping) }, { label: 'Total', value: money(best.total) }], 'Comparación de la lista en Compras', [
              'Incluye lo que ya tildaste.',
              missing.length ? `${plural(missing.length, 'producto no tiene', 'productos no tienen')} precio y no se suman.` : '',
              d.list.staleCount ? `${plural(d.list.staleCount, 'precio tiene', 'precios tienen')} más de 30 días.` : '',
              ...best.warnings.map((w) => `${w}.`),
            ])
          : null,
    },
    {
      id: 'pendiente',
      label: '¿Cuánto me falta comprar?',
      keywords: ['falta', 'pendientes', 'resta'],
      answer: () => {
        const p = pendingEstimate(d);
        if (!p.count) return d.list.items.length ? answer('Ya tildaste toda la lista.', [{ label: 'Productos en la lista', value: String(d.list.items.length) }], 'Lista de Compras') : null;
        if (!p.priced) return null;
        return answer(`${p.count === 1 ? 'Falta 1 producto' : `Faltan ${p.count} productos`}, por ${money(p.amount)}.`, [{ label: 'Con precio', value: String(p.priced) }, { label: 'Estimado sin envío', value: money(p.amount) }], 'Lista y precios guardados en Compras', [
          p.unpriced ? `${plural(p.unpriced, 'producto no tiene', 'productos no tienen')} precio y no se suman.` : '',
        ]);
      },
    },
  ];
  if (budget && budget.budget > 0)
    questions.push({
      id: 'presupuesto',
      label: '¿Me alcanza el presupuesto del mes?',
      keywords: ['saldo', 'queda', 'mensual'],
      answer: () =>
        answer(budget.remaining >= 0 ? `Sí: quedarían ${money(budget.remaining)}.` : `No: faltarían ${money(-budget.remaining)}.`, [
          { label: 'Presupuesto', value: money(budget.budget) },
          { label: 'Frescos del mes', value: money(budget.fresh) },
          { label: 'Reserva', value: money(budget.reserve) },
          { label: 'Lista con envío', value: money(budget.list) },
        ], 'Ajustes y lista de Compras', ['Es una estimación con tus ajustes: no descuenta lo que ya compraste.']),
    });
  return questions;
}

export function listaContext(d: ComprasOverview): SiloContext {
  return {
    key: 'lista',
    area: 'personal',
    title: 'Lista de compras',
    detail: plural(d.summary.listItems, 'producto', 'productos'),
    limits: [SAVED],
    questions: listQuestions(d),
  };
}

export function productoContext(p: ComprasProduct, d: ComprasOverview, from: 'lista' | 'catalogo'): SiloContext {
  const size = sizeText(p);
  const ticket = p.ticket;
  return {
    key: `${from}:producto:${p.id}`,
    area: 'personal',
    title: size ? `${p.name} · ${size}` : p.name,
    detail: from === 'lista' ? 'Lista de compras' : 'Catálogo',
    limits: [SAVED, 'Comparo por kilo, litro o unidad. Sin ese dato no comparo.'],
    questions: [
      {
        id: 'mas-barato',
        label: '¿Dónde está más barato?',
        keywords: ['tienda', 'comercio', 'precio', 'conviene', 'producto'],
        answer: () => {
          const c = compareProduct(p, d.stores);
          const low = c?.offers[0];
          if (!c || !low) return null;
          return answer(
            c.diff === 0 ? `Cuesta lo mismo en ${low.name} y ${c.offers[1]!.name}: ${money(low.price.per_base)} por ${c.unit}.` : `En ${low.name}, a ${money(low.price.per_base)} por ${c.unit}. Son ${money(c.diff)} menos que en ${c.offers[1]!.name}.`,
            c.offers.map((o) => ({ label: `${o.name} · ${o.price.observed_at}`, value: `${money(o.price.per_base)}/${c.unit}` })),
            'Precios guardados en Compras',
            [
              'No incluye envío.',
              c.offers.some((o) => o.price.stale) ? 'Hay precios de más de 30 días.' : '',
              c.offers.some((o) => !o.price.same_brand) ? 'Algún precio es de otra marca.' : '',
              c.excluded ? `${plural(c.excluded, 'precio quedó afuera', 'precios quedaron afuera')} por no ser comparable o por el comercio.` : '',
            ],
          );
        },
      },
      {
        id: 'ultimo-ticket',
        label: '¿Cuánto pagué la última vez?',
        keywords: ['ticket', 'ultima', 'compra', 'pague'],
        answer: () =>
          ticket
            ? answer(`Pagaste ${money(ticket.price)} el ${ticket.observed_at}.`, [
                { label: 'Comercio', value: d.stores.find((s) => s.code === ticket.store_code)?.name ?? ticket.store_code },
                { label: 'Precio', value: money(ticket.price) },
                ...(ticket.base_unit !== 'pack' ? [{ label: `Por ${ticket.base_unit}`, value: money(ticket.per_base) }] : []),
              ], 'Último ticket importado con este producto')
            : null,
      },
      ...(from === 'lista' ? listQuestions(d) : []),
    ],
  };
}

export function catalogoContext(items: readonly ComprasProduct[], filters: readonly string[], stores: readonly ComprasStore[]): SiloContext {
  return {
    key: JSON.stringify(['catalogo', ...filters]),
    area: 'personal',
    title: 'Catálogo',
    detail: `${plural(items.length, 'producto', 'productos')}${filters.some(Boolean) ? ' con el filtro actual' : ''}`,
    limits: [SAVED, 'Elegí un producto para comparar sus precios.'],
    questions: [
      {
        id: 'viejos',
        label: '¿Qué precios conviene actualizar?',
        keywords: ['viejos', 'antiguos', 'desactualizados'],
        answer: () => {
          if (!items.length) return null;
          const old = items
            .flatMap((p) => offersOf(p, stores).filter((o) => o.price.stale).map((o) => ({ p, o })))
            .sort((a, b) => a.o.price.observed_at.localeCompare(b.o.price.observed_at));
          return old.length
            ? answer(`${plural(old.length, 'precio tiene', 'precios tienen')} más de 30 días.`, old.slice(0, 5).map(({ p, o }) => ({ label: `${p.name} · ${o.name}`, value: o.price.observed_at })), 'Precios guardados en Compras', [old.length > 5 ? `Se muestran los 5 más viejos de ${old.length}.` : ''])
            : answer('Ninguno tiene más de 30 días.', [{ label: 'Productos revisados', value: String(items.length) }], 'Precios guardados en Compras');
        },
      },
    ],
  };
}

export function despensaContext(items: readonly ComprasStockItem[]): SiloContext {
  return {
    key: 'despensa',
    area: 'personal',
    title: 'Despensa',
    detail: plural(items.length, 'producto', 'productos'),
    limits: ['Uso las cantidades que cargaste. No descuento el consumo.'],
    questions: [
      {
        id: 'faltantes',
        label: '¿Qué me falta reponer?',
        keywords: ['faltan', 'stock', 'comprar', 'objetivo'],
        answer: () => {
          const low = items.filter((i) => i.missing > 0);
          if (!items.length) return null;
          return low.length
            ? answer(`${plural(low.length, 'producto está', 'productos están')} por debajo del objetivo.`, low.slice(0, 6).map((i) => ({ label: i.name, value: qtyText(i.missing, i.unit_label) })), 'Despensa en Compras', [low.length > 6 ? `Se muestran 6 de ${low.length}.` : ''])
            : answer('Nada: todo llega al objetivo.', [{ label: 'Productos revisados', value: String(items.length) }], 'Despensa en Compras');
        },
      },
    ],
  };
}

export function ticketsContext(d: ComprasOverview, today: string): SiloContext {
  const year = today.slice(0, 4);
  const month = today.slice(0, 7);
  const c = comparePeriods(d.tickets.map((t) => ({ date: t.date, amount: t.total ?? t.lines_total })), month, today);
  const prev = c ? monthName(c.previousMonth, year) : 'el mes anterior';
  const same = c?.partial ? `el mismo período de ${prev}` : prev;
  return {
    key: `tickets:${month}`,
    area: 'personal',
    title: 'Tickets',
    detail: monthName(month, year),
    limits: ['Solo cuento tickets importados. Otras compras pueden estar en Finanzas.'],
    questions: [
      {
        id: 'variacion',
        label: `¿Compré por más que en ${prev}?`,
        keywords: ['gasto', 'gaste', 'comparar', 'diferencia'],
        answer: () =>
          c
            ? answer(c.diff === 0 ? `Lo mismo que en ${same}.` : `Los tickets suman ${money(Math.abs(c.diff))} ${c.diff > 0 ? 'más' : 'menos'} que en ${same}.`, [{ label: 'Este mes', value: money(c.now) }, { label: prev, value: money(c.previous) }], 'Tickets importados en Compras', [periodNote(c, year)])
            : null,
      },
    ],
  };
}
