// Lectura de origen: copia SQLite de Nutrify, SIEMPRE en modo solo lectura y en una única transacción de lectura.
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { SOURCE_ONLY_TABLES, SOURCE_USER_VERSION, TABLES } from './contract.mjs';

const qi = (s) => `"${String(s).replace(/"/g, '""')}"`;

export function readSourceSqlite(sqlitePath) {
  if (!existsSync(sqlitePath)) throw new Error(`No existe el archivo SQLite: ${sqlitePath}`);
  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  const schemaIssues = [];
  const tables = {};
  const meta = {};
  try {
    db.exec('PRAGMA query_only = ON');
    db.exec('BEGIN'); // snapshot consistente de todas las tablas
    try {
      meta.userVersion = Number(db.prepare('PRAGMA user_version').get().user_version);
      if (meta.userVersion !== SOURCE_USER_VERSION) {
        schemaIssues.push({ table: '*', detail: `user_version=${meta.userVersion}, el contrato espera ${SOURCE_USER_VERSION}` });
      }
      const present = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all()
        .map((r) => r.name);
      const known = new Set([...TABLES.map((t) => t.name), ...SOURCE_ONLY_TABLES]);
      meta.outsideContract = {};
      for (const name of present.filter((n) => !known.has(n) || SOURCE_ONLY_TABLES.includes(n))) {
        meta.outsideContract[name] = Number(db.prepare(`SELECT count(*) AS n FROM ${qi(name)}`).get().n);
      }
      for (const table of TABLES) {
        if (!present.includes(table.name)) {
          schemaIssues.push({ table: table.name, detail: 'tabla ausente en origen' });
          continue;
        }
        const cols = new Set(db.prepare(`PRAGMA table_info(${qi(table.name)})`).all().map((c) => c.name));
        const missing = table.fields.filter((f) => !cols.has(f.name)).map((f) => f.name);
        if (missing.length) {
          schemaIssues.push({ table: table.name, detail: `columnas ausentes en origen: ${missing.join(', ')}` });
          continue;
        }
        const extra = [...cols].filter((c) => !table.fields.some((f) => f.name === c));
        if (extra.length) meta.unmappedColumns = { ...meta.unmappedColumns, [table.name]: extra };
        const sql = `SELECT ${table.fields.map((f) => qi(f.name)).join(', ')} FROM ${qi(table.name)} ORDER BY ${table.key.map(qi).join(', ')}`;
        tables[table.name] = db.prepare(sql).all().map((r) => ({ ...r }));
      }
    } finally {
      db.exec('COMMIT');
    }
  } finally {
    db.close();
  }
  return { tables, schemaIssues, meta };
}
