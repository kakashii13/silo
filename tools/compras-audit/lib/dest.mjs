// Lectura de destino: esquema PostgreSQL `compras`, en transacción READ ONLY, o un volcado JSON con la forma del contrato.
// Todas las columnas se leen como texto (::text / to_char) para no depender de los parsers de node-pg
// (NUMERIC -> string es seguro, pero DATE -> Date usa la zona local y puede correr un día).
import { readFileSync } from 'node:fs';
import { PG_TYPE, TABLES, destColumn } from './contract.mjs';

const SCALE = { money: 2, dec3: 3, dec4: 4 };

function selectExpr(table, field) {
  const col = destColumn(table, field);
  switch (field.type) {
    case 'text': return `${col} AS "${field.name}"`;
    case 'date': return `to_char(${col}, 'YYYY-MM-DD') AS "${field.name}"`;
    case 'ts': return `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS "${field.name}"`;
    default: return `${col}::text AS "${field.name}"`;
  }
}

export function buildDestSelect(table) {
  const cols = table.fields.map((f) => selectExpr(table, f));
  if (table.sourceId) cols.unshift('id::text AS "_dest_id"');
  const order = table.sourceId ? 'id' : table.key.join(', ');
  return `SELECT ${cols.join(', ')} FROM compras.${table.name} WHERE owner = $1 ORDER BY ${order}`;
}

/** Verifica el esquema destino contra el contrato (columnas, tipos y escalas NUMERIC). */
export function checkDestColumns(columns) {
  const issues = [];
  const byTable = new Map();
  for (const c of columns) {
    if (!byTable.has(c.table_name)) byTable.set(c.table_name, new Map());
    byTable.get(c.table_name).set(c.column_name, c);
  }
  for (const table of TABLES) {
    const cols = byTable.get(table.name);
    if (!cols) {
      issues.push({ table: table.name, detail: 'tabla ausente en destino (compras)' });
      continue;
    }
    if (!cols.has('owner')) issues.push({ table: table.name, detail: 'falta columna owner' });
    if (table.sourceId && !cols.has('id')) issues.push({ table: table.name, detail: 'falta id físico' });
    for (const field of table.fields) {
      const name = destColumn(table, field);
      const c = cols.get(name);
      if (!c) {
        issues.push({ table: table.name, detail: `falta columna ${name}` });
        continue;
      }
      const base = field.type.startsWith('ref:') ? ['integer', 'bigint'] : PG_TYPE[field.type];
      const ok = Array.isArray(base) ? base.includes(c.data_type) : base === c.data_type;
      if (!ok) issues.push({ table: table.name, detail: `${name}: tipo ${c.data_type}, contrato ${field.type}` });
      const scale = SCALE[field.type];
      if (scale !== undefined && c.numeric_scale != null && Number(c.numeric_scale) !== scale) {
        issues.push({ table: table.name, detail: `${name}: escala ${c.numeric_scale}, contrato ${scale}` });
      }
    }
  }
  return issues;
}

/**
 * Lee el destino sin escribir: BEGIN READ ONLY + REPEATABLE READ (snapshot único) y ROLLBACK siempre.
 * @param {{query: Function}} client  cliente `pg` (o compatible) ya conectado.
 */
export async function readDestPg(client, owner, { statementTimeoutMs = 60_000 } = {}) {
  if (!owner || !String(owner).trim()) throw new Error('owner es obligatorio para leer el destino');
  const tables = {};
  let schemaIssues = [];
  await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const ro = await client.query('SHOW transaction_read_only');
    if (ro.rows[0]?.transaction_read_only !== 'on') throw new Error('La transacción de lectura no quedó en modo READ ONLY');
    await client.query(`SET LOCAL statement_timeout = ${Number(statementTimeoutMs) | 0}`);
    const cols = await client.query(
      `SELECT table_name, column_name, data_type, numeric_scale
         FROM information_schema.columns WHERE table_schema = 'compras' ORDER BY table_name, ordinal_position`,
    );
    schemaIssues = checkDestColumns(cols.rows);
    // Sin contrato válido no se consultan datos: no se presume paridad.
    if (!schemaIssues.length) {
      for (const table of TABLES) tables[table.name] = (await client.query(buildDestSelect(table), [owner])).rows;
    }
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
  }
  return { tables, schemaIssues };
}

/**
 * Volcado de destino adaptado (para cuando el esquema real difiere o no hay acceso directo):
 * { "format": "compras-audit-dest-dump", "version": 1, "tables": { "<tabla>": [ { campos del contrato, _dest_id } ] } }
 */
export function readDestDump(path) {
  const j = JSON.parse(readFileSync(path, 'utf8'));
  if (j.format !== 'compras-audit-dest-dump' || j.version !== 1) throw new Error('Volcado de destino con formato desconocido');
  const schemaIssues = [];
  for (const table of TABLES) {
    if (!Array.isArray(j.tables?.[table.name])) schemaIssues.push({ table: table.name, detail: 'tabla ausente en el volcado' });
  }
  return { tables: j.tables ?? {}, schemaIssues };
}
