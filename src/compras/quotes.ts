// Cotizaciones externas bajo demanda sobre PostgreSQL (portado de nutrify/src/quotes.js).
// Busca el producto en las tiendas, guarda candidatos, acepta sólo coincidencias exactas
// y deja el resto para que el usuario confirme o descarte. Todas las consultas aisladas por `owner`.
import type { Pool, PoolClient } from '../db/pool.js';
import { ComprasError } from './errors.js';
import { classifyCandidate, MATCH_LABELS } from './lib/match.js';
import { assertPriceAllowed, storeAllowed } from './lib/rules.js';
import { detectBrand, detectFamily, detectVariant, familyLabel, sameBrand, sameVariant, searchQuery } from './lib/taxonomy.js';
import { cents, normalize, toNumericMoney, toNumericScale } from './lib/text.js';
import { baseUnitOf, normalizePrice, offerPackBase, packBaseQty, packLabel, type ParsedPack, type SizeUnit } from './lib/units.js';
import { MANUAL_SOURCES, type PriceSource, type SourceProduct } from './sources/index.js';
import type {
  ComprasAlternativeItem,
  ComprasAlternativesResponse,
  ComprasPriceRow,
  ComprasProductDetail,
  ComprasQuoteCandidate,
  ComprasQuoteContext,
  ComprasQuotesResponse,
  ComprasStoreQuoteView,
} from './types.js';

export const COOLDOWN_MINUTES = 10;
export const STALE_DAYS = 30;
const MAX_CONCURRENT = 2;
const MAX_ALTERNATIVES_PER_STORE = 10;
let running = 0;

export const STATUS_LABELS: Record<string, string> = {
  ok: 'Precio actual',
  unavailable: 'Sin stock online',
  probable: 'Coincidencia probable: confirmá',
  check: 'Precio dudoso: revisá',
  none: 'Sin coincidencia',
  error: 'Error de la fuente',
  not_applicable: 'No aplica (regla)',
  restricted: 'Sin consulta automática',
};

type PgLike = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

function nullableNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function isoDate(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v).trim().slice(0, 10);
}

function isoTs(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString();
  return String(v).trim();
}

function ageDays(iso: string | null | undefined, now = new Date()): number | null {
  if (!iso) return null;
  const ts = Date.parse(iso.length === 10 ? `${iso}T12:00:00Z` : iso);
  if (!Number.isFinite(ts)) return null;
  return Math.floor((now.getTime() - ts) / 86_400_000);
}

function normalizeBrand(b: string | null | undefined): string | null {
  const s = normalize(b);
  return s || null;
}

