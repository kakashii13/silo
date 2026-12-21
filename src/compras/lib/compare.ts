// Compara escenarios de compra combinando tiendas y sumando envíos (portado de nutrify/src/lib/compare.js).
import { storeAllowed, type ProductRuleInfo } from './rules.js';
import { cents } from './text.js';

export interface CompareStore {
  code: string;
  name: string;
  shipping: number;
  min_order: number;
  active: boolean;
  shipping_known: boolean;
}

export interface OfferCost {
  unitPrice: number;
  packs: number | null;
  packPrice: number | null;
  amount: number;
  covers: number | null;
}

export interface CompareItem {
  id: number;
  product: Pick<ProductRuleInfo, 'store_lock'> & { weighted?: boolean };
  qty: number;
  store_override?: string | null;
  unitPrices: Record<string, number | null>;
  offers?: Record<string, { packPrice: number; packBase: number | null }>;
  baseQty?: number | null;
}

export interface AssignedOffer extends OfferCost {
  store: string;
}

export interface Scenario {
  key: string;
  label: string;
  stores: string[];
  feasible: boolean;
  unavailable: number[];
  byStore: Record<string, number>;
  products: number;
  shipping: number;
  total: number;
  warnings: string[];
  assignment: Record<number, AssignedOffer>;
}

export interface ScenarioComparison {
  scenarios: Scenario[];
  best: Scenario | null;
  baseline: Scenario | null;
  savingVsCoto: number;
  missing: number[];
}

export interface BudgetSettings {
  budget?: number;
  weeks_per_month?: number;
  chicken_week?: number;
  chicken_kg_week?: number;
  veg_week?: number;
  eggs_week?: number;
  reserve?: number;
}

export interface MonthlyBudgetSummary {
  budget: number;
  weeks: number;
  weekly: Array<{ key: string; label: string; weekly: number; monthly: number }>;
  fresh: number;
  reserve: number;
  list: number;
  committed: number;
  remaining: number;
  availableForList: number;
  chickenPerKg: number | null;
}

/**
 * Costo de comprar `qty` unidades de compra del producto en una tienda, en paquetes enteros.
 * offer.packBase = contenido de un paquete de esa tienda en la unidad base del producto (kg, l o u).
 */
export function costFor(item: CompareItem, code: string): OfferCost | null {
  const unit = item.unitPrices?.[code];
  if (!(unit && unit > 0)) return null;
  const offer = item.offers?.[code];
  const need = item.baseQty && item.baseQty > 0 ? item.qty * item.baseQty : null;
  if (offer && offer.packPrice > 0 && offer.packBase && offer.packBase > 0 && need && !item.product?.weighted) {
    const packs = Math.max(1, Math.ceil(need / offer.packBase - 1e-6));
    return {
      unitPrice: unit,
      packs,
      packPrice: offer.packPrice,
      amount: cents(packs * offer.packPrice),
      covers: cents(packs * offer.packBase),
    };
  }
  return { unitPrice: unit, packs: null, packPrice: null, amount: cents(unit * item.qty), covers: null };
}

