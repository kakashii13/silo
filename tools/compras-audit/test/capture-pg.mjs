// Doble de prueba de PostgreSQL para ejercitar el importador REAL (src/compras/importer.ts) sin servidor:
// captura sus INSERT ... ON CONFLICT parametrizados, aplica transacción/rollback y expone las filas
// como las devolvería `SELECT col::text` para el lector de destino. No interpreta SQL arbitrario.
// Limitación: la coerción de tipos de PostgreSQL se emula (escala NUMERIC, booleanos, fechas), no se ejecuta.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { toScaled } from '../lib/canon.mjs';
import { columnsFromMigrationSql } from '../lib/schema.mjs';

const MIGRATION = fileURLToPath(new URL('../../../src/db/migrations/005_compras.sql', import.meta.url));

function splitTopLevel(s) {
  const out = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export function createCapturePg({ migrationSql = readFileSync(MIGRATION, 'utf8'), failAtInsert = null, idStart = 1000 } = {}) {
  const columns = columnsFromMigrationSql(migrationSql);
  const colType = new Map(columns.map((c) => [`${c.table_name}.${c.column_name}`, c]));
  const committed = {};
  let work = null;
  let seq = idStart;
  let inserts = 0;
  const log = [];

  const tablesOf = () => work ?? committed;
  const clone = (t) => Object.fromEntries(Object.entries(t).map(([k, rows]) => [k, rows.map((r) => ({ ...r }))]));

  function insert(sql, params) {
    const m = /INSERT INTO compras\.(\w+)\s*\(([^)]*)\)\s*VALUES\s*\(([\s\S]*?)\)\s*ON CONFLICT\s*\(([^)]*)\)/i.exec(sql);
    if (!m) throw new Error(`SQL no soportado por el doble: ${sql.slice(0, 60)}`);
    if (failAtInsert !== null && ++inserts >= failAtInsert) throw new Error('fallo simulado en mitad de la importación');
    const [, table, colList, valList, conflictList] = m;
    const cols = colList.split(',').map((s) => s.trim());
    const vals = splitTopLevel(valList).map((expr) => {
      const p = /\$(\d+)/.exec(expr);
      const v = p ? params[Number(p[1]) - 1] : null;
      if ((v === null || v === undefined) && /COALESCE/i.test(expr)) return '2099-01-01T00:00:00Z'; // now()
      return v ?? null;
    });
    const row = Object.fromEntries(cols.map((c, i) => [c, vals[i]]));
    const t = tablesOf();
    t[table] ??= [];
    const keys = conflictList.split(',').map((s) => s.trim());
    const existing = t[table].find((r) => keys.every((k) => String(r[k]) === String(row[k])));
    if (existing) {
      const id = existing.id;
      Object.assign(existing, row);
      if (id !== undefined) existing.id = id;
      return existing;
    }
    if (colType.has(`${table}.id`)) row.id = seq++;
    t[table].push(row);
    return row;
  }

  const client = {
    async query(sql, params = []) {
      const s = sql.trim();
      log.push(s.split(/\s+/).slice(0, 3).join(' '));
      if (s === 'BEGIN') { work = clone(committed); return { rows: [] }; }
      if (s === 'COMMIT') { Object.assign(committed, work); work = null; return { rows: [] }; }
      if (s === 'ROLLBACK') { work = null; return { rows: [] }; }
      const row = insert(s, params);
      return { rows: /RETURNING id/i.test(s) ? [{ id: row.id }] : [], rowCount: 1 };
    },
    release() {},
  };

  /** Valor tal como lo devolvería PostgreSQL con ::text / to_char. */
  function asPgText(table, col, v) {
    if (v === null || v === undefined) return null;
    const c = colType.get(`${table}.${col}`);
    switch (c?.data_type) {
      case 'boolean': return v ? 'true' : 'false';
      case 'numeric': {
        const r = toScaled(v, c.numeric_scale, { round: true });
        const neg = r.v < 0n;
        const a = (neg ? -r.v : r.v).toString().padStart(c.numeric_scale + 1, '0');
        return `${neg ? '-' : ''}${a.slice(0, -c.numeric_scale)}.${a.slice(-c.numeric_scale)}`;
      }
      case 'date': return String(v).slice(0, 10);
      case 'timestamp with time zone': {
        const d = new Date(String(v));
        return `${d.toISOString().slice(0, 19)}.${String(d.getUTCMilliseconds() * 1000).padStart(6, '0')}`;
      }
      case 'jsonb': return JSON.stringify(JSON.parse(v));
      default: return String(v);
    }
  }

  /** Filas de un owner en la forma del lector de destino (nombres del contrato, `_dest_id`, refs físicas). */
  function destTables(owner, contractTables) {
    const out = {};
    for (const table of contractTables) {
      const rows = (committed[table.name] ?? []).filter((r) => r.owner === owner);
      out[table.name] = rows.map((r) => {
        const o = {};
        if (table.sourceId) o._dest_id = String(r.id);
        for (const f of table.fields) {
          const col = table.sourceId && f.name === 'id' ? 'source_id' : f.name;
          o[f.name] = asPgText(table.name, col, r[col]);
        }
        return o;
      });
    }
    return out;
  }

  /** Cliente que responde a las consultas de readDestPg desde lo capturado (y registra cualquier escritura). */
  function readerClient(contractTables, { dropColumn } = {}) {
    const statements = [];
    return {
      statements,
      async query(sql, params = []) {
        statements.push(sql);
        if (/^SHOW transaction_read_only/.test(sql)) return { rows: [{ transaction_read_only: 'on' }] };
        if (/information_schema\.columns/.test(sql)) {
          return { rows: columns.filter((c) => `${c.table_name}.${c.column_name}` !== dropColumn) };
        }
        const m = /FROM compras\.(\w+) WHERE owner = \$1/.exec(sql);
        if (m) return { rows: destTables(params[0], contractTables)[m[1]] };
        return { rows: [] };
      },
    };
  }

  return {
    pool: { connect: async () => client },
    committed,
    log,
    destTables,
    readerClient,
  };
}
