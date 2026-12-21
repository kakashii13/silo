#!/usr/bin/env node
// Herramienta de conciliación Compras: Nutrify SQLite -> Silo PostgreSQL `compras`. Solo lectura.
//
//   node tools/compras-audit/cli.mjs source  --sqlite <copia.db> [--out m-src.json] [--plain]
//   node tools/compras-audit/cli.mjs dest    --owner <clave> [--out m-dst.json] [--plain]   (DATABASE_URL en el entorno)
//   node tools/compras-audit/cli.mjs dest    --dump <volcado.json> [--out m-dst.json] [--plain]
//   node tools/compras-audit/cli.mjs compare <m-src.json> <m-dst.json> [--json informe.json]
//   node tools/compras-audit/cli.mjs drill   --sqlite <copia.db> [--keep]
//   node tools/compras-audit/cli.mjs schema  [--migration <archivo.sql>]
//
// Códigos de salida: 0 conciliado, 1 diferencias, 2 contrato/uso.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stableStringify } from './lib/canon.mjs';
import { EXIT, compareManifests, formatComparison } from './lib/compare.mjs';
import { readDestDump, readDestPg } from './lib/dest.mjs';
import { buildManifest, formatCents } from './lib/manifest.mjs';
import { restoreDrill } from './lib/restore.mjs';
import { checkMigrationFile } from './lib/schema.mjs';
import { readSourceSqlite } from './lib/source.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

function parse(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const k = a.slice(2);
    if (['plain', 'keep'].includes(k)) opt[k] = true;
    else {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) usage(`Falta el valor de ${a}`);
      opt[k] = v;
    }
  }
  return { pos, opt };
}

function usage(msg) {
  process.stderr.write(`${msg}\nVer el encabezado de cli.mjs o README.md para el uso.\n`);
  process.exit(EXIT.CONTRACT);
}

function writeJson(path, obj) {
  writeFileSync(path, `${stableStringify(obj)}\n`, { flag: 'wx' }); // nunca sobrescribe
}

function summarize(m) {
  const counts = Object.entries(m.body.tables).map(([t, v]) => `${t}=${v.count}`).join(', ');
  const sev = (s) => m.body.anomalies.filter((a) => a.severity === s).length;
  return [
    `Manifiesto ${m.side} ${m.digest}`,
    `Conteos: ${counts}`,
    `Total tickets: ${formatCents(m.body.tickets.declaredTotalCents)} · suma de líneas: ${formatCents(m.body.tickets.lineAmountsCents)}`,
    `Anomalías: ${sev('error')} error, ${sev('warning')} aviso, ${sev('info')} info`,
    ...m.body.anomalies.filter((a) => a.severity !== 'info').slice(0, 30).map((a) => `  [${a.severity}] ${a.code} ${a.table} ${a.key ?? ''} ${a.detail ?? ''}`),
  ].join('\n');
}

const { pos, opt } = parse(process.argv.slice(2));
const cmd = pos[0];

if (cmd === 'source') {
  if (!opt.sqlite) usage('Falta --sqlite');
  const r = readSourceSqlite(resolve(opt.sqlite));
  const m = buildManifest({ side: 'source', ...r, plain: opt.plain });
  if (opt.out) writeJson(opt.out, m);
  process.stdout.write(`${summarize(m)}\n`);
  if (r.meta.outsideContract && Object.keys(r.meta.outsideContract).length) {
    process.stdout.write(`Tablas fuera del contrato: ${JSON.stringify(r.meta.outsideContract)}\n`);
  }
  process.exitCode = r.schemaIssues.length ? EXIT.CONTRACT : EXIT.OK;
} else if (cmd === 'dest') {
  let r;
  if (opt.dump) r = readDestDump(resolve(opt.dump));
  else {
    if (!opt.owner) usage('Falta --owner (o --dump)');
    const url = process.env.DATABASE_URL?.trim();
    if (!url) usage('DATABASE_URL es obligatorio para leer el destino');
    const { default: pg } = await import('pg');
    const client = new pg.Client({ connectionString: url, application_name: 'compras-audit' });
    await client.connect();
    try {
      r = await readDestPg(client, opt.owner);
    } finally {
      await client.end();
    }
  }
  const m = buildManifest({ side: 'dest', tables: r.tables, schemaIssues: r.schemaIssues, plain: opt.plain });
  if (opt.out) writeJson(opt.out, m);
  process.stdout.write(`${summarize(m)}\n`);
  process.exitCode = r.schemaIssues.length ? EXIT.CONTRACT : EXIT.OK;
} else if (cmd === 'compare') {
  if (pos.length < 3) usage('Uso: compare <m-src.json> <m-dst.json>');
  const [src, dst] = pos.slice(1, 3).map((p) => JSON.parse(readFileSync(p, 'utf8')));
  const r = compareManifests(src, dst);
  if (opt.json) writeJson(opt.json, r);
  process.stdout.write(`${formatComparison(r)}\n`);
  process.exitCode = r.exitCode;
} else if (cmd === 'drill') {
  if (!opt.sqlite) usage('Falta --sqlite');
  const workDir = mkdtempSync(join(tmpdir(), 'compras-audit-'));
  try {
    const r = restoreDrill({ sqlitePath: resolve(opt.sqlite), workDir });
    for (const s of r.steps) process.stdout.write(`${s.ok ? 'OK ' : 'FALLA'} ${s.name}\n`);
    process.stdout.write(`${r.ok ? 'Ensayo de restauración correcto' : 'Ensayo de restauración FALLIDO'} (${workDir}${opt.keep ? '' : ', eliminado'})\n`);
    process.exitCode = r.ok ? EXIT.OK : EXIT.DIFF;
  } finally {
    if (!opt.keep) rmSync(workDir, { recursive: true, force: true });
  }
} else if (cmd === 'schema') {
  const file = resolve(opt.migration ?? join(HERE, '..', '..', 'src', 'db', 'migrations', '005_compras.sql'));
  const r = checkMigrationFile(file);
  process.stdout.write(`${r.columns} columnas leídas de ${file}\n`);
  for (const i of r.issues) process.stdout.write(`  contrato: ${i.table}: ${i.detail}\n`);
  process.stdout.write(r.issues.length ? 'El esquema NO cumple el contrato\n' : 'El esquema cumple el contrato\n');
  process.exitCode = r.issues.length ? EXIT.CONTRACT : EXIT.OK;
} else {
  usage(`Comando desconocido: ${cmd ?? '(ninguno)'}`);
}
