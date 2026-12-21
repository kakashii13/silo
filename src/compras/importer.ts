// Importador explícito, transaccional e idempotente desde una copia SQLite de Nutrify al esquema PG `compras`.
// Usa `node:sqlite` (Node >= 22) en modo solo lectura; nunca modifica el origen ni ejecuta auto-seed.
import { DatabaseSync } from 'node:sqlite';
import type { Pool, PoolClient } from '../db/pool.js';
import { toCents, toNumericMoney, toNumericScale } from './lib/text.js';

export interface PgQueryable {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: T[]; rowCount?: number | null }>;
}

export interface PgTransactor {
  connect(): Promise<PgQueryable & { release(): void }>;
}

export interface TicketReconciliation {
  sourceId: number;
  storeCode: string;
  date: string;
  linesCount: number;
  declaredTotalCents: number;
  linesTotalCents: number;
  sumLineAmountsCents: number;
  diffCents: number;
}

export interface ComprasImportReport {
  owner: string;
  dryRun: boolean;
  counts: {
    settings: number;
    stores: number;
    products: number;
    tickets: number;
    ticket_lines: number;
    prices: number;
    stock: number;
    list_items: number;
    product_links: number;
    quote_candidates: number;
    quote_status: number;
  };
  reconciliation: {
    ticketsTotalCents: number;
    ticketsTotal: number;
    perTicket: TicketReconciliation[];
  };
  warnings: string[];
}

export interface ImportOptions {
  sqlitePath: string;
  owner: string;
  dryRun?: boolean;
}

interface SqliteRow {
  [key: string]: unknown;
}

function tableExists(db: DatabaseSync, table: string): boolean {
  const row = db
    .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table) as { ok?: number } | undefined;
  return Boolean(row?.ok);
}

function readAll(db: DatabaseSync, table: string, orderBy = ''): SqliteRow[] {
  if (!tableExists(db, table)) return [];
  return db.prepare(`SELECT * FROM ${table}${orderBy ? ` ORDER BY ${orderBy}` : ''}`).all() as SqliteRow[];
}

function parseJsonSetting(raw: unknown): unknown {
  if (typeof raw !== 'string') return raw ?? null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function cleanDate(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1]! : null;
}

function cleanTimestamp(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;
  // SQLite datetime('now') produce "YYYY-MM-DD HH:MM:SS" en UTC.
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(s)) return s.replace(' ', 'T') + 'Z';
  return s;
}

function asText(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw);
  return s.length ? s : null;
}

function asBool(raw: unknown, fallback = false): boolean {
  if (raw === null || raw === undefined) return fallback;
  return Boolean(Number(raw));
}

function asNullableBool(raw: unknown): boolean | null {
  if (raw === null || raw === undefined) return null;
  return Boolean(Number(raw));
}

/**
 * Importa una copia SQLite de Nutrify al esquema PostgreSQL `compras` dentro de una única transacción.
 * - Idempotente: reimportar la misma copia no duplica filas (upserts por `(owner, source_id)` o clave natural).
 * - Concilia totales de tickets en centavos enteros.
 * - En caso de error o `dryRun: true`, revierte la transacción (`ROLLBACK`).
 */