export function compareScenarios(items: CompareItem[], stores: CompareStore[]): ScenarioComparison {
  const all = stores.filter((s) => s.active);
  const priceOf = (item: CompareItem, code: string): number | null => {
    if (!storeAllowed(item.product, code)) return null;
    const p = item.unitPrices[code];
    return p && p > 0 ? p : null;
  };
  const wanted = items.filter((i) => i.qty > 0);
  const missing = wanted.filter((i) => !all.some((s) => priceOf(i, s.code) != null));
  const priced = wanted.filter((i) => !missing.includes(i));
  const active = all.filter((s) => priced.some((i) => priceOf(i, s.code) != null));

  const scenarios: Scenario[] = [];
  for (let mask = 1; priced.length && mask < 1 << active.length; mask++) {
    const subset = active.filter((_, b) => (mask & (1 << b)) !== 0);
    const codes = subset.map((s) => s.code);
    const byStore: Record<string, number> = Object.fromEntries(codes.map((c) => [c, 0]));
    const assignment: Record<number, AssignedOffer> = {};
    const unavailable: number[] = [];

    for (const item of priced) {
      let candidates = codes;
      if (item.store_override) candidates = codes.includes(item.store_override) ? [item.store_override] : [];
      let best: AssignedOffer | null = null;
      for (const c of candidates) {
        if (priceOf(item, c) == null) continue;
        const cost = costFor(item, c);
        if (cost && (best == null || cost.amount < best.amount)) best = { store: c, ...cost };
      }
      if (!best) {
        unavailable.push(item.id);
        continue;
      }
      assignment[item.id] = best;
      byStore[best.store] = (byStore[best.store] ?? 0) + best.amount;
    }

    const used = subset.filter((s) => (byStore[s.code] ?? 0) > 0);
    if (subset.length > 1 && used.length !== subset.length) continue;
    const products = cents(Object.values(byStore).reduce((a, b) => a + b, 0));
    const shipping = cents(used.reduce((a, s) => a + (Number(s.shipping) || 0), 0));
    const warnings = [
      ...used
        .filter((s) => s.min_order > 0 && (byStore[s.code] ?? 0) < s.min_order)
        .map((s) => `${s.name}: no alcanza el mínimo de compra`),
      ...used
        .filter((s) => !s.shipping_known)
        .map((s) => `${s.name}: envío sin cargar (se tomó $${s.shipping || 0})`),
    ];
    scenarios.push({
      key: codes.join('+'),
      label: subset.map((s) => s.name).join(' + '),
      stores: codes,
      feasible: unavailable.length === 0,
      unavailable,
      byStore: Object.fromEntries(Object.entries(byStore).map(([k, v]) => [k, cents(v)])),
      products,
      shipping,
      total: cents(products + shipping),
      warnings,
      assignment,
    });
  }

  scenarios.sort((a, b) => Number(b.feasible) - Number(a.feasible) || a.total - b.total);
  const best = scenarios.find((s) => s.feasible) ?? null;
  const baseline = scenarios.find((s) => s.key === 'COTO' && s.feasible) ?? null;
  return {
    scenarios,
    best,
    baseline,
    savingVsCoto: best && baseline ? cents(baseline.total - best.total) : 0,
    missing: missing.map((i) => i.id),
  };
}

/** Presupuesto mensual: frescos semanales (pollo, verdulería, huevos) más la lista. */
export function monthlyBudget(s: BudgetSettings, listTotal: number): MonthlyBudgetSummary {
  const weeks = Number(s.weeks_per_month) || 52 / 12;
  const chickenKg = Number(s.chicken_kg_week) || 0;
  const chickenWeek = Number(s.chicken_week) || 0;
  const weekly = [
    { key: 'pollo', label: `Pollo (${chickenKg} kg/semana)`, weekly: chickenWeek },
    { key: 'verduras', label: 'Verdulería', weekly: Number(s.veg_week) || 0 },
    { key: 'huevos', label: 'Huevos', weekly: Number(s.eggs_week) || 0 },
  ].map((x) => ({ ...x, monthly: cents(x.weekly * weeks) }));
  const fresh = cents(weekly.reduce((a, x) => a + x.monthly, 0));
  const reserve = Number(s.reserve) || 0;
  const budget = Number(s.budget) || 0;
  const committed = cents(fresh + reserve + listTotal);
  return {
    budget,
    weeks: cents(weeks),
    weekly,
    fresh,
    reserve,
    list: cents(listTotal),
    committed,
    remaining: cents(budget - committed),
    availableForList: cents(budget - fresh - reserve),
    chickenPerKg: chickenKg > 0 ? cents(chickenWeek / chickenKg) : null,
  };
}
