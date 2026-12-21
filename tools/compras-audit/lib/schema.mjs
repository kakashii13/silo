// Verificación estática del contrato contra un archivo de migración SQL (sin conectarse a PostgreSQL).
import { readFileSync } from 'node:fs';
import { checkDestColumns } from './dest.mjs';

const TYPE_MAP = [
  [/^TEXT\b/i, 'text'],
  [/^BIGINT\b/i, 'bigint'],
  [/^INTEGER\b|^INT\b/i, 'integer'],
  [/^BOOLEAN\b/i, 'boolean'],
  [/^DATE\b/i, 'date'],
  [/^TIMESTAMPTZ\b|^TIMESTAMP\s+WITH\s+TIME\s+ZONE\b/i, 'timestamp with time zone'],
  [/^JSONB\b/i, 'jsonb'],
  [/^NUMERIC\b/i, 'numeric'],
];

/** Extrae columnas (formato information_schema) de los CREATE TABLE compras.* de un SQL. */
export function columnsFromMigrationSql(sql) {
  const out = [];
  const re = /CREATE TABLE(?: IF NOT EXISTS)?\s+compras\.(\w+)\s*\(([\s\S]*?)\n\);/gi;
  let m;
  while ((m = re.exec(sql))) {
    const table = m[1];
    for (const rawLine of m[2].split('\n')) {
      const line = rawLine.trim().replace(/,$/, '');
      if (!line || /^(UNIQUE|PRIMARY|FOREIGN|CHECK|CONSTRAINT)\b|^--/i.test(line)) continue;
      const cm = /^(\w+)\s+(.+)$/.exec(line);
      if (!cm) continue;
      const typeText = cm[2];
      const hit = TYPE_MAP.find(([r]) => r.test(typeText));
      const scale = /^NUMERIC\s*\(\s*\d+\s*,\s*(\d+)\s*\)/i.exec(typeText);
      out.push({
        table_name: table,
        column_name: cm[1],
        data_type: hit ? hit[1] : typeText.split(/\s/)[0].toLowerCase(),
        numeric_scale: scale ? Number(scale[1]) : null,
      });
    }
  }
  return out;
}

export function checkMigrationFile(path) {
  const cols = columnsFromMigrationSql(readFileSync(path, 'utf8'));
  return { columns: cols.length, issues: checkDestColumns(cols) };
}
