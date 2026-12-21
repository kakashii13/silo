import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { importComprasFromSqlite, type PgQueryable, type PgTransactor } from '../src/compras/importer.js';

let tempDir: string;

beforeAll(async () => {
  tempDir = await mkdtemp(join(tmpdir(), 'silo-compras-import-'));
});

afterAll(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

/** Crea una copia SQLite con el esquema de Nutrify v2 y datos estrictamente ficticios. */
function createFictionalSqlite(filePath: string, opts: { duplicateCaseCollision?: boolean } = {}): void {
  const db = new DatabaseSync(filePath);
  try {
    db.exec(`
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE stores (
        code TEXT PRIMARY KEY, name TEXT NOT NULL, shipping REAL NOT NULL DEFAULT 0,
        min_order REAL NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, position INTEGER NOT NULL DEFAULT 0,
        kind TEXT NOT NULL DEFAULT 'manual', shipping_known INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE products (
        id INTEGER PRIMARY KEY, name TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'Otros',
        size_value REAL, size_unit TEXT, weighted INTEGER NOT NULL DEFAULT 0,
        store_lock TEXT, brand_lock INTEGER NOT NULL DEFAULT 0,
        frequency INTEGER NOT NULL DEFAULT 0, last_seen TEXT, notes TEXT,
        brand TEXT, family TEXT, ean TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE tickets (
        id INTEGER PRIMARY KEY, store_code TEXT NOT NULL, date TEXT NOT NULL,
        subtotal REAL, discount REAL NOT NULL DEFAULT 0, shipping REAL NOT NULL DEFAULT 0, total REAL,
        lines_total REAL NOT NULL, verified INTEGER NOT NULL, source TEXT NOT NULL,
        imported_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE ticket_lines (
        id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL, product_id INTEGER, category TEXT,
        description TEXT NOT NULL, unit_price REAL NOT NULL, qty REAL NOT NULL, amount REAL NOT NULL
      );
      CREATE TABLE prices (
        id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL, store_code TEXT NOT NULL, price REAL NOT NULL,
        pack_value REAL, pack_unit TEXT, pack_count REAL NOT NULL DEFAULT 1, per_base REAL NOT NULL, base_unit TEXT NOT NULL,
        source TEXT NOT NULL, same_brand INTEGER NOT NULL DEFAULT 1, ticket_id INTEGER, observed_at TEXT NOT NULL,
        note TEXT, url TEXT, title TEXT, external_id TEXT, ean TEXT, promo_text TEXT, fetched_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE stock (
        product_id INTEGER PRIMARY KEY, qty REAL NOT NULL DEFAULT 0, target REAL NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE list_items (
        id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL UNIQUE, qty REAL NOT NULL,
        store_override TEXT, checked INTEGER NOT NULL DEFAULT 0, note TEXT,
        replaces_product_id INTEGER, replaces_qty REAL, added_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE TABLE product_links (
        product_id INTEGER NOT NULL, store_code TEXT NOT NULL, external_id TEXT NOT NULL,
        status TEXT NOT NULL, title TEXT, url TEXT, ean TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (product_id, store_code, external_id)
      );
      CREATE TABLE quote_candidates (
        id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL, store_code TEXT NOT NULL, kind TEXT NOT NULL,
        external_id TEXT, ean TEXT, title TEXT NOT NULL, brand TEXT, url TEXT, price REAL, available INTEGER NOT NULL,
        pack_count REAL, pack_value REAL, pack_unit TEXT, pack_total REAL, weighted INTEGER NOT NULL DEFAULT 0,
        ambiguous INTEGER NOT NULL DEFAULT 0, per_base REAL, base_unit TEXT, promo_text TEXT,
        match TEXT NOT NULL, reasons TEXT NOT NULL, same_brand INTEGER, same_variant INTEGER, fetched_at TEXT NOT NULL
      );
      CREATE TABLE quote_status (
        product_id INTEGER NOT NULL, store_code TEXT NOT NULL, status TEXT NOT NULL, detail TEXT, checked_at TEXT NOT NULL,
        PRIMARY KEY (product_id, store_code)
      );
    `);

    db.prepare('INSERT INTO settings(key, value) VALUES (?, ?)').run('budget', '500000');
    db.prepare('INSERT INTO stores(code, name, shipping, min_order, active, position, kind, shipping_known) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      'COTO', 'COTO', 3500, 0, 1, 0, 'online', 1,
    );
    db.prepare('INSERT INTO stores(code, name, shipping, min_order, active, position, kind, shipping_known) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      'DIA', 'Día', 0, 0, 1, 1, 'online', 0,
    );

    db.prepare(
      'INSERT INTO products(id, name, category, size_value, size_unit, weighted, store_lock, brand_lock, frequency, last_seen, brand, family, ean) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(1, 'Avena Ficticia 500g', 'Almacén', 500, 'g', 0, null, 0, 5, '2026-12-01', 'marca-demo', 'avena', '0779012345678');

    db.prepare(
      'INSERT INTO products(id, name, category, size_value, size_unit, weighted, store_lock, brand_lock, frequency, last_seen, brand, family, ean) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(2, 'Nalga Ficticia X KG', 'Carnes', 1000, 'g', 1, 'COTO', 0, 2, '2026-12-01', null, 'carne', null);

    if (opts.duplicateCaseCollision) {
      db.prepare('INSERT INTO products(id, name, category) VALUES (?, ?, ?)').run(3, 'avena ficticia 500g', 'Almacén');
    }

    // Dos tickets el mismo día por el mismo importe (valida soporte sin colisión de clave).
    db.prepare(
      'INSERT INTO tickets(id, store_code, date, subtotal, discount, shipping, total, lines_total, verified, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(10, 'COTO', '2026-12-01', 10455.25, 0, 0, 10455.25, 10455.25, 1, 'demo');
    db.prepare(
      'INSERT INTO tickets(id, store_code, date, subtotal, discount, shipping, total, lines_total, verified, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(11, 'COTO', '2026-12-01', 10455.25, 0, 0, 10455.25, 10455.25, 1, 'demo');

    // Cantidades fraccionarias (0.455 kg) y centavos exactos.
    db.prepare(
      'INSERT INTO ticket_lines(id, ticket_id, product_id, category, description, unit_price, qty, amount) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(100, 10, 1, 'Almacén', 'AVENA 500G', 2500.0, 2, 5000.0);
    db.prepare(
      'INSERT INTO ticket_lines(id, ticket_id, product_id, category, description, unit_price, qty, amount) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(101, 10, 2, 'Carnes', 'NALGA X KG', 11989.56, 0.455, 5455.25);
    db.prepare(
      'INSERT INTO ticket_lines(id, ticket_id, product_id, category, description, unit_price, qty, amount) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(102, 11, 1, 'Almacén', 'AVENA 500G', 2500.0, 4.182, 10455.25);

    db.prepare(
      `INSERT INTO prices(id, product_id, store_code, price, pack_value, pack_unit, pack_count, per_base, base_unit, source, same_brand, ticket_id, observed_at, ean, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(200, 1, 'COTO', 2500.0, 500, 'g', 1, 5000, 'kg', 'ticket', 1, 10, '2026-12-01', '0779012345678', '2026-12-01T14:30:00Z');

    db.prepare('INSERT INTO stock(product_id, qty, target) VALUES (?, ?, ?)').run(1, 1.5, 3);
    db.prepare('INSERT INTO list_items(id, product_id, qty, checked) VALUES (?, ?, ?, ?)').run(300, 1, 2, 0);
    db.prepare('INSERT INTO product_links(product_id, store_code, external_id, status, title) VALUES (?, ?, ?, ?, ?)').run(
      1, 'COTO', 'ext-1', 'confirmed', 'Avena 500g',
    );
    db.prepare(
      `INSERT INTO quote_candidates(id, product_id, store_code, kind, title, price, available, match, reasons, fetched_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(400, 1, 'DIA', 'match', 'Avena 500g Día', 2100.5, 1, 'exact', '[]', '2026-12-01T15:00:00Z');
    db.prepare('INSERT INTO quote_status(product_id, store_code, status, detail, checked_at) VALUES (?, ?, ?, ?, ?)').run(
      1, 'DIA', 'ok', '1 match', '2026-12-01T15:00:00Z',
    );
  } finally {
    db.close();
  }
}

/** Fake transaccional en memoria para verificar idempotencia, parámetros NUMERIC y rollback. */
function makeFakePgPool(opts: { failOnTable?: string } = {}) {
  let committed = new Map<string, Map<string, unknown[]>>();
  let nextId = 1;
  const txLog: string[] = [];

  const cloneState = (src: Map<string, Map<string, unknown[]>>) => {
    const out = new Map<string, Map<string, unknown[]>>();
    for (const [k, m] of src) out.set(k, new Map(m));
    return out;
  };

  const pool: PgTransactor = {
    async connect(): Promise<PgQueryable & { release(): void }> {
      let staging = cloneState(committed);
      const upsert = (table: string, key: string, values: unknown[], returnId = false) => {
        if (opts.failOnTable === table) throw new Error(`Falla simulada en ${table}`);
        const map = staging.get(table) ?? new Map<string, unknown[]>();
        const existing = map.get(key);
        const id = existing ? Number(existing[existing.length - 1]) : nextId++;
        map.set(key, returnId ? [...values, id] : values);
        staging.set(table, map);
        return id;
      };

      return {
        async query<T extends Record<string, unknown> = Record<string, unknown>>(sql: string, values: unknown[] = []) {
          const trimmed = sql.trim().toUpperCase();
          if (trimmed === 'BEGIN') {
            staging = cloneState(committed);
            txLog.push('BEGIN');
            return { rows: [] as T[] };
          }
          if (trimmed === 'COMMIT') {
            committed = staging;
            txLog.push('COMMIT');
            return { rows: [] as T[] };
          }
          if (trimmed === 'ROLLBACK') {
            staging = cloneState(committed);
            txLog.push('ROLLBACK');
            return { rows: [] as T[] };
          }

          const m = /INSERT INTO (compras\.\w+)/i.exec(sql);
          const table = m?.[1]?.toLowerCase() ?? 'unknown';
          if (table === 'compras.products' || table === 'compras.tickets') {
            const id = upsert(table, `${String(values[0])}:${String(values[1])}`, values, true);
            return { rows: [{ id } as unknown as T] };
          }
          if (table === 'compras.product_links') {
            upsert(table, `${String(values[0])}:${String(values[1])}:${String(values[2])}:${String(values[3])}`, values);
          } else if (table === 'compras.quote_status') {
            upsert(table, `${String(values[0])}:${String(values[1])}:${String(values[2])}`, values);
          } else if (table === 'compras.list_items') {
            upsert(table, `${String(values[0])}:${String(values[2])}`, values);
          } else {
            upsert(table, `${String(values[0])}:${String(values[1])}`, values);
          }
          return { rows: [] as T[] };
        },
        release() {},
      };
    },
  };

  return {
    pool,
    txLog,
    counts: () => Object.fromEntries([...committed.entries()].map(([k, m]) => [k, m.size])),
    rowsOf: (table: string) => [...(committed.get(table)?.values() ?? [])],
  };
}

describe('Importador SQLite -> PostgreSQL compras', () => {
  it('importa transaccionalmente, concilia centavos, preserva decimales/EAN y es idempotente al reimportar', async () => {
    const sqlitePath = join(tempDir, 'fictional.db');
    createFictionalSqlite(sqlitePath);
    const pg = makeFakePgPool();

    const first = await importComprasFromSqlite(pg.pool, { sqlitePath, owner: 'compras:v1:demo' });
    expect(first.dryRun).toBe(false);
    expect(first.counts).toEqual({
      settings: 1,
      stores: 2,
      products: 2,
      tickets: 2,
      ticket_lines: 3,
      prices: 1,
      stock: 1,
      list_items: 1,
      product_links: 1,
      quote_candidates: 1,
      quote_status: 1,
    });
    expect(first.reconciliation.ticketsTotalCents).toBe(2091050);
    expect(first.reconciliation.ticketsTotal).toBe(20910.5);
    expect(first.reconciliation.perTicket).toHaveLength(2);
    expect(first.warnings).toEqual([]);

    // Verifica preservación de EAN como texto con cero inicial y cantidades fraccionarias NUMERIC.
    const productRows = pg.rowsOf('compras.products');
    expect(productRows[0]?.[14]).toBe('0779012345678');
    const lineRows = pg.rowsOf('compras.ticket_lines');
    expect(lineRows[1]?.[7]).toBe('0.455');
    expect(lineRows[1]?.[8]).toBe('5455.25');

    const countsAfterFirst = pg.counts();

    // Segunda importación idempotente: cero duplicados.
    const second = await importComprasFromSqlite(pg.pool, { sqlitePath, owner: 'compras:v1:demo' });
    expect(second.counts).toEqual(first.counts);
    expect(pg.counts()).toEqual(countsAfterFirst);
    expect(pg.txLog).toEqual(['BEGIN', 'COMMIT', 'BEGIN', 'COMMIT']);
  });

  it('dry-run ejecuta ROLLBACK y no confirma filas', async () => {
    const sqlitePath = join(tempDir, 'dryrun.db');
    createFictionalSqlite(sqlitePath);
    const pg = makeFakePgPool();

    const report = await importComprasFromSqlite(pg.pool, { sqlitePath, owner: 'compras:v1:demo', dryRun: true });
    expect(report.dryRun).toBe(true);
    expect(pg.counts()).toEqual({});
    expect(pg.txLog).toEqual(['BEGIN', 'ROLLBACK']);
  });

  it('revierte la transacción ante error intermedio sin dejar datos parciales', async () => {
    const sqlitePath = join(tempDir, 'rollback.db');
    createFictionalSqlite(sqlitePath);
    const pg = makeFakePgPool({ failOnTable: 'compras.ticket_lines' });

    await expect(importComprasFromSqlite(pg.pool, { sqlitePath, owner: 'compras:v1:demo' })).rejects.toThrow(
      'Falla simulada en compras.ticket_lines',
    );
    expect(pg.counts()).toEqual({});
    expect(pg.txLog).toEqual(['BEGIN', 'ROLLBACK']);
  });

  it('detecta colisión case-insensitive en productos antes de escribir', async () => {
    const sqlitePath = join(tempDir, 'collision.db');
    createFictionalSqlite(sqlitePath, { duplicateCaseCollision: true });
    const pg = makeFakePgPool();

    await expect(importComprasFromSqlite(pg.pool, { sqlitePath, owner: 'compras:v1:demo' })).rejects.toThrow(
      /Colisión de nombre de producto/,
    );
    expect(pg.txLog).toEqual([]);
  });
});

describe('Migración SQL 005_compras.sql', () => {
  it('crea esquema compras con NUMERIC, sin tocar public.settings ni incluir auto-seed', async () => {
    const sql = await readFile(join(process.cwd(), 'src', 'db', 'migrations', '005_compras.sql'), 'utf8');
    const withoutComments = sql.replace(/--.*$/gm, '');
    expect(withoutComments).toContain('CREATE SCHEMA IF NOT EXISTS compras;');
    expect(withoutComments).toContain('NUMERIC(12, 2)');
    expect(withoutComments).not.toMatch(/public\.settings/i);
    expect(withoutComments).not.toMatch(/^\s*INSERT\s+INTO/im);
  });
});
