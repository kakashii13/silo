// Esquema SQLite heredado de Nutrify (solo migraciones, sin datos) para ejecutar las pruebas sin instalar Nutrify.
const MIGRATIONS = [
  `
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE modules (
    key TEXT PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, description TEXT
  );
  CREATE TABLE stores (
    code TEXT PRIMARY KEY, name TEXT NOT NULL, shipping REAL NOT NULL DEFAULT 0,
    min_order REAL NOT NULL DEFAULT 0, active INTEGER NOT NULL DEFAULT 1, position INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE products (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, category TEXT NOT NULL DEFAULT 'Otros',
    size_value REAL, size_unit TEXT CHECK (size_unit IN ('g','ml','u')), weighted INTEGER NOT NULL DEFAULT 0,
    store_lock TEXT REFERENCES stores(code), brand_lock INTEGER NOT NULL DEFAULT 0,
    frequency INTEGER NOT NULL DEFAULT 0, last_seen TEXT, notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE tickets (
    id INTEGER PRIMARY KEY, store_code TEXT NOT NULL REFERENCES stores(code), date TEXT NOT NULL,
    subtotal REAL, discount REAL NOT NULL DEFAULT 0, shipping REAL NOT NULL DEFAULT 0, total REAL,
    lines_total REAL NOT NULL, verified INTEGER NOT NULL, source TEXT NOT NULL,
    imported_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (store_code, date, lines_total)
  );
  CREATE TABLE ticket_lines (
    id INTEGER PRIMARY KEY, ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    product_id INTEGER REFERENCES products(id) ON DELETE SET NULL, category TEXT,
    description TEXT NOT NULL, unit_price REAL NOT NULL, qty REAL NOT NULL, amount REAL NOT NULL
  );
  CREATE TABLE prices (
    id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    store_code TEXT NOT NULL REFERENCES stores(code), price REAL NOT NULL CHECK (price > 0),
    pack_value REAL, pack_unit TEXT, per_base REAL NOT NULL, base_unit TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('ticket','manual')), same_brand INTEGER NOT NULL DEFAULT 1,
    ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE, observed_at TEXT NOT NULL, note TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX prices_product ON prices(product_id, store_code, observed_at);
  CREATE TABLE stock (
    product_id INTEGER PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
    qty REAL NOT NULL DEFAULT 0, target REAL NOT NULL DEFAULT 0, updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE list_items (
    id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL UNIQUE REFERENCES products(id) ON DELETE CASCADE,
    qty REAL NOT NULL CHECK (qty >= 0), store_override TEXT REFERENCES stores(code),
    checked INTEGER NOT NULL DEFAULT 0, note TEXT, added_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  `,
  // v2: cotizaciones externas, ofertas con enlace, marcas/familias y sustitutos en la lista.
  // Sólo agrega columnas y tablas; la tabla prices se reconstruye para ampliar su CHECK sin perder filas.
  `
  ALTER TABLE products ADD COLUMN brand TEXT;
  ALTER TABLE products ADD COLUMN family TEXT;
  ALTER TABLE products ADD COLUMN ean TEXT;
  ALTER TABLE stores ADD COLUMN kind TEXT NOT NULL DEFAULT 'manual';
  ALTER TABLE stores ADD COLUMN shipping_known INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE list_items ADD COLUMN replaces_product_id INTEGER REFERENCES products(id) ON DELETE SET NULL;
  ALTER TABLE list_items ADD COLUMN replaces_qty REAL;

  CREATE TABLE prices_v2 (
    id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    store_code TEXT NOT NULL REFERENCES stores(code), price REAL NOT NULL CHECK (price > 0),
    pack_value REAL, pack_unit TEXT, pack_count REAL NOT NULL DEFAULT 1, per_base REAL NOT NULL, base_unit TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('ticket','manual','online')), same_brand INTEGER NOT NULL DEFAULT 1,
    ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE, observed_at TEXT NOT NULL, note TEXT,
    url TEXT, title TEXT, external_id TEXT, ean TEXT, promo_text TEXT, fetched_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  INSERT INTO prices_v2(id, product_id, store_code, price, pack_value, pack_unit, per_base, base_unit, source, same_brand,
                        ticket_id, observed_at, note, created_at)
    SELECT id, product_id, store_code, price, pack_value, pack_unit, per_base, base_unit, source, same_brand,
           ticket_id, observed_at, note, created_at FROM prices;
  DROP TABLE prices;
  ALTER TABLE prices_v2 RENAME TO prices;
  CREATE INDEX prices_product ON prices(product_id, store_code, observed_at);

  CREATE TABLE product_links (
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    store_code TEXT NOT NULL REFERENCES stores(code), external_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('confirmed','rejected')), title TEXT, url TEXT, ean TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (product_id, store_code, external_id)
  );
  CREATE TABLE quote_candidates (
    id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    store_code TEXT NOT NULL REFERENCES stores(code), kind TEXT NOT NULL CHECK (kind IN ('match','alternative')),
    external_id TEXT, ean TEXT, title TEXT NOT NULL, brand TEXT, url TEXT, price REAL, available INTEGER NOT NULL,
    pack_count REAL, pack_value REAL, pack_unit TEXT, pack_total REAL, weighted INTEGER NOT NULL DEFAULT 0,
    ambiguous INTEGER NOT NULL DEFAULT 0, per_base REAL, base_unit TEXT, promo_text TEXT,
    match TEXT NOT NULL, reasons TEXT NOT NULL, same_brand INTEGER, same_variant INTEGER, fetched_at TEXT NOT NULL
  );
  CREATE INDEX quote_candidates_product ON quote_candidates(product_id, kind, store_code);
  CREATE TABLE quote_status (
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    store_code TEXT NOT NULL REFERENCES stores(code), status TEXT NOT NULL, detail TEXT, checked_at TEXT NOT NULL,
    PRIMARY KEY (product_id, store_code)
  );
  `,
];

export function migrate(db) {
  const { user_version: current } = db.prepare('PRAGMA user_version').get();
  for (let v = current; v < MIGRATIONS.length; v++) {
    tx(db, () => {
      db.exec(MIGRATIONS[v]);
      db.exec(`PRAGMA user_version = ${v + 1}`);
    });
  }
}

/** Transacción simple (node:sqlite no trae helper). */
export function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