function dedupe(list: SourceProduct[]): SourceProduct[] {
  const seen = new Set<string>();
  return list.filter((c) => {
    const k = c.external_id || `${c.title}|${c.price}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function candidatePerBase(c: SourceProduct): { perBase: number; baseUnit: 'kg' | 'l' | 'u'; packBase: number } | null {
  if (!(c.price && c.price > 0) || !c.pack || c.pack.ambiguous) return null;
  const qty = packBaseQty(c.pack);
  const baseUnit = baseUnitOf(c.pack.unit, c.pack.weighted);
  return qty && qty > 0 && baseUnit ? { perBase: c.price / qty, baseUnit, packBase: qty } : null;
}

function mapCandRow(r: Record<string, unknown>): ComprasQuoteCandidate {
  const packTotal = nullableNum(r.pack_total);
  const packCount = nullableNum(r.pack_count) ?? 1;
  const packValue = nullableNum(r.pack_value);
  const packUnit = (r.pack_unit ? String(r.pack_unit) : null) as SizeUnit | null;
  const weighted = Boolean(r.weighted);
  const match = String(r.match);
  return {
    id: num(r.id),
    product_id: num(r.product_id),
    store_code: String(r.store_code),
    kind: String(r.kind) as 'match' | 'alternative',
    external_id: r.external_id ? String(r.external_id) : null,
    ean: r.ean ? String(r.ean) : null,
    title: String(r.title),
    brand: r.brand ? String(r.brand) : null,
    url: r.url ? String(r.url) : null,
    price: nullableNum(r.price),
    available: Boolean(r.available),
    pack_count: packCount,
    pack_value: packValue,
    pack_unit: packUnit,
    pack_total: packTotal,
    weighted,
    ambiguous: Boolean(r.ambiguous),
    per_base: nullableNum(r.per_base),
    base_unit: r.base_unit ? String(r.base_unit) : null,
    promo_text: r.promo_text ? String(r.promo_text) : null,
    match,
    match_label: MATCH_LABELS[match as keyof typeof MATCH_LABELS] ?? match,
    pack_label:
      packTotal && packValue && packUnit
        ? packLabel({ count: packCount, unitValue: packValue, unit: packUnit, total: packTotal, weighted, ambiguous: Boolean(r.ambiguous) })
        : 'sin tamaño',
    reasons: String(r.reasons ?? ''),
    same_brand: r.same_brand == null ? null : Boolean(r.same_brand),
    same_variant: r.same_variant == null ? null : Boolean(r.same_variant),
    fetched_at: isoTs(r.fetched_at),
  };
}

function packFromCand(c: ComprasQuoteCandidate): ParsedPack | null {
  if (!c.pack_total || !c.pack_value || !c.pack_unit) return null;
  return {
    count: c.pack_count ?? 1,
    unitValue: c.pack_value,
    unit: c.pack_unit as SizeUnit,
    total: c.pack_total,
    weighted: c.weighted,
    ambiguous: c.ambiguous,
  };
}

function mapPriceRow(r: Record<string, unknown>, now = new Date()): ComprasPriceRow {
  const observedAt = isoDate(r.observed_at);
  const age = ageDays(observedAt, now);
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
    fetched_at: r.fetched_at ? isoTs(r.fetched_at) : null,
    age_days: age,
    stale: age != null && age > STALE_DAYS,
  };
}

async function linksFor(db: PgLike, owner: string, productId: number): Promise<Record<string, { confirmed: Set<string>; rejected: Set<string> }>> {
  const res = await db.query<{ store_code: string; external_id: string; status: string }>(
    'SELECT store_code, external_id, status FROM compras.product_links WHERE owner = $1 AND product_id = $2',
    [owner, productId],
  );
  const out: Record<string, { confirmed: Set<string>; rejected: Set<string> }> = {};
  for (const l of res.rows) {
    out[l.store_code] ??= { confirmed: new Set(), rejected: new Set() };
    if (l.status === 'confirmed') out[l.store_code]!.confirmed.add(l.external_id);
    else if (l.status === 'rejected') out[l.store_code]!.rejected.add(l.external_id);
  }
  return out;
}

async function referencePerBase(
  db: PgLike,
  owner: string,
  productId: number,
  excludeStore: string,
): Promise<{ value: number; unit: string } | null> {
  const res = await db.query<{ per_base: unknown; base_unit: string }>(
    `SELECT per_base, base_unit
     FROM compras.prices
     WHERE owner = $1 AND product_id = $2 AND store_code != $3 AND base_unit != 'pack'
     ORDER BY observed_at DESC, id DESC
     LIMIT 12`,
    [owner, productId, excludeStore],
  );
  const vals = res.rows
    .map((r) => num(r.per_base))
    .filter((v) => v > 0)
    .sort((a, b) => a - b);
  return vals.length ? { value: vals[Math.floor(vals.length / 2)]!, unit: res.rows[0]!.base_unit } : null;
}

async function insertOnlinePrice(
  db: PgLike,
  owner: string,
  productId: number,
  storeCode: string,
  c: {
    external_id?: string | null;
    ean?: string | null;
    title?: string | null;
    url?: string | null;
    price: number | null;
    pack?: ParsedPack | null;
    promo?: string | null;
  },
  meta: { today: string; nowIso: string },
): Promise<number | null> {
  if (!(c.price && c.price > 0)) return null;
  const externalId = c.external_id || null;
  const priceMoney = toNumericMoney(cents(c.price))!;
  const prevRes = await db.query<{ id: unknown }>(
    `SELECT id FROM compras.prices
     WHERE owner = $1 AND product_id = $2 AND store_code = $3 AND source = 'online'
       AND observed_at = $4 AND external_id IS NOT DISTINCT FROM $5 AND price = $6
     LIMIT 1`,
    [owner, productId, storeCode, meta.today, externalId, priceMoney],
  );
  if (prevRes.rows[0]) {
    const id = num(prevRes.rows[0].id);
    await db.query('UPDATE compras.prices SET fetched_at = $1 WHERE owner = $2 AND id = $3', [meta.nowIso, owner, id]);
    return id;
  }

  const pack = c.pack && !c.pack.ambiguous ? c.pack : null;
  let packValue: number | null = null;
  let packUnit: string | null = null;
  let packCount = 1;
  let perBase = c.price;
  let baseUnit = 'pack';
  if (pack?.weighted) {
    packValue = 1;
    packUnit = 'kg';
    perBase = c.price;
    baseUnit = 'kg';
  } else if (pack) {
    packValue = pack.unitValue;
    packUnit = pack.unit;
    packCount = pack.count;
    ({ perBase, baseUnit } = normalizePrice(c.price, pack.total, pack.unit));
  }

  const insRes = await db.query<{ id: unknown }>(
    `INSERT INTO compras.prices(
       owner, product_id, store_code, price, pack_value, pack_unit, pack_count, per_base, base_unit,
       source, same_brand, observed_at, url, title, external_id, ean, promo_text, fetched_at
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'online',TRUE,$10,$11,$12,$13,$14,$15,$16)
     RETURNING id`,
    [
      owner,
      productId,
      storeCode,
      priceMoney,
      toNumericScale(packValue, 3),
      packUnit,
      toNumericScale(packCount, 3),
      toNumericScale(perBase, 4),
      baseUnit,
      meta.today,
      c.url ?? null,
      c.title ?? null,
      externalId,
      c.ean ?? null,
      c.promo ?? null,
      meta.nowIso,
    ],
  );
  return num(insRes.rows[0]?.id);
}

export type LoadProductFn = (owner: string, productId: number, now?: Date) => Promise<ComprasProductDetail | null>;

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

export async function getQuotes(
  pool: Pool,
  owner: string,
  productId: number,
  loadProduct: LoadProductFn,
  now = new Date(),
): Promise<ComprasQuotesResponse> {
  const product = await loadProduct(owner, productId, now);
  if (!product) throw new ComprasError(404, 'Producto inexistente');

  const [storesRes, candsRes, currentRes] = await Promise.all([
    pool.query<Record<string, unknown>>(
      'SELECT code, name, kind, active, position FROM compras.stores WHERE owner = $1 ORDER BY position ASC, code ASC',
      [owner],
    ),
    pool.query<Record<string, unknown>>(
      `SELECT * FROM compras.quote_candidates
       WHERE owner = $1 AND product_id = $2 AND kind = 'match'
       ORDER BY store_code ASC, available DESC, price ASC NULLS LAST`,
      [owner, productId],
    ),
    pool.query<Record<string, unknown>>(
      `SELECT * FROM (
         SELECT p.*, ROW_NUMBER() OVER (PARTITION BY store_code ORDER BY observed_at DESC, id DESC) AS rn
         FROM compras.prices p
         WHERE p.owner = $1 AND p.product_id = $2 AND p.source != 'ticket'
       ) ranked
       WHERE rn = 1`,
      [owner, productId],
    ),
  ]);

  const cands = candsRes.rows.map(mapCandRow);
  const current = currentRes.rows.map((r) => mapPriceRow(r, now));
  const byStore: ComprasStoreQuoteView[] = storesRes.rows.map((s) => {
    const code = String(s.code);
    const cur = current.find((c) => c.store_code === code) ?? null;
    const st = product.quoteStatus[code] ?? null;
    const manual = MANUAL_SOURCES[code];
    let status = st?.status ?? (manual ? manual.status : 'pending');
    let detail = st?.detail ?? (manual ? manual.detail : 'Todavía no se buscó');
    if (!storeAllowed(product, code)) {
      status = 'not_applicable';
      detail = `Se compra sólo en ${product.store_lock}`;
    }
    return {
      code,
      name: String(s.name),
      kind: String(s.kind ?? 'manual'),
      active: Boolean(s.active),
      status,
      status_label: STATUS_LABELS[status] ?? (status === 'pending' ? 'Sin buscar' : status === 'manual' ? 'Carga manual' : status),
      detail,
      checked_at: st?.checked_at ?? null,
      current: cur,
      candidates: cands.filter((c) => c.store_code === code && c.match !== 'exact'),
      exact: cands.filter((c) => c.store_code === code && c.match === 'exact'),
    };
  });
  return { product, stores: byStore };
}

export async function refreshQuotes(
  pool: Pool,
  owner: string,
  productId: number,
  loadProduct: LoadProductFn,
  ctx: ComprasQuoteContext,
): Promise<ComprasQuotesResponse> {
  const now = ctx.now ?? new Date();
  const productRes = await pool.query<Record<string, unknown>>(
    'SELECT * FROM compras.products WHERE owner = $1 AND id = $2',
    [owner, productId],
  );
  const rawProduct = productRes.rows[0];
  if (!rawProduct) throw new ComprasError(404, 'Producto inexistente');

  const lastRes = await pool.query<{ t: unknown }>(
    `SELECT MAX(checked_at) AS t FROM compras.quote_status WHERE owner = $1 AND product_id = $2 AND status != 'not_applicable'`,
    [owner, productId],
  );
  const lastTs = lastRes.rows[0]?.t ? new Date(String(lastRes.rows[0].t)).getTime() : NaN;
  if (!ctx.force && Number.isFinite(lastTs) && now.getTime() - lastTs < COOLDOWN_MINUTES * 60_000) {
    return { ...(await getQuotes(pool, owner, productId, loadProduct, now)), cached: true };
  }
  if (running >= MAX_CONCURRENT) {
    throw new ComprasError(429, 'Hay otras actualizaciones en curso. Probá en unos segundos');
  }

  running++;
  try {
    const nowIso = now.toISOString();
    const today = nowIso.slice(0, 10);
    const activeRes = await pool.query<{ code: string }>('SELECT code FROM compras.stores WHERE owner = $1 AND active = TRUE', [owner]);
    const active = new Set(activeRes.rows.map((r) => r.code));
    const targets = ctx.sources.filter((s) => active.has(s.code));
    const links = await linksFor(pool, owner, productId);
    const statuses: Record<string, { status: string; detail: string | null }> = {};

    let p = {
      id: num(rawProduct.id),
      name: String(rawProduct.name),
      brand: rawProduct.brand ? String(rawProduct.brand) : null,
      family: rawProduct.family ? String(rawProduct.family) : null,
      ean: rawProduct.ean ? String(rawProduct.ean) : null,
      size_value: nullableNum(rawProduct.size_value),
      size_unit: rawProduct.size_unit ? String(rawProduct.size_unit) : null,
      weighted: Boolean(rawProduct.weighted),
      store_lock: rawProduct.store_lock ? String(rawProduct.store_lock) : null,
    };

    const query = searchQuery(p);
    const runnable = targets.filter((s) => {
      if (!storeAllowed(p, s.code)) {
        statuses[s.code] = { status: 'not_applicable', detail: `Se compra sólo en ${p.store_lock}` };
        return false;
      }
      return true;
    });

    const fetchStore = async (s: PriceSource, ean: string | null) => {
      try {
        let r = await s.search(query, ctx.fetcher ? { fetcher: ctx.fetcher } : {});
        if (ean && s.byEan) {
          r = [...(await s.byEan(ean, ctx.fetcher ? { fetcher: ctx.fetcher } : {})), ...r];
        }
        return { s, r: dedupe(r), error: null as Error | null };
      } catch (e) {
        return { s, r: [] as SourceProduct[], error: e instanceof Error ? e : new Error(String(e)) };
      }
    };

    let results = await Promise.all(runnable.map((s) => fetchStore(s, p.ean)));

    // Aprender el EAN sólo con evidencia fuerte en coincidencias exactas.
    if (!p.ean) {
      const tier0 = new Set<string>();
      const tier1 = new Set<string>();
      for (const { s, r, error } of results) {
        if (error) continue;
        for (const c of r) {
          if (!c.ean) continue;
          const k = classifyCandidate(p, c, links[s.code]);
          if (k.match !== 'exact') continue;
          if (k.reasons[0] === 'Confirmado por vos' || k.reasons[0] === 'Mismo nombre, marca y tamaño') tier0.add(c.ean);
          else if (c.available) tier1.add(c.ean);
        }
      }
      const eans = tier0.size ? tier0 : tier1;
      if (eans.size === 1) {
        const [ean] = [...eans];
        p = { ...p, ean: ean! };
        await pool.query('UPDATE compras.products SET ean = $1 WHERE owner = $2 AND id = $3 AND ean IS NULL', [ean, owner, productId]);
        results = await Promise.all(
          results.map(async (x) => {
            if (x.error || !x.s.byEan) return x;
            try {
              const extra = await x.s.byEan(ean!, ctx.fetcher ? { fetcher: ctx.fetcher } : {});
              return { s: x.s, r: dedupe([...extra, ...x.r]), error: null };
            } catch {
              return x;
            }
          }),
        );
      }
    }

    const writes: Array<{
      s: PriceSource;
      keep: Array<{ c: SourceProduct; k: ReturnType<typeof classifyCandidate> }>;
      chosen: { c: SourceProduct; k: ReturnType<typeof classifyCandidate> } | null;
    }> = [];

    for (const { s, r, error } of results) {
      if (error) {
        statuses[s.code] = { status: 'error', detail: error.message };
        continue;
      }
      const classified = r.map((c) => ({ c, k: classifyCandidate(p, c, links[s.code]) })).filter(({ k }) => k.match !== 'unrelated');
      const exact = classified.filter(({ k }) => k.match === 'exact');
      const exactAvail = exact.filter(({ c }) => c.available && c.price && c.price > 0);
      const probable = classified.filter(({ k }) => k.match === 'probable');
      let chosen = exactAvail.find(({ k }) => k.reasons[0] === 'Confirmado por vos') ?? exactAvail[0] ?? null;
      let check: string | null = null;
      if (chosen) {
        const pb = candidatePerBase(chosen.c);
        const ref = await referencePerBase(pool, owner, productId, s.code);
        if (pb && ref && ref.unit === pb.baseUnit && (pb.perBase < ref.value * 0.35 || pb.perBase > ref.value * 3)) {
          check = `Precio fuera de rango frente a otros precios del producto (${Math.round(pb.perBase)} vs ${Math.round(ref.value)} por ${ref.unit})`;
          chosen.k = { ...chosen.k, match: 'probable', reasons: [...chosen.k.reasons, 'Precio dudoso'] };
          chosen = null;
        }
      }
      if (chosen) statuses[s.code] = { status: 'ok', detail: chosen.k.reasons.join('; ') };
      else if (check) statuses[s.code] = { status: 'check', detail: check };
      else if (exact.length) statuses[s.code] = { status: 'unavailable', detail: 'El producto aparece sin stock o sin precio online' };
      else if (probable.length) {
        statuses[s.code] = { status: 'probable', detail: `${probable.length} resultado(s) parecido(s): confirmá si es el mismo producto` };
      } else statuses[s.code] = { status: 'none', detail: `Sin coincidencia para "${query}"` };

      const alts = classified.filter(({ k }) => k.match === 'alternative').slice(0, MAX_ALTERNATIVES_PER_STORE);
      const keep = [...classified.filter(({ k }) => ['exact', 'probable', 'rejected'].includes(k.match)), ...alts];
      writes.push({ s, keep, chosen });
    }

    await withTx(pool, async (client) => {
      for (const { s, keep, chosen } of writes) {
        await client.query('DELETE FROM compras.quote_candidates WHERE owner = $1 AND product_id = $2 AND store_code = $3', [
          owner,
          productId,
          s.code,
        ]);
        for (const { c, k } of keep) {
          const pb = candidatePerBase(c);
          await client.query(
            `INSERT INTO compras.quote_candidates(
               owner, product_id, store_code, kind, external_id, ean, title, brand, url, price, available,
               pack_count, pack_value, pack_unit, pack_total, weighted, ambiguous, per_base, base_unit,
               promo_text, match, reasons, same_brand, same_variant, fetched_at
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
            [
              owner,
              productId,
              s.code,
              k.match === 'alternative' ? 'alternative' : 'match',
              c.external_id || null,
              c.ean,
              c.title,
              c.brand,
              c.url,
              c.price != null ? toNumericMoney(cents(c.price)) : null,
              c.available,
              c.pack?.count != null ? toNumericScale(c.pack.count, 3) : null,
              c.pack?.unitValue != null ? toNumericScale(c.pack.unitValue, 3) : null,
              c.pack?.unit ?? null,
              c.pack?.total != null ? toNumericScale(c.pack.total, 3) : null,
              Boolean(c.pack?.weighted),
              Boolean(c.pack?.ambiguous),
              pb ? toNumericScale(pb.perBase, 4) : null,
              pb?.baseUnit ?? null,
              c.promo ?? null,
              k.match,
              k.reasons.join('; '),
              k.sameBrand,
              k.sameVariant,
              nowIso,
            ],
          );
        }
        if (chosen) {
          await insertOnlinePrice(client, owner, productId, s.code, chosen.c, { today, nowIso });
        }
      }
      for (const [code, st] of Object.entries(statuses)) {
        await client.query(
          `INSERT INTO compras.quote_status(owner, product_id, store_code, status, detail, checked_at)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (owner, product_id, store_code)
           DO UPDATE SET status = EXCLUDED.status, detail = EXCLUDED.detail, checked_at = EXCLUDED.checked_at`,
          [owner, productId, code, st.status, st.detail?.slice(0, 300) ?? null, nowIso],
        );
      }
    });

    return { ...(await getQuotes(pool, owner, productId, loadProduct, now)), cached: false, query };
  } finally {
    running--;
  }
}

