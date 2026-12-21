// Acceso completo (lectura + escritura) al esquema PostgreSQL `compras` + ensamblado puro de la vista.
import type { Pool, PoolClient } from '../db/pool.js';
import { ComprasError } from './errors.js';
import { verifyTicket, type ParsedTicket } from './importers/tickets.js';
import { compareScenarios, monthlyBudget, type BudgetSettings, type CompareItem } from './lib/compare.js';
import { assertPriceAllowed, defaultRules, storeAllowed } from './lib/rules.js';
import { detectBrand, detectFamily, detectVariant, familyLabel } from './lib/taxonomy.js';
import { cents, normalize, toCents, toNumericMoney, toNumericScale } from './lib/text.js';
import { canonicalUnit, normalizePrice, offerPackBase, parseSize, priceForProductUnit, productBaseQty, productBaseUnit } from './lib/units.js';
import * as quotesMod from './quotes.js';
import type {
  ComprasAddPriceInput,
  ComprasAlternativesResponse,
  ComprasCategoryCount,
  ComprasCreateProductInput,
  ComprasImportResult,
  ComprasListAddInput,
  ComprasListItem,
  ComprasListPatchInput,
  ComprasOverviewResponse,
  ComprasPriceRow,
  ComprasProduct,
  ComprasProductDetail,
  ComprasQueryFilter,
  ComprasQuoteContext,
  ComprasQuoteStatusRow,
  ComprasQuotesResponse,
  ComprasSettingsMap,
  ComprasStockItem,
  ComprasStore,
  ComprasStorePatch,
  ComprasStoreRow,
  ComprasTicketDetail,
  ComprasTicketLine,
  ComprasTicketSummary,
  ComprasUpdateProductInput,
} from './types.js';

export const STALE_DAYS = 30;

export function ageDays(iso: string | null | undefined, now = new Date()): number | null {
  if (!iso) return null;
  const ts = Date.parse(iso.length === 10 ? `${iso}T12:00:00Z` : iso);
  if (!Number.isFinite(ts)) return null;
  return Math.floor((now.getTime() - ts) / 86_400_000);
}

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function nullableNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function isoDate(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v).trim();
  return s ? s.slice(0, 10) : null;
}

function isoTs(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v.toISOString();
  const s = String(v).trim();
  return s || null;
}

function normalizeEan(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s) return null;
  if (!/^\d{8,14}$/.test(s)) throw new ComprasError(400, 'El EAN debe tener entre 8 y 14 dígitos');
  return s;
}

function normalizeBrandField(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const s = normalize(raw);
  return s || null;
}

async function withTx<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export interface RawProductRow {
  id: number;
  name: string;
  category: string;
  size_value: number | null;
  size_unit: 'g' | 'ml' | 'u' | null;
  weighted: boolean;
  store_lock: string | null;
  brand_lock: boolean;
  frequency: number;
  last_seen: string | null;
  notes: string | null;
  brand: string | null;
  family: string | null;
  ean: string | null;
  stock_qty: number | null;
  stock_target: number | null;
  list_qty: number | null;
}

export interface RawListRow {
  id: number;
  product_id: number;
  qty: number;
  store_override: string | null;
  checked: boolean;
  note: string | null;
  replaces_product_id: number | null;
  replaces_qty: number | null;
  replaces_name: string | null;
}

export interface ComprasDataset {
  settings: ComprasSettingsMap;
  stores: ComprasStoreRow[];
  products: RawProductRow[];
  latestPrices: ComprasPriceRow[];
  latestTicketPrices: ComprasPriceRow[];
  listRows: RawListRow[];
  tickets: ComprasTicketSummary[];
}

/** Construye la respuesta completa de GET /api/compras a partir de datos ya filtrados por owner. */
export function buildComprasOverview(
  data: ComprasDataset,
  filter: ComprasQueryFilter = {},
  now = new Date(),
): ComprasOverviewResponse {
  const latestByProduct = new Map<number, Record<string, ComprasPriceRow>>();
  for (const p of data.latestPrices) {
    const entry = latestByProduct.get(p.product_id) ?? {};
    const age = ageDays(p.observed_at, now);
    entry[p.store_code] = { ...p, age_days: age, stale: age != null && age > STALE_DAYS };
    latestByProduct.set(p.product_id, entry);
  }

  const ticketPriceByProduct = new Map<number, ComprasPriceRow>();
  for (const p of data.latestTicketPrices) {
    const age = ageDays(p.observed_at, now);
    ticketPriceByProduct.set(p.product_id, { ...p, age_days: age, stale: age != null && age > STALE_DAYS });
  }

  const productsById = new Map<number, ComprasProduct>();
  const offersByProduct = new Map<number, Record<string, { packPrice: number; packBase: number | null }>>();
  const decoratedProducts: ComprasProduct[] = data.products.map((p) => {
    const latest = latestByProduct.get(p.id) ?? {};
    const unitPrices: Record<string, number | null> = {};
    const offers: Record<string, { packPrice: number; packBase: number | null }> = {};
    for (const [code, o] of Object.entries(latest)) {
      const u = priceForProductUnit(p, o);
      unitPrices[code] = u == null ? null : cents(u);
      offers[code] = { packPrice: o.price, packBase: offerPackBase(p, o) };
    }
    const decorated: ComprasProduct = {
      ...p,
      unit_label: p.weighted ? 'kg' : 'u',
      prices: latest,
      unitPrices,
      ticket: ticketPriceByProduct.get(p.id) ?? null,
    };
    productsById.set(p.id, decorated);
    offersByProduct.set(p.id, offers);
    return decorated;
  });

  const catCounts = new Map<string, number>();
  for (const p of decoratedProducts) {
    catCounts.set(p.category, (catCounts.get(p.category) ?? 0) + 1);
  }
  const categories: ComprasCategoryCount[] = [...catCounts.entries()]
    .map(([category, count]) => ({ category, count }))
    .sort((a, b) => b.count - a.count || a.category.localeCompare(b.category));

  const words = normalize(filter.q).split(' ').filter(Boolean);
  const categoryFilter = filter.category?.trim() ?? '';
  const storeFilter = filter.store?.trim().toUpperCase() ?? '';

  const filteredCatalog = decoratedProducts.filter((p) => {
    if (categoryFilter && p.category !== categoryFilter) return false;
    if (storeFilter) {
      const matchesStore = p.store_lock === storeFilter || Object.prototype.hasOwnProperty.call(p.prices, storeFilter);
      if (!matchesStore) return false;
    }
    if (words.length) {
      const hay = normalize(`${p.name} ${p.category} ${p.brand ?? ''} ${p.family ?? ''} ${p.ean ?? ''}`);
      if (!words.every((w) => hay.includes(w))) return false;
    }
    return true;
  });

  const listWithProducts = data.listRows
    .map((row) => ({ row, product: productsById.get(row.product_id) }))
    .filter((entry): entry is { row: RawListRow; product: ComprasProduct } => Boolean(entry.product))
    .sort((a, b) => a.product.category.localeCompare(b.product.category) || a.product.name.localeCompare(b.product.name));

  const compareItems: CompareItem[] = listWithProducts.map(({ row, product }) => ({
    id: row.id,
    product,
    qty: row.qty,
    store_override: row.store_override,
    unitPrices: product.unitPrices,
    offers: offersByProduct.get(product.id) ?? {},
    baseQty: productBaseQty(product),
  }));

  const comparison = compareScenarios(compareItems, data.stores);
  const listTotal = comparison.best?.total ?? 0;

  const listItems: ComprasListItem[] = listWithProducts.map(({ row, product }) => {
    const a = comparison.best?.assignment[row.id] ?? null;
    const offer = a ? product.prices[a.store] : null;
    return {
      id: row.id,
      product_id: row.product_id,
      qty: row.qty,
      checked: row.checked,
      note: row.note,
      store_override: row.store_override,
      product,
      assigned:
        a && offer
          ? {
              ...a,
              source: offer.source,
              observed_at: offer.observed_at,
              age_days: offer.age_days ?? null,
              stale: offer.stale ?? false,
              url: offer.url,
              pack_value: offer.pack_value,
              pack_unit: offer.pack_unit,
              pack_count: offer.pack_count,
            }
          : a,
      missingPrice: comparison.missing.includes(row.id),
      replaces: row.replaces_product_id
        ? { id: row.replaces_product_id, name: row.replaces_name ?? `#${row.replaces_product_id}`, qty: row.replaces_qty }
        : null,
    };
  });

  const staleCount = listItems.filter((i) => i.assigned?.stale).length;
  const hasBudgetSettings = Object.keys(data.settings).some((k) =>
    ['budget', 'chicken_week', 'veg_week', 'eggs_week', 'reserve'].includes(k),
  );
  const budget = hasBudgetSettings ? monthlyBudget(data.settings as BudgetSettings, listTotal) : null;

  const ticketsTotalCents = data.tickets.reduce((sum, t) => sum + toCents(t.total ?? t.lines_total), 0);
  const stripAssignment = (s: NonNullable<typeof comparison.best> | null) => {
    if (!s) return null;
    const { assignment: _a, ...rest } = s;
    return rest;
  };

  return {
    readOnly: false,
    settings: data.settings,
    summary: {
      products: decoratedProducts.length,
      listItems: listItems.length,
      tickets: data.tickets.length,
      ticketsTotal: ticketsTotalCents / 100,
      stores: data.stores.length,
      staleCount,
    },
    stores: data.stores,
    categories,
    list: {
      items: listItems,
      staleCount,
      missingCount: comparison.missing.length,
      comparison: {
        best: stripAssignment(comparison.best),
        baseline: stripAssignment(comparison.baseline),
        savingVsCoto: comparison.savingVsCoto,
        scenarios: comparison.scenarios.map(({ assignment: _a, ...rest }) => rest),
        missing: comparison.missing,
      },
      budget,
    },
    catalog: {
      total: decoratedProducts.length,
      filtered: filteredCatalog.length,
      items: filteredCatalog,
    },
    tickets: data.tickets,
  };
}