export async function importComprasFromSqlite(
  pool: Pool | PgTransactor,
  opts: ImportOptions,
): Promise<ComprasImportReport> {
  const owner = opts.owner.trim();
  if (!owner) throw new Error('El parámetro owner es obligatorio');
  const dryRun = Boolean(opts.dryRun);

  const db = new DatabaseSync(opts.sqlitePath, { readOnly: true });
  let settings: SqliteRow[];
  let stores: SqliteRow[];
  let products: SqliteRow[];
  let tickets: SqliteRow[];
  let ticketLines: SqliteRow[];
  let prices: SqliteRow[];
  let stock: SqliteRow[];
  let listItems: SqliteRow[];
  let productLinks: SqliteRow[];
  let quoteCandidates: SqliteRow[];
  let quoteStatus: SqliteRow[];

  try {
    settings = readAll(db, 'settings', 'key');
    stores = readAll(db, 'stores', 'position, code');
    products = readAll(db, 'products', 'id');
    tickets = readAll(db, 'tickets', 'id');
    ticketLines = readAll(db, 'ticket_lines', 'id');
    prices = readAll(db, 'prices', 'id');
    stock = readAll(db, 'stock', 'product_id');
    listItems = readAll(db, 'list_items', 'id');
    productLinks = readAll(db, 'product_links', 'product_id, store_code, external_id');
    quoteCandidates = readAll(db, 'quote_candidates', 'id');
    quoteStatus = readAll(db, 'quote_status', 'product_id, store_code');
  } finally {
    db.close();
  }

  const warnings: string[] = [];

  // Validar unicidad case-insensitive en productos (SQLite NOCASE vs PG lower()).
  const seenNames = new Map<string, number>();
  for (const p of products) {
    const name = String(p.name ?? '').trim();
    const key = name.toLowerCase();
    const prev = seenNames.get(key);
    if (prev !== undefined) {
      throw new Error(`Colisión de nombre de producto (case-insensitive) entre source_id=${prev} y source_id=${String(p.id)}: "${name}"`);
    }
    seenNames.set(key, Number(p.id));
  }

  // Conciliación en centavos de tickets y sus renglones.
  const linesByTicket = new Map<number, SqliteRow[]>();
  for (const l of ticketLines) {
    const tid = Number(l.ticket_id);
    const arr = linesByTicket.get(tid) ?? [];
    arr.push(l);
    linesByTicket.set(tid, arr);
  }

  const perTicket: TicketReconciliation[] = [];
  let ticketsTotalCents = 0;
  for (const t of tickets) {
    const sourceId = Number(t.id);
    const lines = linesByTicket.get(sourceId) ?? [];
    const linesTotalCents = toCents(t.lines_total as number);
    const declaredTotalCents = t.total !== null && t.total !== undefined ? toCents(t.total as number) : linesTotalCents;
    const sumLineAmountsCents = lines.reduce((acc, l) => acc + toCents(l.amount as number), 0);
    const diffCents = sumLineAmountsCents - linesTotalCents;
    if (diffCents !== 0) {
      warnings.push(
        `Ticket #${sourceId} (${String(t.store_code)} ${String(t.date)}): suma de líneas difiere en ${(diffCents / 100).toFixed(2)} respecto a lines_total`,
      );
    }
    ticketsTotalCents += declaredTotalCents;
    perTicket.push({
      sourceId,
      storeCode: String(t.store_code),
      date: String(t.date),
      linesCount: lines.length,
      declaredTotalCents,
      linesTotalCents,
      sumLineAmountsCents,
      diffCents,
    });
  }

  const client = (await pool.connect()) as PgQueryable & { release(): void };
  try {
    await client.query('BEGIN');

    for (const s of settings) {
      await client.query(
        `INSERT INTO compras.settings (owner, key, value, updated_at)
         VALUES ($1, $2, $3::jsonb, now())
         ON CONFLICT (owner, key) DO UPDATE
           SET value = EXCLUDED.value, updated_at = now()`,
        [owner, String(s.key), JSON.stringify(parseJsonSetting(s.value))],
      );
    }

    for (const st of stores) {
      await client.query(
        `INSERT INTO compras.stores (owner, code, name, shipping, min_order, active, position, kind, shipping_known)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (owner, code) DO UPDATE
           SET name = EXCLUDED.name,
               shipping = EXCLUDED.shipping,
               min_order = EXCLUDED.min_order,
               active = EXCLUDED.active,
               position = EXCLUDED.position,
               kind = EXCLUDED.kind,
               shipping_known = EXCLUDED.shipping_known`,
        [
          owner,
          String(st.code),
          String(st.name),
          toNumericMoney(st.shipping as number) ?? '0.00',
          toNumericMoney(st.min_order as number) ?? '0.00',
          asBool(st.active, true),
          Number(st.position ?? 0),
          String(st.kind ?? 'manual'),
          asBool(st.shipping_known, true),
        ],
      );
    }

    const productIdMap = new Map<number, number>();
    for (const p of products) {
      const sourceId = Number(p.id);
      const res = await client.query<{ id: number }>(
        `INSERT INTO compras.products (
           owner, source_id, name, category, size_value, size_unit, weighted,
           store_lock, brand_lock, frequency, last_seen, notes, brand, family, ean, created_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, COALESCE($16::timestamptz, now()))
         ON CONFLICT (owner, source_id) DO UPDATE
           SET name = EXCLUDED.name,
               category = EXCLUDED.category,
               size_value = EXCLUDED.size_value,
               size_unit = EXCLUDED.size_unit,
               weighted = EXCLUDED.weighted,
               store_lock = EXCLUDED.store_lock,
               brand_lock = EXCLUDED.brand_lock,
               frequency = EXCLUDED.frequency,
               last_seen = EXCLUDED.last_seen,
               notes = EXCLUDED.notes,
               brand = EXCLUDED.brand,
               family = EXCLUDED.family,
               ean = EXCLUDED.ean
         RETURNING id`,
        [
          owner,
          sourceId,
          String(p.name).trim(),
          String(p.category ?? 'Otros'),
          toNumericScale(p.size_value as number | null, 3),
          asText(p.size_unit),
          asBool(p.weighted, false),
          asText(p.store_lock),
          asBool(p.brand_lock, false),
          Number(p.frequency ?? 0),
          cleanDate(p.last_seen),
          asText(p.notes),
          p.brand === '' ? '' : asText(p.brand),
          p.family === '' ? '' : asText(p.family),
          asText(p.ean),
          cleanTimestamp(p.created_at),
        ],
      );
      productIdMap.set(sourceId, Number(res.rows[0]?.id ?? sourceId));
    }

    const ticketIdMap = new Map<number, number>();
    for (const t of tickets) {
      const sourceId = Number(t.id);
      const res = await client.query<{ id: number }>(
        `INSERT INTO compras.tickets (
           owner, source_id, store_code, date, subtotal, discount, shipping, total,
           lines_total, verified, source, imported_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, COALESCE($12::timestamptz, now()))
         ON CONFLICT (owner, source_id) DO UPDATE
           SET store_code = EXCLUDED.store_code,
               date = EXCLUDED.date,
               subtotal = EXCLUDED.subtotal,
               discount = EXCLUDED.discount,
               shipping = EXCLUDED.shipping,
               total = EXCLUDED.total,
               lines_total = EXCLUDED.lines_total,
               verified = EXCLUDED.verified,
               source = EXCLUDED.source
         RETURNING id`,
        [
          owner,
          sourceId,
          String(t.store_code),
          cleanDate(t.date),
          toNumericMoney(t.subtotal as number | null),
          toNumericMoney(t.discount as number) ?? '0.00',
          toNumericMoney(t.shipping as number) ?? '0.00',
          toNumericMoney(t.total as number | null),
          toNumericMoney(t.lines_total as number) ?? '0.00',
          asBool(t.verified, false),
          String(t.source ?? 'sqlite'),
          cleanTimestamp(t.imported_at),
        ],
      );
      ticketIdMap.set(sourceId, Number(res.rows[0]?.id ?? sourceId));
    }

    for (const l of ticketLines) {
      const sourceId = Number(l.id);
      const ticketId = ticketIdMap.get(Number(l.ticket_id));
      if (ticketId === undefined) throw new Error(`ticket_lines #${sourceId} referencia ticket inexistente ${String(l.ticket_id)}`);
      const productId = l.product_id != null ? (productIdMap.get(Number(l.product_id)) ?? null) : null;
      await client.query(
        `INSERT INTO compras.ticket_lines (
           owner, source_id, ticket_id, product_id, category, description, unit_price, qty, amount
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (owner, source_id) DO UPDATE
           SET ticket_id = EXCLUDED.ticket_id,
               product_id = EXCLUDED.product_id,
               category = EXCLUDED.category,
               description = EXCLUDED.description,
               unit_price = EXCLUDED.unit_price,
               qty = EXCLUDED.qty,
               amount = EXCLUDED.amount`,
        [
          owner,
          sourceId,
          ticketId,
          productId,
          asText(l.category),
          String(l.description),
          toNumericMoney(l.unit_price as number) ?? '0.00',
          toNumericScale(l.qty as number, 3) ?? '0.000',
          toNumericMoney(l.amount as number) ?? '0.00',
        ],
      );
    }

    for (const pr of prices) {
      const sourceId = Number(pr.id);
      const productId = productIdMap.get(Number(pr.product_id));
      if (productId === undefined) throw new Error(`prices #${sourceId} referencia producto inexistente ${String(pr.product_id)}`);
      const ticketId = pr.ticket_id != null ? (ticketIdMap.get(Number(pr.ticket_id)) ?? null) : null;
      await client.query(
        `INSERT INTO compras.prices (
           owner, source_id, product_id, store_code, price, pack_value, pack_unit, pack_count,
           per_base, base_unit, source, same_brand, ticket_id, observed_at, note,
           url, title, external_id, ean, promo_text, fetched_at, created_at
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8,
           $9, $10, $11, $12, $13, $14, $15,
           $16, $17, $18, $19, $20, $21::timestamptz, COALESCE($22::timestamptz, now())
         )
         ON CONFLICT (owner, source_id) DO UPDATE
           SET product_id = EXCLUDED.product_id,
               store_code = EXCLUDED.store_code,
               price = EXCLUDED.price,
               pack_value = EXCLUDED.pack_value,
               pack_unit = EXCLUDED.pack_unit,
               pack_count = EXCLUDED.pack_count,
               per_base = EXCLUDED.per_base,
               base_unit = EXCLUDED.base_unit,
               source = EXCLUDED.source,
               same_brand = EXCLUDED.same_brand,
               ticket_id = EXCLUDED.ticket_id,
               observed_at = EXCLUDED.observed_at,
               note = EXCLUDED.note,
               url = EXCLUDED.url,
               title = EXCLUDED.title,
               external_id = EXCLUDED.external_id,
               ean = EXCLUDED.ean,
               promo_text = EXCLUDED.promo_text,
               fetched_at = EXCLUDED.fetched_at`,
        [
          owner,
          sourceId,
          productId,
          String(pr.store_code),
          toNumericMoney(pr.price as number) ?? '0.00',
          toNumericScale(pr.pack_value as number | null, 3),
          asText(pr.pack_unit),
          toNumericScale((pr.pack_count as number | null) ?? 1, 3) ?? '1.000',
          toNumericScale(pr.per_base as number, 4) ?? '0.0000',
          String(pr.base_unit),
          String(pr.source),
          asBool(pr.same_brand, true),
          ticketId,
          cleanDate(pr.observed_at),
          asText(pr.note),
          asText(pr.url),
          asText(pr.title),
          asText(pr.external_id),
          asText(pr.ean),
          asText(pr.promo_text),
          cleanTimestamp(pr.fetched_at),
          cleanTimestamp(pr.created_at),
        ],
      );
    }

    for (const sk of stock) {
      const productId = productIdMap.get(Number(sk.product_id));
      if (productId === undefined) throw new Error(`stock referencia producto inexistente ${String(sk.product_id)}`);
      await client.query(
        `INSERT INTO compras.stock (owner, product_id, qty, target, updated_at)
         VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, now()))
         ON CONFLICT (owner, product_id) DO UPDATE
           SET qty = EXCLUDED.qty, target = EXCLUDED.target, updated_at = EXCLUDED.updated_at`,
        [
          owner,
          productId,
          toNumericScale(sk.qty as number, 3) ?? '0.000',
          toNumericScale(sk.target as number, 3) ?? '0.000',
          cleanTimestamp(sk.updated_at),
        ],
      );
    }

    for (const li of listItems) {
      const sourceId = Number(li.id);
      const productId = productIdMap.get(Number(li.product_id));
      if (productId === undefined) throw new Error(`list_items #${sourceId} referencia producto inexistente ${String(li.product_id)}`);
      const replacesId = li.replaces_product_id != null ? (productIdMap.get(Number(li.replaces_product_id)) ?? null) : null;
      await client.query(
        `INSERT INTO compras.list_items (
           owner, source_id, product_id, qty, store_override, checked, note,
           replaces_product_id, replaces_qty, added_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10::timestamptz, now()))
         ON CONFLICT (owner, product_id) DO UPDATE
           SET source_id = EXCLUDED.source_id,
               qty = EXCLUDED.qty,
               store_override = EXCLUDED.store_override,
               checked = EXCLUDED.checked,
               note = EXCLUDED.note,
               replaces_product_id = EXCLUDED.replaces_product_id,
               replaces_qty = EXCLUDED.replaces_qty`,
        [
          owner,
          sourceId,
          productId,
          toNumericScale(li.qty as number, 3) ?? '0.000',
          asText(li.store_override),
          asBool(li.checked, false),
          asText(li.note),
          replacesId,
          toNumericScale(li.replaces_qty as number | null, 3),
          cleanTimestamp(li.added_at),
        ],
      );
    }

    for (const pl of productLinks) {
      const productId = productIdMap.get(Number(pl.product_id));
      if (productId === undefined) throw new Error(`product_links referencia producto inexistente ${String(pl.product_id)}`);
      await client.query(
        `INSERT INTO compras.product_links (owner, product_id, store_code, external_id, status, title, url, ean, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE($9::timestamptz, now()))
         ON CONFLICT (owner, product_id, store_code, external_id) DO UPDATE
           SET status = EXCLUDED.status, title = EXCLUDED.title, url = EXCLUDED.url, ean = EXCLUDED.ean`,
        [
          owner,
          productId,
          String(pl.store_code),
          String(pl.external_id),
          String(pl.status),
          asText(pl.title),
          asText(pl.url),
          asText(pl.ean),
          cleanTimestamp(pl.created_at),
        ],
      );
    }

    for (const qc of quoteCandidates) {
      const sourceId = Number(qc.id);
      const productId = productIdMap.get(Number(qc.product_id));
      if (productId === undefined) throw new Error(`quote_candidates #${sourceId} referencia producto inexistente ${String(qc.product_id)}`);
      await client.query(
        `INSERT INTO compras.quote_candidates (
           owner, source_id, product_id, store_code, kind, external_id, ean, title, brand, url,
           price, available, pack_count, pack_value, pack_unit, pack_total, weighted, ambiguous,
           per_base, base_unit, promo_text, match, reasons, same_brand, same_variant, fetched_at
         )
         VALUES (
           $1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
           $11, $12, $13, $14, $15, $16, $17, $18,
           $19, $20, $21, $22, $23, $24, $25, COALESCE($26::timestamptz, now())
         )
         ON CONFLICT (owner, source_id) DO UPDATE
           SET product_id = EXCLUDED.product_id,
               store_code = EXCLUDED.store_code,
               kind = EXCLUDED.kind,
               external_id = EXCLUDED.external_id,
               ean = EXCLUDED.ean,
               title = EXCLUDED.title,
               brand = EXCLUDED.brand,
               url = EXCLUDED.url,
               price = EXCLUDED.price,
               available = EXCLUDED.available,
               pack_count = EXCLUDED.pack_count,
               pack_value = EXCLUDED.pack_value,
               pack_unit = EXCLUDED.pack_unit,
               pack_total = EXCLUDED.pack_total,
               weighted = EXCLUDED.weighted,
               ambiguous = EXCLUDED.ambiguous,
               per_base = EXCLUDED.per_base,
               base_unit = EXCLUDED.base_unit,
               promo_text = EXCLUDED.promo_text,
               match = EXCLUDED.match,
               reasons = EXCLUDED.reasons,
               same_brand = EXCLUDED.same_brand,
               same_variant = EXCLUDED.same_variant,
               fetched_at = EXCLUDED.fetched_at`,
        [
          owner,
          sourceId,
          productId,
          String(qc.store_code),
          String(qc.kind),
          asText(qc.external_id),
          asText(qc.ean),
          String(qc.title),
          asText(qc.brand),
          asText(qc.url),
          toNumericMoney(qc.price as number | null),
          asBool(qc.available, false),
          toNumericScale(qc.pack_count as number | null, 3),
          toNumericScale(qc.pack_value as number | null, 3),
          asText(qc.pack_unit),
          toNumericScale(qc.pack_total as number | null, 3),
          asBool(qc.weighted, false),
          asBool(qc.ambiguous, false),
          toNumericScale(qc.per_base as number | null, 4),
          asText(qc.base_unit),
          asText(qc.promo_text),
          String(qc.match),
          String(qc.reasons),
          asNullableBool(qc.same_brand),
          asNullableBool(qc.same_variant),
          cleanTimestamp(qc.fetched_at),
        ],
      );
    }

    for (const qs of quoteStatus) {
      const productId = productIdMap.get(Number(qs.product_id));
      if (productId === undefined) throw new Error(`quote_status referencia producto inexistente ${String(qs.product_id)}`);
      await client.query(
        `INSERT INTO compras.quote_status (owner, product_id, store_code, status, detail, checked_at)
         VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, now()))
         ON CONFLICT (owner, product_id, store_code) DO UPDATE
           SET status = EXCLUDED.status, detail = EXCLUDED.detail, checked_at = EXCLUDED.checked_at`,
        [
          owner,
          productId,
          String(qs.store_code),
          String(qs.status),
          asText(qs.detail),
          cleanTimestamp(qs.checked_at),
        ],
      );
    }

    await client.query(dryRun ? 'ROLLBACK' : 'COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    (client as PoolClient).release();
  }

  return {
    owner,
    dryRun,
    counts: {
      settings: settings.length,
      stores: stores.length,
      products: products.length,
      tickets: tickets.length,
      ticket_lines: ticketLines.length,
      prices: prices.length,
      stock: stock.length,
      list_items: listItems.length,
      product_links: productLinks.length,
      quote_candidates: quoteCandidates.length,
      quote_status: quoteStatus.length,
    },
    reconciliation: {
      ticketsTotalCents,
      ticketsTotal: ticketsTotalCents / 100,
      perTicket,
    },
    warnings,
  };
}

export function formatComprasImportReport(report: ComprasImportReport): string {
  const lines = [
    `Importación Compras (${report.dryRun ? 'DRY-RUN / ROLLBACK' : 'COMMIT'})`,
    `Propietario: ${report.owner}`,
    `Conteos: ${Object.entries(report.counts).map(([k, v]) => `${k}=${v}`).join(', ')}`,
    `Total tickets: $${report.reconciliation.ticketsTotal.toFixed(2)} (${report.reconciliation.ticketsTotalCents} centavos)`,
  ];
  for (const t of report.reconciliation.perTicket) {
    lines.push(
      `  - Ticket #${t.sourceId} (${t.storeCode} ${t.date}): ${t.linesCount} líneas, total=$${(t.declaredTotalCents / 100).toFixed(2)}, líneas=$${(t.sumLineAmountsCents / 100).toFixed(2)}`,
    );
  }
  if (report.warnings.length) {
    lines.push('Avisos:');
    for (const w of report.warnings) lines.push(`  ! ${w}`);
  }
  return lines.join('\n');
}