async function getCandidate(db: PgLike, owner: string, id: number): Promise<ComprasQuoteCandidate> {
  const res = await db.query<Record<string, unknown>>('SELECT * FROM compras.quote_candidates WHERE owner = $1 AND id = $2', [owner, id]);
  if (!res.rows[0]) throw new ComprasError(404, 'Resultado inexistente. Volvé a actualizar las cotizaciones');
  return mapCandRow(res.rows[0]);
}

export async function confirmCandidate(
  pool: Pool,
  owner: string,
  candId: number,
  loadProduct: LoadProductFn,
  now = new Date(),
): Promise<ComprasQuotesResponse> {
  const c = await getCandidate(pool, owner, candId);
  const pRes = await pool.query<Record<string, unknown>>('SELECT * FROM compras.products WHERE owner = $1 AND id = $2', [owner, c.product_id]);
  const prod = pRes.rows[0];
  if (!prod) throw new ComprasError(404, 'Producto inexistente');

  assertPriceAllowed(
    { name: String(prod.name), store_lock: prod.store_lock ? String(prod.store_lock) : null, brand_lock: Boolean(prod.brand_lock) },
    c.store_code,
    true,
  );
  if (c.ambiguous) {
    throw new ComprasError(422, 'La presentación es ambigua (multipack). Registrá la oferta a mano con precio y unidades');
  }

  const nowIso = now.toISOString();
  const today = nowIso.slice(0, 10);
  await withTx(pool, async (client) => {
    await client.query(
      `INSERT INTO compras.product_links(owner, product_id, store_code, external_id, status, title, url, ean)
       VALUES ($1,$2,$3,$4,'confirmed',$5,$6,$7)
       ON CONFLICT (owner, product_id, store_code, external_id) DO UPDATE SET status = 'confirmed'`,
      [owner, c.product_id, c.store_code, c.external_id ?? c.title, c.title, c.url, c.ean],
    );
    if (c.ean) {
      await client.query('UPDATE compras.products SET ean = $1 WHERE owner = $2 AND id = $3 AND ean IS NULL', [c.ean, owner, c.product_id]);
    }
    await client.query(
      `UPDATE compras.quote_candidates SET match = 'exact', reasons = 'Confirmado por vos', kind = 'match' WHERE owner = $1 AND id = $2`,
      [owner, c.id],
    );
    let status = 'unavailable';
    if (c.available && c.price && c.price > 0) {
      await insertOnlinePrice(client, owner, c.product_id, c.store_code, { ...c, pack: packFromCand(c), promo: c.promo_text }, { today, nowIso });
      status = 'ok';
    }
    await client.query(
      `INSERT INTO compras.quote_status(owner, product_id, store_code, status, detail, checked_at)
       VALUES ($1,$2,$3,$4,'Confirmado por vos',$5)
       ON CONFLICT (owner, product_id, store_code)
       DO UPDATE SET status = EXCLUDED.status, detail = EXCLUDED.detail, checked_at = EXCLUDED.checked_at`,
      [owner, c.product_id, c.store_code, status, nowIso],
    );
  });

  return getQuotes(pool, owner, c.product_id, loadProduct, now);
}

