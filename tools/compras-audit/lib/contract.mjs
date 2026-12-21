// Contrato explícito de conciliación Nutrify SQLite (user_version 2) -> PostgreSQL `compras` (005_compras.sql).
// Cada tabla declara su clave de origen y cada campo su tipo canónico. Si el destino cambia, se adapta
// ESTE archivo (o se exporta un volcado con esta forma, ver README) en lugar de presumir paridad.
//
// Tipos: text | int | bool | bool? (nullable) | money (escala 2, centavos) | dec3 | dec4 | date | ts | json
//        ref:<tabla> (relación por ID de origen; en destino se traduce id -> source_id)
// round: true sólo en campos derivados donde el redondeo a la escala destino es esperado (per_base).

export const SOURCE_USER_VERSION = 2;

/** pgType: tipo esperado en information_schema.columns.data_type del destino. */
export const PG_TYPE = {
  text: 'text',
  int: ['integer', 'bigint'],
  bool: 'boolean',
  'bool?': 'boolean',
  money: 'numeric',
  dec3: 'numeric',
  dec4: 'numeric',
  date: 'date',
  ts: 'timestamp with time zone',
  json: 'jsonb',
};

const F = (name, type, opts = {}) => ({ name, type, ...opts });

export const TABLES = [
  {
    name: 'settings',
    key: ['key'],
    fields: [F('key', 'text'), F('value', 'json')],
  },
  {
    name: 'stores',
    key: ['code'],
    fields: [
      F('code', 'text'), F('name', 'text'), F('shipping', 'money'), F('min_order', 'money'),
      F('active', 'bool'), F('position', 'int'), F('kind', 'text'), F('shipping_known', 'bool'),
    ],
  },
  {
    name: 'products',
    key: ['id'],
    sourceId: true,
    fields: [
      F('id', 'int'), F('name', 'text'), F('category', 'text'), F('size_value', 'dec3'), F('size_unit', 'text'),
      F('weighted', 'bool'), F('store_lock', 'text'), F('brand_lock', 'bool'), F('frequency', 'int'),
      F('last_seen', 'date'), F('notes', 'text'), F('brand', 'text'), F('family', 'text'), F('ean', 'text'),
      F('created_at', 'ts'),
    ],
  },
  {
    name: 'tickets',
    key: ['id'],
    sourceId: true,
    fields: [
      F('id', 'int'), F('store_code', 'text'), F('date', 'date'), F('subtotal', 'money'), F('discount', 'money'),
      F('shipping', 'money'), F('total', 'money'), F('lines_total', 'money'), F('verified', 'bool'),
      F('source', 'text'), F('imported_at', 'ts'),
    ],
  },
  {
    name: 'ticket_lines',
    key: ['id'],
    sourceId: true,
    fields: [
      F('id', 'int'), F('ticket_id', 'ref:tickets'), F('product_id', 'ref:products'), F('category', 'text'),
      F('description', 'text'), F('unit_price', 'money'), F('qty', 'dec3'), F('amount', 'money'),
    ],
  },
  {
    name: 'prices',
    key: ['id'],
    sourceId: true,
    fields: [
      F('id', 'int'), F('product_id', 'ref:products'), F('store_code', 'text'), F('price', 'money'),
      F('pack_value', 'dec3'), F('pack_unit', 'text'), F('pack_count', 'dec3'), F('per_base', 'dec4', { round: true }),
      F('base_unit', 'text'), F('source', 'text'), F('same_brand', 'bool'), F('ticket_id', 'ref:tickets'),
      F('observed_at', 'date'), F('note', 'text'), F('url', 'text'), F('title', 'text'), F('external_id', 'text'),
      F('ean', 'text'), F('promo_text', 'text'), F('fetched_at', 'ts'), F('created_at', 'ts'),
    ],
  },
  {
    name: 'stock',
    key: ['product_id'],
    fields: [F('product_id', 'ref:products'), F('qty', 'dec3'), F('target', 'dec3'), F('updated_at', 'ts')],
  },
  {
    name: 'list_items',
    key: ['id'],
    sourceId: true,
    fields: [
      F('id', 'int'), F('product_id', 'ref:products'), F('qty', 'dec3'), F('store_override', 'text'),
      F('checked', 'bool'), F('note', 'text'), F('replaces_product_id', 'ref:products'), F('replaces_qty', 'dec3'),
      F('added_at', 'ts'),
    ],
  },
  {
    name: 'product_links',
    key: ['product_id', 'store_code', 'external_id'],
    fields: [
      F('product_id', 'ref:products'), F('store_code', 'text'), F('external_id', 'text'), F('status', 'text'),
      F('title', 'text'), F('url', 'text'), F('ean', 'text'), F('created_at', 'ts'),
    ],
  },
  {
    name: 'quote_candidates',
    key: ['id'],
    sourceId: true,
    fields: [
      F('id', 'int'), F('product_id', 'ref:products'), F('store_code', 'text'), F('kind', 'text'),
      F('external_id', 'text'), F('ean', 'text'), F('title', 'text'), F('brand', 'text'), F('url', 'text'),
      F('price', 'money'), F('available', 'bool'), F('pack_count', 'dec3'), F('pack_value', 'dec3'),
      F('pack_unit', 'text'), F('pack_total', 'dec3'), F('weighted', 'bool'), F('ambiguous', 'bool'),
      F('per_base', 'dec4', { round: true }), F('base_unit', 'text'), F('promo_text', 'text'), F('match', 'text'),
      F('reasons', 'text'), F('same_brand', 'bool?'), F('same_variant', 'bool?'), F('fetched_at', 'ts'),
    ],
  },
  {
    name: 'quote_status',
    key: ['product_id', 'store_code'],
    fields: [
      F('product_id', 'ref:products'), F('store_code', 'text'), F('status', 'text'), F('detail', 'text'),
      F('checked_at', 'ts'),
    ],
  },
];

/** Tablas de origen conocidas que el contrato NO migra (se informan, no se ignoran en silencio). */
export const SOURCE_ONLY_TABLES = ['modules'];

export const TABLE_BY_NAME = Object.fromEntries(TABLES.map((t) => [t.name, t]));

/** Columna física en destino para un campo del contrato (id de origen vive en source_id). */
export function destColumn(table, field) {
  return table.sourceId && field.name === 'id' ? 'source_id' : field.name;
}