function mapPriceRow(r: Record<string, unknown>, now?: Date): ComprasPriceRow {
  const observedAt = isoDate(r.observed_at) ?? '';
  const age = now ? ageDays(observedAt, now) : undefined;
  return {
    id: num(r.id),
    product_id: num(r.product_id),
    store_code: String(r.store_code),
    price: num(r.price),
    pack_value: nullableNum(r.pack_value),
    pack_unit: r.pack_unit ? String(r.pack_unit) : null,
    pack_count: nullableNum(r.pack_count) ?? 1,
    per_base: num(r.per_base),
    base_unit: String(r.base_unit),
    source: String(r.source) as ComprasPriceRow['source'],
    same_brand: Boolean(r.same_brand),
    ticket_id: nullableNum(r.ticket_id),
    observed_at: observedAt,
    note: r.note ? String(r.note) : null,
    url: r.url ? String(r.url) : null,
    title: r.title ? String(r.title) : null,
    external_id: r.external_id ? String(r.external_id) : null,
    ean: r.ean ? String(r.ean) : null,
    promo_text: r.promo_text ? String(r.promo_text) : null,
    fetched_at: isoTs(r.fetched_at),
    ...(age !== undefined ? { age_days: age, stale: age != null && age > STALE_DAYS } : {}),
  };
}

function mapStoreRow(r: Record<string, unknown>): ComprasStoreRow {
  return {
    code: String(r.code),
    name: String(r.name),
    shipping: num(r.shipping),
    min_order: num(r.min_order),
    active: Boolean(r.active),
    position: num(r.position),
    kind: String(r.kind ?? 'manual'),
    shipping_known: Boolean(r.shipping_known),
  };
}

function mapProductRow(r: Record<string, unknown>): RawProductRow {
  return {
    id: num(r.id),
    name: String(r.name),
    category: String(r.category ?? 'Otros'),
    size_value: nullableNum(r.size_value),
    size_unit: (r.size_unit ? String(r.size_unit) : null) as RawProductRow['size_unit'],
    weighted: Boolean(r.weighted),
    store_lock: r.store_lock ? String(r.store_lock) : null,
    brand_lock: Boolean(r.brand_lock),
    frequency: num(r.frequency),
    last_seen: isoDate(r.last_seen),
    notes: r.notes ? String(r.notes) : null,
    brand: r.brand ? String(r.brand) : null,
    family: r.family ? String(r.family) : null,
    ean: r.ean ? String(r.ean) : null,
    stock_qty: nullableNum(r.stock_qty),
    stock_target: nullableNum(r.stock_target),
    list_qty: nullableNum(r.list_qty),
  };
}

/** Implementación PostgreSQL completa sobre el esquema `compras` (estrictamente aislada por owner). */
export class PgComprasStore implements ComprasStore {
  constructor(private readonly pool: Pool) {}