export async function rejectCandidate(
  pool: Pool,
  owner: string,
  candId: number,
  loadProduct: LoadProductFn,
  now = new Date(),
): Promise<ComprasQuotesResponse> {
  const c = await getCandidate(pool, owner, candId);
  await withTx(pool, async (client) => {
    await client.query(
      `INSERT INTO compras.product_links(owner, product_id, store_code, external_id, status, title, url, ean)
       VALUES ($1,$2,$3,$4,'rejected',$5,$6,$7)
       ON CONFLICT (owner, product_id, store_code, external_id) DO UPDATE SET status = 'rejected'`,
      [owner, c.product_id, c.store_code, c.external_id ?? c.title, c.title, c.url, c.ean],
    );
    await client.query(
      `UPDATE compras.quote_candidates SET match = 'rejected', reasons = 'Descartado por vos' WHERE owner = $1 AND id = $2`,
      [owner, c.id],
    );
    await client.query(
      `DELETE FROM compras.prices
       WHERE owner = $1 AND product_id = $2 AND store_code = $3 AND source = 'online' AND external_id IS NOT DISTINCT FROM $4`,
      [owner, c.product_id, c.store_code, c.external_id],
    );
  });
  return getQuotes(pool, owner, c.product_id, loadProduct, now);
}

export async function alternatives(
  pool: Pool,
  owner: string,
  productId: number,
  loadProduct: LoadProductFn,
  opts: { qty?: number; now?: Date } = {},
): Promise<ComprasAlternativesResponse> {
  const now = opts.now ?? new Date();
  const product = await loadProduct(owner, productId, now);
  if (!product) throw new ComprasError(404, 'Producto inexistente');

  const listRes = await pool.query<{ id: unknown; qty: unknown }>(
    'SELECT id, qty FROM compras.list_items WHERE owner = $1 AND product_id = $2',
    [owner, productId],
  );
  const listItem = listRes.rows[0] ? { id: num(listRes.rows[0].id), qty: num(listRes.rows[0].qty) } : null;
  const q = opts.qty && opts.qty > 0 ? opts.qty : listItem?.qty ?? 1;
  const baseQty = product.baseQty;
  const baseUnit = product.baseUnit;
  const need = baseQty ? cents(q * baseQty) : null;
  const myVariant = product.variant ?? [];
  const lock = product.store_lock;
  const rows: ComprasAlternativeItem[] = [];

  const block = (brand: string | null | undefined) =>
    product.brand_lock && !sameBrand(product.brand, brand) ? 'Marca fija: no se reemplaza por otra marca' : null;
  const costLine = (price: number | null, packBase: number | null) => {
    if (!need || !(packBase && packBase > 0) || !(price && price > 0)) return null;
    const packs = Math.max(1, Math.ceil(need / packBase - 1e-6));
    return { packs, cost: cents(packs * price), covers: cents(packs * packBase) };
  };

  const own: Array<{ code: string; o: ComprasPriceRow; cl: { packs: number; cost: number; covers: number } }> = [];
  for (const [code, o] of Object.entries(product.prices)) {
    if (!storeAllowed(product, code)) continue;
    const pb = offerPackBase(product, o) ?? baseQty;
    const cl = costLine(o.price, pb);
    if (cl) own.push({ code, o, cl });
  }
  own.sort((a, b) => a.cl.cost - b.cl.cost);
  const reference = own[0]
    ? {
        store: own[0].code,
        price: own[0].o.price,
        per_base: cents(own[0].o.per_base),
        source: own[0].o.source,
        observed_at: own[0].o.observed_at,
        ...own[0].cl,
      }
    : null;

  if (product.family) {
    const sibsRes = await pool.query<{ id: unknown }>(
      'SELECT id FROM compras.products WHERE owner = $1 AND family = $2 AND id != $3',
      [owner, product.family, product.id],
    );
    for (const r of sibsRes.rows) {
      const sp = await loadProduct(owner, num(r.id), now);
      if (!sp || sp.baseUnit !== baseUnit) continue;
      let best: { code: string; o: ComprasPriceRow; cl: { packs: number; cost: number; covers: number } } | null = null;
      for (const [code, o] of Object.entries(sp.prices)) {
        if (lock && code !== lock) continue;
        if (!storeAllowed(sp, code)) continue;
        const cl = costLine(o.price, offerPackBase(sp, o) ?? sp.baseQty);
        if (cl && (!best || cl.cost < best.cl.cost)) best = { code, o, cl };
      }
      rows.push({
        kind: 'catalog',
        product_id: sp.id,
        title: sp.name,
        brand: sp.brand || null,
        store: best?.code ?? null,
        price: best?.o.price ?? null,
        per_base: best ? cents(best.o.per_base) : null,
        base_unit: best?.o.base_unit ?? baseUnit,
        source: best?.o.source ?? null,
        observed_at: best?.o.observed_at ?? null,
        stale: best ? (ageDays(best.o.observed_at, now) ?? 0) > STALE_DAYS : false,
        url: best?.o.url ?? null,
        pack_label: sp.weighted
          ? 'por kg'
          : sp.size_value && sp.size_unit
            ? packLabel({ count: 1, unitValue: sp.size_value, unit: sp.size_unit, total: sp.size_value, weighted: false, ambiguous: false })
            : 'sin tamaño',
        same_brand: sameBrand(product.brand, sp.brand),
        same_variant: sameVariant(myVariant, detectVariant(sp.name, product.family)),
        available: Boolean(best),
        blocked: block(sp.brand) ?? (sp.store_lock && lock && sp.store_lock !== lock ? `Se compra sólo en ${sp.store_lock}` : null),
        ...(best?.cl ?? { packs: null, cost: null, covers: null }),
      });
    }
  }

  const candsRes = await pool.query<Record<string, unknown>>(
    `SELECT * FROM compras.quote_candidates
     WHERE owner = $1 AND product_id = $2 AND (kind = 'alternative' OR match = 'probable') AND match != 'rejected'`,
    [owner, productId],
  );
  const seen = new Set<string>();
  for (const c of candsRes.rows.map(mapCandRow)) {
    if (lock && c.store_code !== lock) continue;
    const key = `${c.store_code}|${c.external_id ?? c.title}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const comparable = c.base_unit === baseUnit && Boolean(c.per_base && c.per_base > 0);
    const packBase = comparable && c.price && c.per_base ? c.price / c.per_base : null;
    const cl = c.available && comparable ? costLine(c.price, packBase) : null;
    rows.push({
      kind: 'online',
      candidate_id: c.id,
      title: c.title,
      brand: c.brand,
      store: c.store_code,
      price: c.price,
      per_base: c.per_base ? cents(c.per_base) : null,
      base_unit: c.base_unit,
      source: 'online',
      observed_at: c.fetched_at.slice(0, 10),
      url: c.url,
      pack_label: c.pack_label,
      same_brand: c.same_brand,
      same_variant: c.same_variant,
      available: c.available,
      ambiguous: c.ambiguous,
      blocked:
        block(c.brand) ??
        (c.ambiguous ? 'Presentación ambigua (multipack): registrala a mano si te sirve' : !comparable ? 'Tamaño no comparable' : null),
      ...(cl ?? { packs: null, cost: null, covers: null }),
    });
  }

  rows.sort(
    (a, b) =>
      Number(Boolean(a.blocked)) - Number(Boolean(b.blocked)) ||
      Number(b.available) - Number(a.available) ||
      (a.cost ?? Infinity) - (b.cost ?? Infinity),
  );

  return {
    product: {
      id: product.id,
      name: product.name,
      brand: product.brand,
      family: product.family,
      family_label: familyLabel(product.family),
      variant: myVariant,
      brand_lock: product.brand_lock,
      store_lock: product.store_lock,
      weighted: product.weighted,
    },
    qty: q,
    need,
    base_unit: baseUnit,
    in_list: listItem,
    reference,
    items: rows,
    note:
      'Comparación por precio y cantidad (paquetes enteros para cubrir lo mismo). La familia se infiere del nombre: ' +
      'no implica equivalencia nutricional ni de ingredientes. Revisá la etiqueta antes de cambiar.',
  };
}

export async function searchAlternatives(
  pool: Pool,
  owner: string,
  productId: number,
  loadProduct: LoadProductFn,
  ctx: ComprasQuoteContext,
): Promise<ComprasAlternativesResponse> {
  const now = ctx.now ?? new Date();
  const productRes = await pool.query<Record<string, unknown>>(
    'SELECT * FROM compras.products WHERE owner = $1 AND id = $2',
    [owner, productId],
  );
  const raw = productRes.rows[0];
  if (!raw) throw new ComprasError(404, 'Producto inexistente');
  if (!raw.family) throw new ComprasError(422, 'El producto no tiene familia asignada: editalo para poder buscar alternativas');
  if (running >= MAX_CONCURRENT) throw new ComprasError(429, 'Hay otras actualizaciones en curso. Probá en unos segundos');

  running++;
  try {
    const activeRes = await pool.query<{ code: string }>('SELECT code FROM compras.stores WHERE owner = $1 AND active = TRUE', [owner]);
    const active = new Set(activeRes.rows.map((r) => r.code));
    const p = {
      name: String(raw.name),
      brand: raw.brand ? String(raw.brand) : null,
      family: raw.family ? String(raw.family) : null,
      ean: raw.ean ? String(raw.ean) : null,
      size_value: nullableNum(raw.size_value),
      size_unit: raw.size_unit ? String(raw.size_unit) : null,
      weighted: Boolean(raw.weighted),
      store_lock: raw.store_lock ? String(raw.store_lock) : null,
    };
    const targets = ctx.sources.filter((s) => active.has(s.code) && storeAllowed(p, s.code));
    const q = searchQuery(p, { generic: true });
    const links = await linksFor(pool, owner, productId);
    const results = await Promise.all(
      targets.map(async (s) => {
        try {
          const r = await s.search(q, { ...(ctx.fetcher ? { fetcher: ctx.fetcher } : {}), limit: 20 });
          return { s, r, error: null as Error | null };
        } catch (e) {
          return { s, r: [] as SourceProduct[], error: e instanceof Error ? e : new Error(String(e)) };
        }
      }),
    );
    const nowIso = now.toISOString();
    const errors: Array<{ store: string; error: string }> = [];
    await withTx(pool, async (client) => {
      for (const { s, r, error } of results) {
        if (error) {
          errors.push({ store: s.code, error: error.message });
          continue;
        }
        await client.query(
          `DELETE FROM compras.quote_candidates WHERE owner = $1 AND product_id = $2 AND store_code = $3 AND kind = 'alternative'`,
          [owner, productId, s.code],
        );
        const alts = r
          .map((c) => ({ c, k: classifyCandidate(p, c, links[s.code]) }))
          .filter(({ k }) => k.match === 'alternative')
          .slice(0, 20);
        for (const { c, k } of alts) {
          const pb = candidatePerBase(c);
          await client.query(
            `INSERT INTO compras.quote_candidates(
               owner, product_id, store_code, kind, external_id, ean, title, brand, url, price, available,
               pack_count, pack_value, pack_unit, pack_total, weighted, ambiguous, per_base, base_unit,
               promo_text, match, reasons, same_brand, same_variant, fetched_at
             ) VALUES ($1,$2,$3,'alternative',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,'alternative',$20,$21,$22,$23)`,
            [
              owner,
              productId,
              s.code,
              c.external_id || null,
              c.ean,
              c.title,
              c.brand,
              c.url,
              c.price != null ? toNumericMoney(cents(c.price)) : null,
              c.available,
              c.pack?.count != null ? toNumericScale(c.pack.count, 3) : null,
              c.pack?.unitValue != null ? toNumericScale(c.pack.unitValue, 3) : null,
              c.pack?.unit ?? null,
              c.pack?.total != null ? toNumericScale(c.pack.total, 3) : null,
              Boolean(c.pack?.weighted),
              Boolean(c.pack?.ambiguous),
              pb ? toNumericScale(pb.perBase, 4) : null,
              pb?.baseUnit ?? null,
              c.promo ?? null,
              k.reasons.join('; '),
              k.sameBrand,
              k.sameVariant,
              nowIso,
            ],
          );
        }
      }
    });
    return { ...(await alternatives(pool, owner, productId, loadProduct, { now })), query: q, errors };
  } finally {
    running--;
  }
}

export async function candidateToProduct(
  pool: Pool,
  owner: string,
  candId: number,
  loadProduct: LoadProductFn,
  now = new Date(),
): Promise<ComprasProductDetail> {
  const c = await getCandidate(pool, owner, candId);
  const origRes = await pool.query<Record<string, unknown>>('SELECT * FROM compras.products WHERE owner = $1 AND id = $2', [owner, c.product_id]);
  const orig = origRes.rows[0];
  if (!orig) throw new ComprasError(404, 'Producto origen inexistente');
  if (c.ambiguous) {
    throw new ComprasError(422, 'La presentación es ambigua (multipack): no se puede crear el producto automáticamente');
  }

  const targetId = await withTx(pool, async (client) => {
    let foundId: number | null = null;
    if (c.ean) {
      const byEan = await client.query<{ id: unknown }>('SELECT id FROM compras.products WHERE owner = $1 AND ean = $2 LIMIT 1', [owner, c.ean]);
      if (byEan.rows[0]) foundId = num(byEan.rows[0].id);
    }
    if (!foundId) {
      const byName = await client.query<{ id: unknown }>('SELECT id FROM compras.products WHERE owner = $1 AND lower(name) = lower($2) LIMIT 1', [
        owner,
        c.title,
      ]);
      if (byName.rows[0]) foundId = num(byName.rows[0].id);
    }
    if (!foundId) {
      const pack = packFromCand(c);
      const ins = await client.query<{ id: unknown }>(
        `INSERT INTO compras.products(
           owner, name, category, size_value, size_unit, weighted, store_lock, brand_lock, brand, family, ean, notes
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,FALSE,$8,$9,$10,$11)
         RETURNING id`,
        [
          owner,
          c.title,
          String(orig.category ?? 'Otros'),
          pack && !pack.weighted ? toNumericScale(pack.total, 3) : null,
          pack && !pack.weighted ? pack.unit : null,
          Boolean(pack?.weighted),
          orig.store_lock ? String(orig.store_lock) : null,
          normalizeBrand(c.brand) ?? detectBrand(c.title) ?? null,
          detectFamily(c.title) ?? (orig.family ? String(orig.family) : null),
          c.ean,
          `Creado desde ${c.store_code} como alternativa de "${String(orig.name)}"`,
        ],
      );
      foundId = num(ins.rows[0]?.id);
    }
    await client.query(
      `INSERT INTO compras.product_links(owner, product_id, store_code, external_id, status, title, url, ean)
       VALUES ($1,$2,$3,$4,'confirmed',$5,$6,$7)
       ON CONFLICT (owner, product_id, store_code, external_id) DO UPDATE SET status = 'confirmed'`,
      [owner, foundId, c.store_code, c.external_id ?? c.title, c.title, c.url, c.ean],
    );
    if (c.available && c.price && c.price > 0) {
      await insertOnlinePrice(client, owner, foundId, c.store_code, { ...c, pack: packFromCand(c), promo: c.promo_text }, {
        today: now.toISOString().slice(0, 10),
        nowIso: now.toISOString(),
      });
    }
    return foundId;
  });

  const detail = await loadProduct(owner, targetId, now);
  if (!detail) throw new ComprasError(500, 'No se pudo cargar el producto creado');
  return detail;
}
