// Datos ficticios con el esquema heredado de Nutrify (test/legacy-schema.mjs, sin datos reales).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from './legacy-schema.mjs';

export const tmp = (prefix = 'compras-audit-test-') => mkdtempSync(join(tmpdir(), prefix));

/** Total esperado de tickets en centavos (suma de `total`). */
export const EXPECTED_TOTAL_CENTS = 1_850_00n + 3_310_45n + 2_100_00n;

/**
 * Crea una base SQLite ficticia. `tweak(db)` permite inyectar casos negativos antes de cerrar.
 * `reverse` inserta las filas en orden inverso (misma información, distinto orden físico).
 */
export function makeSourceDb(path, { tweak, reverse = false } = {}) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  migrate(db);
  const ins = (sql, rows) => {
    const st = db.prepare(sql);
    for (const r of reverse ? [...rows].reverse() : rows) st.run(...r);
  };
  ins('INSERT INTO settings(key, value) VALUES (?, ?)', [
    ['budget', '700000'],
    ['weeks_per_month', String(52 / 12)],
    ['search_url', 'https://ejemplo.invalid/buscar?q={q}'],
  ]);
  ins("INSERT INTO modules(key, name, enabled) VALUES (?, ?, ?)", [['compras', 'Compras', 1]]);
  ins('INSERT INTO stores(code, name, shipping, min_order, active, position, kind, shipping_known) VALUES (?,?,?,?,?,?,?,?)', [
    ['super', 'Súper Ficticio', 0, 0, 1, 0, 'manual', 1],
    ['barrio', 'Almacén del Barrio', 1500.5, 10000, 1, 1, 'manual', 1],
    ['web', 'Tienda Web Ficticia', 2999.99, 25000, 1, 2, 'online', 0],
  ]);
  ins(`INSERT INTO products(id, name, category, size_value, size_unit, weighted, store_lock, brand_lock, frequency,
         last_seen, notes, brand, family, ean, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
    [1, 'Arroz largo fino 1kg', 'Almacén', 1000, 'g', 0, null, 0, 4, '2026-11-02', null, 'Marca A', 'arroz', '0779000000011', '2026-10-01 10:00:00'],
    [2, 'Pechuga de pollo', 'Carnes', null, 'g', 1, 'barrio', 0, 6, '2026-11-20', 'por kg', null, 'pollo', null, '2026-10-01 10:00:01'],
    [3, 'Leche entera 1L', 'Lácteos', 1000, 'ml', 0, null, 1, 9, '2026-11-20', null, 'Marca B', 'leche', '0779000000028', '2026-10-01 10:00:02'],
    [4, 'Huevos x12', 'Almacén', 12, 'u', 0, null, 0, 3, '2026-11-15', null, null, 'huevos', null, '2026-10-01 10:00:03'],
    [5, 'Azúcar 1kg', 'Almacén', 1000, 'g', 0, null, 0, 1, null, null, 'Marca C', 'azucar', '0779000000035', '2026-10-01 10:00:04'],
    [6, 'Tomate', 'Verdulería', null, 'g', 1, null, 0, 5, '2026-11-20', null, null, 'tomate', null, '2026-10-01 10:00:05'],
  ]);
  ins(`INSERT INTO tickets(id, store_code, date, subtotal, discount, shipping, total, lines_total, verified, source, imported_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [
    [1, 'super', '2026-11-02', 1850, 0, 0, 1850, 1850, 1, 'pdf', '2026-11-02 20:00:00'],
    [2, 'barrio', '2026-11-20', 3460.45, 150, 0, 3310.45, 3460.45, 1, 'foto', '2026-11-20 21:00:00'],
    // Mismo comercio que el 1, otro día; sin subtotal.
    [3, 'super', '2026-11-15', null, 0, 0, 2100, 2100, 0, 'manual', '2026-11-15 18:30:00'],
  ]);
  ins(`INSERT INTO ticket_lines(id, ticket_id, product_id, category, description, unit_price, qty, amount)
       VALUES (?,?,?,?,?,?,?,?)`, [
    [1, 1, 1, 'Almacén', 'ARROZ LF 1KG', 850, 1, 850],
    [2, 1, 3, 'Lácteos', 'LECHE ENT 1L', 500, 2, 1000],
    [3, 2, 2, 'Carnes', 'PECHUGA KG', 3999.99, 0.734, 2935.99],
    [4, 2, 6, 'Verdulería', 'TOMATE KG', 1499.95, 0.35, 524.46],
    [5, 3, 4, 'Almacén', 'HUEVOS X12', 2100, 1, 2100],
  ]);
  ins(`INSERT INTO prices(id, product_id, store_code, price, pack_value, pack_unit, pack_count, per_base, base_unit, source,
         same_brand, ticket_id, observed_at, note, url, title, external_id, ean, promo_text, fetched_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
    [1, 1, 'super', 850, 1000, 'g', 1, 0.85, 'g', 'ticket', 1, 1, '2026-11-02', null, null, null, null, null, null, null, '2026-11-02 20:00:00'],
    [2, 3, 'super', 500, 1000, 'ml', 1, 0.5, 'ml', 'ticket', 1, 1, '2026-11-02', null, null, null, null, null, null, null, '2026-11-02 20:00:00'],
    [3, 2, 'barrio', 3999.99, null, null, 1, 3999.99, 'kg', 'ticket', 1, 2, '2026-11-20', null, null, null, null, null, null, null, '2026-11-20 21:00:00'],
    [4, 3, 'web', 489.9, 1000, 'ml', 6, 0.08165, 'ml', 'online', 1, null, '2026-11-21', 'pack x6', 'https://ejemplo.invalid/p/3',
      'Leche entera x6', 'W-3', '0779000000028', '2x1 jueves', '2026-11-21T13:45:10.123Z', '2026-11-21 13:45:11'],
  ]);
  ins('INSERT INTO stock(product_id, qty, target, updated_at) VALUES (?,?,?,?)', [[4, 0.5, 1, '2026-11-15 18:31:00']]);
  ins(`INSERT INTO list_items(id, product_id, qty, store_override, checked, note, replaces_product_id, replaces_qty, added_at)
       VALUES (?,?,?,?,?,?,?,?,?)`, [
    [1, 3, 2, null, 0, null, null, null, '2026-11-22 09:00:00'],
    [2, 2, 1.5, 'barrio', 0, 'para la semana', null, null, '2026-11-22 09:00:01'],
    [3, 6, 0.75, null, 1, null, 2, 0.5, '2026-11-22 09:00:02'],
  ]);
  ins(`INSERT INTO product_links(product_id, store_code, external_id, status, title, url, ean, created_at) VALUES (?,?,?,?,?,?,?,?)`, [
    [3, 'web', 'W-3', 'confirmed', 'Leche entera x6', 'https://ejemplo.invalid/p/3', '0779000000028', '2026-11-21 13:45:12'],
    [1, 'web', 'W-1', 'rejected', 'Arroz parboil', null, null, '2026-11-21 13:45:13'],
  ]);
  ins(`INSERT INTO quote_candidates(id, product_id, store_code, kind, external_id, ean, title, brand, url, price, available,
         pack_count, pack_value, pack_unit, pack_total, weighted, ambiguous, per_base, base_unit, promo_text, match, reasons,
         same_brand, same_variant, fetched_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [
    [1, 1, 'web', 'alternative', 'W-9', null, 'Arroz doble carolina', 'Marca Z', null, 1020.5, 1, 1, 1000, 'g', 1000, 0, 1,
      1.0205, 'g', null, 'parcial', '["marca distinta"]', 0, null, '2026-11-21 13:46:00'],
  ]);
  ins('INSERT INTO quote_status(product_id, store_code, status, detail, checked_at) VALUES (?,?,?,?,?)', [
    [1, 'web', 'alternatives', '1 alternativa', '2026-11-21 13:46:01'],
    [3, 'web', 'ok', null, '2026-11-21 13:45:10'],
  ]);
  tweak?.(db);
  db.close();
  return path;
}