  async getOverview(owner: string, filter: ComprasQueryFilter = {}, now = new Date()): Promise<ComprasOverviewResponse> {
    const [settingsRes, storesRes, productsRes, latestPricesRes, latestTicketsRes, listRes, ticketsRes] =
      await Promise.all([
        this.pool.query<{ key: string; value: unknown }>('SELECT key, value FROM compras.settings WHERE owner = $1', [owner]),
        this.pool.query<Record<string, unknown>>(
          `SELECT code, name, shipping, min_order, active, position, kind, shipping_known
           FROM compras.stores
           WHERE owner = $1
           ORDER BY position ASC, code ASC`,
          [owner],
        ),
        this.pool.query<Record<string, unknown>>(
          `SELECT p.id, p.name, p.category, p.size_value, p.size_unit, p.weighted,
                  p.store_lock, p.brand_lock, p.frequency, p.last_seen, p.notes,
                  p.brand, p.family, p.ean,
                  s.qty AS stock_qty, s.target AS stock_target,
                  l.qty AS list_qty
           FROM compras.products p
           LEFT JOIN compras.stock s ON s.owner = p.owner AND s.product_id = p.id
           LEFT JOIN compras.list_items l ON l.owner = p.owner AND l.product_id = p.id
           WHERE p.owner = $1
           ORDER BY p.frequency DESC, p.last_seen DESC NULLS LAST, p.name ASC`,
          [owner],
        ),
        this.pool.query<Record<string, unknown>>(
          `SELECT * FROM (
             SELECT p.*, ROW_NUMBER() OVER (PARTITION BY product_id, store_code ORDER BY observed_at DESC, id DESC) AS rn
             FROM compras.prices p
             WHERE p.owner = $1
           ) ranked
           WHERE rn = 1`,
          [owner],
        ),
        this.pool.query<Record<string, unknown>>(
          `SELECT * FROM (
             SELECT p.*, ROW_NUMBER() OVER (PARTITION BY product_id ORDER BY observed_at DESC, id DESC) AS rn
             FROM compras.prices p
             WHERE p.owner = $1 AND p.source = 'ticket'
           ) ranked
           WHERE rn = 1`,
          [owner],
        ),
        this.pool.query<Record<string, unknown>>(
          `SELECT l.id, l.product_id, l.qty, l.store_override, l.checked, l.note,
                  l.replaces_product_id, l.replaces_qty, r.name AS replaces_name
           FROM compras.list_items l
           LEFT JOIN compras.products r ON r.owner = l.owner AND r.id = l.replaces_product_id
           WHERE l.owner = $1`,
          [owner],
        ),
        this.pool.query<Record<string, unknown>>(
          `SELECT t.id, t.store_code, t.date, t.subtotal, t.discount, t.shipping,
                  t.total, t.lines_total, t.verified, t.source, t.imported_at,
                  COUNT(l.id) AS lines_count
           FROM compras.tickets t
           LEFT JOIN compras.ticket_lines l ON l.owner = t.owner AND l.ticket_id = t.id
           WHERE t.owner = $1
           GROUP BY t.id
           ORDER BY t.date DESC, t.id DESC`,
          [owner],
        ),
      ]);

    const settings: ComprasSettingsMap = {};
    for (const r of settingsRes.rows) settings[r.key] = r.value;

    const stores: ComprasStoreRow[] = storesRes.rows.map(mapStoreRow);
    const products: RawProductRow[] = productsRes.rows.map(mapProductRow);

    const listRows: RawListRow[] = listRes.rows.map((r) => ({
      id: num(r.id),
      product_id: num(r.product_id),
      qty: num(r.qty),
      store_override: r.store_override ? String(r.store_override) : null,
      checked: Boolean(r.checked),
      note: r.note ? String(r.note) : null,
      replaces_product_id: nullableNum(r.replaces_product_id),
      replaces_qty: nullableNum(r.replaces_qty),
      replaces_name: r.replaces_name ? String(r.replaces_name) : null,
    }));

    const tickets: ComprasTicketSummary[] = ticketsRes.rows.map((r) => {
      const subtotal = nullableNum(r.subtotal);
      const linesTotal = num(r.lines_total);
      return {
        id: num(r.id),
        store_code: String(r.store_code),
        date: isoDate(r.date) ?? '',
        subtotal,
        discount: num(r.discount),
        shipping: num(r.shipping),
        total: nullableNum(r.total),
        lines_total: linesTotal,
        verified: Boolean(r.verified),
        source: String(r.source),
        imported_at: isoTs(r.imported_at) ?? '',
        lines_count: num(r.lines_count),
        diff: subtotal == null ? null : cents(linesTotal - subtotal),
      };
    });

    return buildComprasOverview(
      {
        settings,
        stores,
        products,
        latestPrices: latestPricesRes.rows.map((r) => mapPriceRow(r)),
        latestTicketPrices: latestTicketsRes.rows.map((r) => mapPriceRow(r)),
        listRows,
        tickets,
      },
      filter,
      now,
    );
  }

  async getSettings(owner: string): Promise<{ settings: ComprasSettingsMap; stores: ComprasStoreRow[] }> {
    const [settingsRes, storesRes] = await Promise.all([
      this.pool.query<{ key: string; value: unknown }>('SELECT key, value FROM compras.settings WHERE owner = $1', [owner]),
      this.pool.query<Record<string, unknown>>(
        `SELECT code, name, shipping, min_order, active, position, kind, shipping_known
         FROM compras.stores WHERE owner = $1 ORDER BY position ASC, code ASC`,
        [owner],
      ),
    ]);
    const settings: ComprasSettingsMap = {};
    for (const r of settingsRes.rows) settings[r.key] = r.value;
    return { settings, stores: storesRes.rows.map(mapStoreRow) };
  }

  async putSettings(owner: string, patch: Record<string, unknown>): Promise<{ settings: ComprasSettingsMap; stores: ComprasStoreRow[] }> {
    await withTx(this.pool, async (client) => {
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) continue;
        await client.query(
          `INSERT INTO compras.settings(owner, key, value, updated_at)
           VALUES ($1, $2, $3::jsonb, now())
           ON CONFLICT (owner, key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
          [owner, key, JSON.stringify(value)],
        );
      }
    });
    return this.getSettings(owner);
  }

  async updateStore(owner: string, code: string, patch: ComprasStorePatch): Promise<ComprasStoreRow> {
    const upper = code.trim().toUpperCase();
    const sets: string[] = [];
    const params: unknown[] = [owner, upper];
    const add = (col: string, val: unknown) => {
      params.push(val);
      sets.push(`${col} = $${params.length}`);
    };
    if (patch.name !== undefined) add('name', patch.name.trim());
    if (patch.shipping !== undefined) add('shipping', toNumericMoney(cents(patch.shipping)));
    if (patch.min_order !== undefined) add('min_order', toNumericMoney(cents(patch.min_order)));
    if (patch.active !== undefined) add('active', patch.active);
    if (patch.shipping_known !== undefined) add('shipping_known', patch.shipping_known);

    if (!sets.length) {
      const cur = await this.pool.query<Record<string, unknown>>(
        `SELECT code, name, shipping, min_order, active, position, kind, shipping_known
         FROM compras.stores WHERE owner = $1 AND code = $2`,
        [owner, upper],
      );
      if (!cur.rows[0]) throw new ComprasError(404, `Comercio inexistente: ${upper}`);
      return mapStoreRow(cur.rows[0]);
    }

    const res = await this.pool.query<Record<string, unknown>>(
      `UPDATE compras.stores SET ${sets.join(', ')}
       WHERE owner = $1 AND code = $2
       RETURNING code, name, shipping, min_order, active, position, kind, shipping_known`,
      params,
    );
    if (!res.rows[0]) throw new ComprasError(404, `Comercio inexistente: ${upper}`);
    return mapStoreRow(res.rows[0]);
  }

  async getProduct(owner: string, productId: number, now = new Date()): Promise<ComprasProductDetail | null> {
    const [prodRes, latestRes, historyRes, statusRes] = await Promise.all([
      this.pool.query<Record<string, unknown>>(
        `SELECT p.id, p.name, p.category, p.size_value, p.size_unit, p.weighted,
                p.store_lock, p.brand_lock, p.frequency, p.last_seen, p.notes,
                p.brand, p.family, p.ean,
                s.qty AS stock_qty, s.target AS stock_target,
                l.qty AS list_qty
         FROM compras.products p
         LEFT JOIN compras.stock s ON s.owner = p.owner AND s.product_id = p.id
         LEFT JOIN compras.list_items l ON l.owner = p.owner AND l.product_id = p.id
         WHERE p.owner = $1 AND p.id = $2`,
        [owner, productId],
      ),
      this.pool.query<Record<string, unknown>>(
        `SELECT * FROM (
           SELECT p.*, ROW_NUMBER() OVER (PARTITION BY store_code ORDER BY observed_at DESC, id DESC) AS rn
           FROM compras.prices p
           WHERE p.owner = $1 AND p.product_id = $2
         ) ranked WHERE rn = 1`,
        [owner, productId],
      ),
      this.pool.query<Record<string, unknown>>(
        `SELECT * FROM compras.prices
         WHERE owner = $1 AND product_id = $2
         ORDER BY observed_at DESC, id DESC
         LIMIT 60`,
        [owner, productId],
      ),
      this.pool.query<{ store_code: string; status: string; detail: string | null; checked_at: unknown }>(
        'SELECT store_code, status, detail, checked_at FROM compras.quote_status WHERE owner = $1 AND product_id = $2',
        [owner, productId],
      ),
    ]);

    const raw = prodRes.rows[0];
    if (!raw) return null;
    const p = mapProductRow(raw);

    const prices: Record<string, ComprasPriceRow> = {};
    const unitPrices: Record<string, number | null> = {};
    for (const r of latestRes.rows) {
      const pr = mapPriceRow(r, now);
      prices[pr.store_code] = pr;
      const u = priceForProductUnit(p, pr);
      unitPrices[pr.store_code] = u == null ? null : cents(u);
    }
    const history = historyRes.rows.map((r) => mapPriceRow(r, now));
    const ticket = history.find((h) => h.source === 'ticket') ?? null;

    const quoteStatus: Record<string, ComprasQuoteStatusRow> = {};
    for (const s of statusRes.rows) {
      quoteStatus[s.store_code] = {
        status: s.status,
        detail: s.detail ?? null,
        checked_at: isoTs(s.checked_at) ?? '',
      };
    }

    return {
      ...p,
      unit_label: p.weighted ? 'kg' : 'u',
      prices,
      unitPrices,
      ticket,
      baseQty: productBaseQty(p),
      baseUnit: productBaseUnit(p),
      family_label: familyLabel(p.family),
      variant: detectVariant(p.name, p.family),
      history,
      quoteStatus,
    };
  }

  async createProduct(owner: string, input: ComprasCreateProductInput, now = new Date()): Promise<ComprasProductDetail> {
    const name = input.name.trim();
    const category = input.category?.trim() || 'Otros';
    const parsed = parseSize(name);
    const rules = defaultRules(name, category);
    const sizeValue = input.size_value !== undefined ? input.size_value : parsed.sizeValue;
    const sizeUnit = input.size_unit !== undefined ? input.size_unit : parsed.sizeUnit;
    const weighted = input.weighted !== undefined ? input.weighted : parsed.weighted;
    const storeLock = input.store_lock !== undefined ? (input.store_lock ? input.store_lock.trim().toUpperCase() : null) : rules.store_lock;
    const brandLock = input.brand_lock !== undefined ? input.brand_lock : rules.brand_lock;
    const brand = input.brand !== undefined ? normalizeBrandField(input.brand) : detectBrand(name);
    const family = input.family !== undefined ? (input.family?.trim() || null) : detectFamily(name);
    const ean = normalizeEan(input.ean);

    try {
      const res = await this.pool.query<{ id: unknown }>(
        `INSERT INTO compras.products(
           owner, name, category, size_value, size_unit, weighted, store_lock, brand_lock, notes, brand, family, ean
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         RETURNING id`,
        [
          owner,
          name,
          category,
          sizeValue != null ? toNumericScale(sizeValue, 3) : null,
          sizeUnit ?? null,
          Boolean(weighted),
          storeLock,
          Boolean(brandLock),
          input.notes?.trim() || null,
          brand,
          family,
          ean,
        ],
      );
      const id = num(res.rows[0]?.id);
      const created = await this.getProduct(owner, id, now);
      if (!created) throw new ComprasError(500, 'No se pudo cargar el producto creado');
      return created;
    } catch (err) {
      const e = err as { code?: string };
      if (e.code === '23505') throw new ComprasError(409, `Ya existe un producto llamado "${name}"`);
      if (e.code === '23503') throw new ComprasError(400, `Comercio inválido para store_lock: ${storeLock}`);
      throw err;
    }
  }

  async updateProduct(owner: string, productId: number, input: ComprasUpdateProductInput, now = new Date()): Promise<ComprasProductDetail> {
    const sets: string[] = [];
    const params: unknown[] = [owner, productId];
    const add = (col: string, val: unknown) => {
      params.push(val);
      sets.push(`${col} = $${params.length}`);
    };
    if (input.name !== undefined) add('name', input.name.trim());
    if (input.category !== undefined) add('category', input.category.trim() || 'Otros');
    if (input.size_value !== undefined) add('size_value', input.size_value != null ? toNumericScale(input.size_value, 3) : null);
    if (input.size_unit !== undefined) add('size_unit', input.size_unit ?? null);
    if (input.weighted !== undefined) add('weighted', input.weighted);
    if (input.store_lock !== undefined) add('store_lock', input.store_lock ? input.store_lock.trim().toUpperCase() : null);
    if (input.brand_lock !== undefined) add('brand_lock', input.brand_lock);
    if (input.notes !== undefined) add('notes', input.notes?.trim() || null);
    if (input.brand !== undefined) add('brand', normalizeBrandField(input.brand));
    if (input.family !== undefined) add('family', input.family?.trim() || null);
    if (input.ean !== undefined) add('ean', normalizeEan(input.ean));

    if (sets.length) {
      try {
        const res = await this.pool.query<{ id: unknown }>(
          `UPDATE compras.products SET ${sets.join(', ')} WHERE owner = $1 AND id = $2 RETURNING id`,
          params,
        );
        if (!res.rows[0]) throw new ComprasError(404, 'Producto inexistente');
      } catch (err) {
        if (err instanceof ComprasError) throw err;
        const e = err as { code?: string };
        if (e.code === '23505') throw new ComprasError(409, 'Ya existe otro producto con ese nombre');
        if (e.code === '23503') throw new ComprasError(400, 'Comercio inválido para store_lock');
        throw err;
      }
    }

    const updated = await this.getProduct(owner, productId, now);
    if (!updated) throw new ComprasError(404, 'Producto inexistente');
    return updated;
  }

  async setStock(owner: string, productId: number, input: { qty?: number; target?: number }): Promise<{ product_id: number; qty: number; target: number }> {
    const prod = await this.pool.query<{ id: unknown }>('SELECT id FROM compras.products WHERE owner = $1 AND id = $2', [owner, productId]);
    if (!prod.rows[0]) throw new ComprasError(404, 'Producto inexistente');

    const curRes = await this.pool.query<{ qty: unknown; target: unknown }>(
      'SELECT qty, target FROM compras.stock WHERE owner = $1 AND product_id = $2',
      [owner, productId],
    );
    const curQty = curRes.rows[0] ? num(curRes.rows[0].qty) : 0;
    const curTarget = curRes.rows[0] ? num(curRes.rows[0].target) : 0;
    const qty = Math.max(0, input.qty !== undefined ? input.qty : curQty);
    const target = Math.max(0, input.target !== undefined ? input.target : curTarget);

    await this.pool.query(
      `INSERT INTO compras.stock(owner, product_id, qty, target, updated_at)
       VALUES ($1,$2,$3,$4,now())
       ON CONFLICT (owner, product_id)
       DO UPDATE SET qty = EXCLUDED.qty, target = EXCLUDED.target, updated_at = now()`,
      [owner, productId, toNumericScale(qty, 3), toNumericScale(target, 3)],
    );
    return { product_id: productId, qty, target };
  }

  async getStockView(owner: string): Promise<ComprasStockItem[]> {
    const res = await this.pool.query<Record<string, unknown>>(
      `SELECT p.id, p.name, p.category, p.weighted, p.size_value, p.size_unit, p.store_lock,
              COALESCE(s.qty, 0) AS qty, COALESCE(s.target, 0) AS target, s.updated_at,
              l.qty AS list_qty
       FROM compras.products p
       LEFT JOIN compras.stock s ON s.owner = p.owner AND s.product_id = p.id
       LEFT JOIN compras.list_items l ON l.owner = p.owner AND l.product_id = p.id
       WHERE p.owner = $1
       ORDER BY p.category ASC, p.name ASC`,
      [owner],
    );
    return res.rows.map((r) => {
      const qty = num(r.qty);
      const target = num(r.target);
      const weighted = Boolean(r.weighted);
      return {
        id: num(r.id),
        name: String(r.name),
        category: String(r.category ?? 'Otros'),
        weighted,
        unit_label: weighted ? 'kg' : 'u',
        size_value: nullableNum(r.size_value),
        size_unit: (r.size_unit ? String(r.size_unit) : null) as ComprasStockItem['size_unit'],
        store_lock: r.store_lock ? String(r.store_lock) : null,
        qty,
        target,
        missing: Math.max(0, cents(target - qty)),
        list_qty: nullableNum(r.list_qty),
        updated_at: isoTs(r.updated_at),
      };
    });
  }

  async addPrice(owner: string, input: ComprasAddPriceInput, now = new Date()): Promise<ComprasPriceRow> {
    const pRes = await this.pool.query<Record<string, unknown>>(
      'SELECT id, name, store_lock, brand_lock, size_value, size_unit, weighted FROM compras.products WHERE owner = $1 AND id = $2',
      [owner, input.product_id],
    );
    const prod = pRes.rows[0];
    if (!prod) throw new ComprasError(404, 'Producto inexistente');

    const storeCode = input.store_code.trim().toUpperCase();
    const sRes = await this.pool.query<{ code: string }>('SELECT code FROM compras.stores WHERE owner = $1 AND code = $2', [owner, storeCode]);
    if (!sRes.rows[0]) throw new ComprasError(400, `Comercio inexistente: ${storeCode}`);

    const sameBrandFlag = input.same_brand ?? true;
    assertPriceAllowed(
      {
        name: String(prod.name),
        store_lock: prod.store_lock ? String(prod.store_lock) : null,
        brand_lock: Boolean(prod.brand_lock),
      },
      storeCode,
      sameBrandFlag,
    );

    const price = cents(input.price);
    if (!(price > 0)) throw new ComprasError(400, 'El precio debe ser mayor a 0');

    const packCount = input.pack_count && input.pack_count > 0 ? input.pack_count : 1;
    let packValue = input.pack_value ?? nullableNum(prod.size_value);
    let packUnit = input.pack_unit ? canonicalUnit(input.pack_unit) : prod.size_unit ? String(prod.size_unit) : null;
    if (Boolean(prod.weighted) && !input.pack_value) {
      packValue = 1;
      packUnit = 'kg';
    }

    let perBase = price;
    let baseUnit = 'pack';
    if (packValue && packValue > 0 && packUnit) {
      const normalized = normalizePrice(price, packValue * packCount, packUnit);
      perBase = normalized.perBase;
      baseUnit = normalized.baseUnit;
    }

    const observedAt = input.observed_at?.trim() || now.toISOString().slice(0, 10);
    const res = await this.pool.query<Record<string, unknown>>(
      `INSERT INTO compras.prices(
         owner, product_id, store_code, price, pack_value, pack_unit, pack_count, per_base, base_unit,
         source, same_brand, observed_at, note, url, title
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'manual',$10,$11,$12,$13,$14)
       RETURNING *`,
      [
        owner,
        input.product_id,
        storeCode,
        toNumericMoney(price),
        packValue != null ? toNumericScale(packValue, 3) : null,
        packUnit,
        toNumericScale(packCount, 3),
        toNumericScale(perBase, 4),
        baseUnit,
        sameBrandFlag,
        observedAt,
        input.note?.trim() || null,
        input.url?.trim() || null,
        input.title?.trim() || null,
      ],
    );
    return mapPriceRow(res.rows[0]!, now);
  }

  async deletePrice(owner: string, priceId: number): Promise<{ deleted: boolean }> {
    const res = await this.pool.query('DELETE FROM compras.prices WHERE owner = $1 AND id = $2', [owner, priceId]);
    if (!res.rowCount) throw new ComprasError(404, 'Precio inexistente');
    return { deleted: true };
  }

  async addToList(owner: string, input: ComprasListAddInput): Promise<{ id: number; product_id: number; qty: number }> {
    const prodRes = await this.pool.query<Record<string, unknown>>(
      'SELECT id, name, store_lock FROM compras.products WHERE owner = $1 AND id = $2',
      [owner, input.product_id],
    );
    const prod = prodRes.rows[0];
    if (!prod) throw new ComprasError(404, 'Producto inexistente');

    const storeOverride = input.store_override ? input.store_override.trim().toUpperCase() : null;
    if (storeOverride && !storeAllowed({ store_lock: prod.store_lock ? String(prod.store_lock) : null }, storeOverride)) {
      throw new ComprasError(422, `${String(prod.name)} se compra sólo en ${String(prod.store_lock)}`);
    }

    const qty = Math.max(0, input.qty ?? 1);
    const res = await this.pool.query<{ id: unknown; product_id: unknown; qty: unknown }>(
      `INSERT INTO compras.list_items(owner, product_id, qty, store_override, note)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (owner, product_id)
       DO UPDATE SET qty = compras.list_items.qty + EXCLUDED.qty,
                     store_override = COALESCE(EXCLUDED.store_override, compras.list_items.store_override),
                     note = COALESCE(EXCLUDED.note, compras.list_items.note)
       RETURNING id, product_id, qty`,
      [owner, input.product_id, toNumericScale(qty, 3), storeOverride, input.note?.trim() || null],
    );
    const row = res.rows[0]!;
    return { id: num(row.id), product_id: num(row.product_id), qty: num(row.qty) };
  }

  async updateListItem(
    owner: string,
    itemId: number,
    input: ComprasListPatchInput,
  ): Promise<{ id: number; product_id: number; qty: number; checked: boolean; store_override: string | null; note: string | null }> {
    const curRes = await this.pool.query<Record<string, unknown>>(
      `SELECT l.id, l.product_id, p.name, p.store_lock
       FROM compras.list_items l
       JOIN compras.products p ON p.owner = l.owner AND p.id = l.product_id
       WHERE l.owner = $1 AND l.id = $2`,
      [owner, itemId],
    );
    const cur = curRes.rows[0];
    if (!cur) throw new ComprasError(404, 'Ítem inexistente');

    const sets: string[] = [];
    const params: unknown[] = [owner, itemId];
    const add = (col: string, val: unknown) => {
      params.push(val);
      sets.push(`${col} = $${params.length}`);
    };
    if (input.qty !== undefined) add('qty', toNumericScale(Math.max(0, input.qty), 3));
    if (input.checked !== undefined) add('checked', input.checked);
    if (input.note !== undefined) add('note', input.note?.trim() || null);
    if (input.store_override !== undefined) {
      const ov = input.store_override ? input.store_override.trim().toUpperCase() : null;
      if (ov && !storeAllowed({ store_lock: cur.store_lock ? String(cur.store_lock) : null }, ov)) {
        throw new ComprasError(422, `${String(cur.name)} se compra sólo en ${String(cur.store_lock)}`);
      }
      add('store_override', ov);
    }

    if (!sets.length) {
      const rowRes = await this.pool.query<Record<string, unknown>>(
        'SELECT id, product_id, qty, checked, store_override, note FROM compras.list_items WHERE owner = $1 AND id = $2',
        [owner, itemId],
      );
      const r = rowRes.rows[0]!;
      return {
        id: num(r.id),
        product_id: num(r.product_id),
        qty: num(r.qty),
        checked: Boolean(r.checked),
        store_override: r.store_override ? String(r.store_override) : null,
        note: r.note ? String(r.note) : null,
      };
    }

    try {
      const res = await this.pool.query<Record<string, unknown>>(
        `UPDATE compras.list_items SET ${sets.join(', ')}
         WHERE owner = $1 AND id = $2
         RETURNING id, product_id, qty, checked, store_override, note`,
        params,
      );
      const r = res.rows[0]!;
      return {
        id: num(r.id),
        product_id: num(r.product_id),
        qty: num(r.qty),
        checked: Boolean(r.checked),
        store_override: r.store_override ? String(r.store_override) : null,
        note: r.note ? String(r.note) : null,
      };
    } catch (err) {
      const e = err as { code?: string };
      if (e.code === '23503') throw new ComprasError(400, 'Comercio inválido para store_override');
      throw err;
    }
  }

  async removeListItem(owner: string, itemId: number): Promise<{ deleted: boolean }> {
    const res = await this.pool.query('DELETE FROM compras.list_items WHERE owner = $1 AND id = $2', [owner, itemId]);
    if (!res.rowCount) throw new ComprasError(404, 'Ítem inexistente');
    return { deleted: true };
  }

  async fillFromStock(owner: string): Promise<{ added: number }> {
    const res = await this.pool.query<{ product_id: unknown; qty: unknown; target: unknown }>(
      'SELECT product_id, qty, target FROM compras.stock WHERE owner = $1 AND target > qty',
      [owner],
    );
    let added = 0;
    await withTx(this.pool, async (client) => {
      for (const r of res.rows) {
        const missing = cents(num(r.target) - num(r.qty));
        if (!(missing > 0)) continue;
        await client.query(
          `INSERT INTO compras.list_items(owner, product_id, qty)
           VALUES ($1,$2,$3)
           ON CONFLICT (owner, product_id) DO UPDATE SET qty = GREATEST(compras.list_items.qty, EXCLUDED.qty)`,
          [owner, num(r.product_id), toNumericScale(missing, 3)],
        );
        added++;
      }
    });
    return { added };
  }

  async clearList(owner: string, opts: { onlyChecked?: boolean } = {}): Promise<{ removed: number }> {
    const res = opts.onlyChecked
      ? await this.pool.query('DELETE FROM compras.list_items WHERE owner = $1 AND checked = TRUE', [owner])
      : await this.pool.query('DELETE FROM compras.list_items WHERE owner = $1', [owner]);
    return { removed: res.rowCount ?? 0 };
  }

  async substituteListItem(owner: string, itemId: number, productId: number): Promise<{ id: number; product_id: number; qty: number }> {
    return withTx(this.pool, async (client) => {
      const itemRes = await client.query<Record<string, unknown>>(
        'SELECT * FROM compras.list_items WHERE owner = $1 AND id = $2',
        [owner, itemId],
      );
      const item = itemRes.rows[0];
      if (!item) throw new ComprasError(404, 'Ítem de lista inexistente');
      const oldProductId = num(item.product_id);
      if (oldProductId === productId) throw new ComprasError(400, 'El producto elegido es el mismo');

      const oldProdRes = await client.query<Record<string, unknown>>(
        'SELECT id, name, store_lock, brand_lock, brand, size_value, size_unit, weighted FROM compras.products WHERE owner = $1 AND id = $2',
        [owner, oldProductId],
      );
      const newProdRes = await client.query<Record<string, unknown>>(
        'SELECT id, name, store_lock, brand_lock, brand, size_value, size_unit, weighted FROM compras.products WHERE owner = $1 AND id = $2',
        [owner, productId],
      );
      const oldProd = oldProdRes.rows[0];
      const newProd = newProdRes.rows[0];
      if (!oldProd || !newProd) throw new ComprasError(404, 'Producto inexistente');

      const oldQty = num(item.qty);
      const oldBaseQty = productBaseQty({
        weighted: Boolean(oldProd.weighted),
        size_value: nullableNum(oldProd.size_value),
        size_unit: oldProd.size_unit ? String(oldProd.size_unit) : null,
      });
      const newBaseQty = productBaseQty({
        weighted: Boolean(newProd.weighted),
        size_value: nullableNum(newProd.size_value),
        size_unit: newProd.size_unit ? String(newProd.size_unit) : null,
      });
      let newQty = oldQty;
      if (oldBaseQty && newBaseQty && !Boolean(newProd.weighted)) {
        newQty = Math.max(1, Math.ceil((oldQty * oldBaseQty) / newBaseQty - 1e-6));
      }

      const existingRes = await client.query<{ id: unknown }>(
        'SELECT id FROM compras.list_items WHERE owner = $1 AND product_id = $2',
        [owner, productId],
      );
      const replacesProductId = nullableNum(item.replaces_product_id) ?? oldProductId;
      const replacesQty = nullableNum(item.replaces_qty) ?? oldQty;

      if (existingRes.rows[0]) {
        const existingId = num(existingRes.rows[0].id);
        await client.query(
          `UPDATE compras.list_items SET qty = qty + $1, replaces_product_id = $2, replaces_qty = $3
           WHERE owner = $4 AND id = $5`,
          [toNumericScale(newQty, 3), replacesProductId, toNumericScale(replacesQty, 3), owner, existingId],
        );
        await client.query('DELETE FROM compras.list_items WHERE owner = $1 AND id = $2', [owner, itemId]);
        return { id: existingId, product_id: productId, qty: newQty };
      }

      await client.query(
        `UPDATE compras.list_items
         SET product_id = $1, qty = $2, store_override = NULL, replaces_product_id = $3, replaces_qty = $4
         WHERE owner = $5 AND id = $6`,
        [productId, toNumericScale(newQty, 3), replacesProductId, toNumericScale(replacesQty, 3), owner, itemId],
      );
      return { id: itemId, product_id: productId, qty: newQty };
    });
  }

  async revertSubstitution(owner: string, itemId: number): Promise<{ id: number; product_id: number; qty: number }> {
    return withTx(this.pool, async (client) => {
      const itemRes = await client.query<Record<string, unknown>>(
        'SELECT * FROM compras.list_items WHERE owner = $1 AND id = $2',
        [owner, itemId],
      );
      const item = itemRes.rows[0];
      if (!item) throw new ComprasError(404, 'Ítem inexistente');
      const replacesProductId = nullableNum(item.replaces_product_id);
      if (!replacesProductId) throw new ComprasError(422, 'Este ítem no es una sustitución');
      const replacesQty = nullableNum(item.replaces_qty) ?? num(item.qty);

      const conflict = await client.query<{ id: unknown }>(
        'SELECT id FROM compras.list_items WHERE owner = $1 AND product_id = $2 AND id != $3',
        [owner, replacesProductId, itemId],
      );
      if (conflict.rows[0]) {
        const keepId = num(conflict.rows[0].id);
        await client.query('UPDATE compras.list_items SET qty = $1 WHERE owner = $2 AND id = $3', [
          toNumericScale(replacesQty, 3),
          owner,
          keepId,
        ]);
        await client.query('DELETE FROM compras.list_items WHERE owner = $1 AND id = $2', [owner, itemId]);
        return { id: keepId, product_id: replacesProductId, qty: replacesQty };
      }

      await client.query(
        `UPDATE compras.list_items
         SET product_id = $1, qty = $2, store_override = NULL, replaces_product_id = NULL, replaces_qty = NULL
         WHERE owner = $3 AND id = $4`,
        [replacesProductId, toNumericScale(replacesQty, 3), owner, itemId],
      );
      return { id: itemId, product_id: replacesProductId, qty: replacesQty };
    });
  }

  async getTicket(owner: string, ticketId: number): Promise<ComprasTicketDetail | null> {
    const ticketRes = await this.pool.query<Record<string, unknown>>(
      `SELECT id, store_code, date, subtotal, discount, shipping, total, lines_total, verified, source, imported_at
       FROM compras.tickets
       WHERE owner = $1 AND id = $2`,
      [owner, ticketId],
    );
    const t = ticketRes.rows[0];
    if (!t) return null;

    const linesRes = await this.pool.query<Record<string, unknown>>(
      `SELECT l.id, l.ticket_id, l.product_id, p.name AS product_name,
              l.category, l.description, l.unit_price, l.qty, l.amount
       FROM compras.ticket_lines l
       LEFT JOIN compras.products p ON p.owner = l.owner AND p.id = l.product_id
       WHERE l.owner = $1 AND l.ticket_id = $2
       ORDER BY l.id ASC`,
      [owner, ticketId],
    );

    const lines: ComprasTicketLine[] = linesRes.rows.map((r) => ({
      id: num(r.id),
      ticket_id: num(r.ticket_id),
      product_id: nullableNum(r.product_id),
      product_name: r.product_name ? String(r.product_name) : null,
      category: r.category ? String(r.category) : null,
      description: String(r.description),
      unit_price: num(r.unit_price),
      qty: num(r.qty),
      amount: num(r.amount),
    }));

    const subtotal = nullableNum(t.subtotal);
    const linesTotal = num(t.lines_total);
    return {
      id: num(t.id),
      store_code: String(t.store_code),
      date: isoDate(t.date) ?? '',
      subtotal,
      discount: num(t.discount),
      shipping: num(t.shipping),
      total: nullableNum(t.total),
      lines_total: linesTotal,
      verified: Boolean(t.verified),
      source: String(t.source),
      imported_at: isoTs(t.imported_at) ?? '',
      lines_count: lines.length,
      diff: subtotal == null ? null : cents(linesTotal - subtotal),
      lines,
    };
  }

  async importTicket(
    owner: string,
    parsed: ParsedTicket,
    opts: { source?: string; force?: boolean; now?: Date } = {},
  ): Promise<ComprasImportResult> {
    const storeCode = (parsed.store || 'COTO').trim().toUpperCase();
    if (!parsed.date) throw new ComprasError(400, 'Falta la fecha del ticket');
    if (!parsed.lines.length) throw new ComprasError(400, 'El ticket no tiene renglones');

    const verification = verifyTicket(parsed);
    if (!verification.ok && !opts.force) {
      throw new ComprasError(422, 'El ticket no cuadra con el subtotal o tiene errores en renglones', { verification });
    }

    const ticketId = await withTx(this.pool, async (client) => {
      const storeRes = await client.query<{ code: string }>('SELECT code FROM compras.stores WHERE owner = $1 AND code = $2', [owner, storeCode]);
      if (!storeRes.rows[0]) {
        await client.query(
          `INSERT INTO compras.stores(owner, code, name, shipping, min_order, active, position, kind, shipping_known)
           VALUES ($1,$2,$3,0,0,TRUE,99,'manual',FALSE)`,
          [owner, storeCode, storeCode],
        );
      }

      const dupRes = await client.query<{ id: unknown }>(
        `SELECT id FROM compras.tickets WHERE owner = $1 AND store_code = $2 AND date = $3 AND lines_total = $4 LIMIT 1`,
        [owner, storeCode, parsed.date, toNumericMoney(verification.linesTotal)],
      );
      if (dupRes.rows[0] && !opts.force) {
        throw new ComprasError(409, 'Ya existe un ticket con la misma tienda, fecha y total de líneas');
      }

      const insTicket = await client.query<{ id: unknown }>(
        `INSERT INTO compras.tickets(
           owner, store_code, date, subtotal, discount, shipping, total, lines_total, verified, source
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
         RETURNING id`,
        [
          owner,
          storeCode,
          parsed.date,
          parsed.subtotal != null ? toNumericMoney(cents(parsed.subtotal)) : null,
          toNumericMoney(cents(parsed.discount || 0)),
          toNumericMoney(cents(parsed.shipping || 0)),
          parsed.total != null ? toNumericMoney(cents(parsed.total)) : null,
          toNumericMoney(verification.linesTotal),
          verification.ok,
          opts.source ?? 'coto-text',
        ],
      );
      const tid = num(insTicket.rows[0]?.id);

      for (const line of parsed.lines) {
        const desc = line.description.trim();
        const category = line.category?.trim() || 'Otros';
        const prodRes = await client.query<{
          id: unknown;
          size_value: unknown;
          size_unit: string | null;
          weighted: boolean;
        }>('SELECT id, size_value, size_unit, weighted FROM compras.products WHERE owner = $1 AND lower(name) = lower($2) LIMIT 1', [
          owner,
          desc,
        ]);

        let productId: number;
        let sizeValue: number | null;
        let sizeUnit: string | null;
        let weighted: boolean;

        if (prodRes.rows[0]) {
          productId = num(prodRes.rows[0].id);
          sizeValue = nullableNum(prodRes.rows[0].size_value);
          sizeUnit = prodRes.rows[0].size_unit ? String(prodRes.rows[0].size_unit) : null;
          weighted = Boolean(prodRes.rows[0].weighted);
          await client.query(
            `UPDATE compras.products
             SET frequency = frequency + 1, last_seen = GREATEST(COALESCE(last_seen, $1::date), $1::date)
             WHERE owner = $2 AND id = $3`,
            [parsed.date, owner, productId],
          );
        } else {
          const sz = parseSize(desc);
          const rules = defaultRules(desc, category);
          sizeValue = sz.sizeValue;
          sizeUnit = sz.sizeUnit;
          weighted = sz.weighted;
          const insProd = await client.query<{ id: unknown }>(
            `INSERT INTO compras.products(
               owner, name, category, size_value, size_unit, weighted, store_lock, brand_lock,
               frequency, last_seen, brand, family
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,1,$9,$10,$11)
             RETURNING id`,
            [
              owner,
              desc,
              category,
              sizeValue != null ? toNumericScale(sizeValue, 3) : null,
              sizeUnit,
              weighted,
              rules.store_lock,
              rules.brand_lock,
              parsed.date,
              detectBrand(desc),
              detectFamily(desc),
            ],
          );
          productId = num(insProd.rows[0]?.id);
        }

        await client.query(
          `INSERT INTO compras.ticket_lines(owner, ticket_id, product_id, category, description, unit_price, qty, amount)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [
            owner,
            tid,
            productId,
            line.category?.trim() || null,
            desc,
            toNumericMoney(cents(line.unit_price)),
            toNumericScale(line.qty, 3),
            toNumericMoney(cents(line.amount)),
          ],
        );

        let packValue = sizeValue;
        let packUnit = sizeUnit;
        let perBase = cents(line.unit_price);
        let baseUnit = 'pack';
        if (weighted) {
          packValue = 1;
          packUnit = 'kg';
          perBase = cents(line.unit_price);
          baseUnit = 'kg';
        } else if (sizeValue && sizeValue > 0 && sizeUnit) {
          const norm = normalizePrice(line.unit_price, sizeValue, sizeUnit);
          perBase = norm.perBase;
          baseUnit = norm.baseUnit;
        }

        if (line.unit_price > 0) {
          await client.query(
            `INSERT INTO compras.prices(
               owner, product_id, store_code, price, pack_value, pack_unit, pack_count,
               per_base, base_unit, source, same_brand, ticket_id, observed_at
             ) VALUES ($1,$2,$3,$4,$5,$6,1,$7,$8,'ticket',TRUE,$9,$10)`,
            [
              owner,
              productId,
              storeCode,
              toNumericMoney(cents(line.unit_price)),
              packValue != null ? toNumericScale(packValue, 3) : null,
              packUnit,
              toNumericScale(perBase, 4),
              baseUnit,
              tid,
              parsed.date,
            ],
          );
        }
      }
      return tid;
    });

    const ticket = await this.getTicket(owner, ticketId);
    if (!ticket) throw new ComprasError(500, 'No se pudo cargar el ticket importado');
    return { ticket, verification };
  }

  async deleteTicket(owner: string, ticketId: number): Promise<{ deleted: boolean }> {
    const res = await this.pool.query('DELETE FROM compras.tickets WHERE owner = $1 AND id = $2', [owner, ticketId]);
    if (!res.rowCount) throw new ComprasError(404, 'Ticket inexistente');
    return { deleted: true };
  }

  getQuotes(owner: string, productId: number, now = new Date()): Promise<ComprasQuotesResponse> {
    return quotesMod.getQuotes(this.pool, owner, productId, (o, id, n) => this.getProduct(o, id, n), now);
  }

  refreshQuotes(owner: string, productId: number, ctx: ComprasQuoteContext): Promise<ComprasQuotesResponse> {
    return quotesMod.refreshQuotes(this.pool, owner, productId, (o, id, n) => this.getProduct(o, id, n), ctx);
  }

  alternatives(owner: string, productId: number, opts?: { qty?: number; now?: Date }): Promise<ComprasAlternativesResponse> {
    return quotesMod.alternatives(this.pool, owner, productId, (o, id, n) => this.getProduct(o, id, n), opts);
  }

  searchAlternatives(owner: string, productId: number, ctx: ComprasQuoteContext): Promise<ComprasAlternativesResponse> {
    return quotesMod.searchAlternatives(this.pool, owner, productId, (o, id, n) => this.getProduct(o, id, n), ctx);
  }

  confirmCandidate(owner: string, candId: number, now = new Date()): Promise<ComprasQuotesResponse> {
    return quotesMod.confirmCandidate(this.pool, owner, candId, (o, id, n) => this.getProduct(o, id, n), now);
  }

  rejectCandidate(owner: string, candId: number, now = new Date()): Promise<ComprasQuotesResponse> {
    return quotesMod.rejectCandidate(this.pool, owner, candId, (o, id, n) => this.getProduct(o, id, n), now);
  }

  candidateToProduct(owner: string, candId: number, now = new Date()): Promise<ComprasProductDetail> {
    return quotesMod.candidateToProduct(this.pool, owner, candId, (o, id, n) => this.getProduct(o, id, n), now);
  }
}
