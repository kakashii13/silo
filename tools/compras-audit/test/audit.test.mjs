// Pruebas de la herramienta de conciliación (node:test). Ejecutar desde la raíz del repositorio:
//   node --import tsx --test tools/compras-audit/test/
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { importComprasFromSqlite } from '../../../src/compras/importer.ts';
import { parseDecimal, stableStringify, toScaled } from '../lib/canon.mjs';
import { compareManifests } from '../lib/compare.mjs';
import { TABLES } from '../lib/contract.mjs';
import { buildDestSelect, checkDestColumns, readDestPg } from '../lib/dest.mjs';
import { buildManifest } from '../lib/manifest.mjs';
import { fileDigest, manifestOfSqlite, restoreDrill } from '../lib/restore.mjs';
import { checkMigrationFile, columnsFromMigrationSql } from '../lib/schema.mjs';
import { createCapturePg } from './capture-pg.mjs';
import { EXPECTED_TOTAL_CENTS, makeSourceDb, tmp } from './fixtures.mjs';

const OWNER = 'compras:v1:propietario-ficticio';
const CLI = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const MIGRATION = fileURLToPath(new URL('../../../src/db/migrations/005_compras.sql', import.meta.url));
const dirs = [];
const newDir = () => { const d = tmp(); dirs.push(d); return d; };
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

function source(opts) {
  const path = makeSourceDb(join(newDir(), 'nutrify.db'), opts);
  return { path, manifest: manifestOfSqlite(path, { plain: true }) };
}

/** Importa con el importador real hacia el doble y devuelve el manifiesto de destino leído por readDestPg. */
async function importAndRead(sqlitePath, { times = 1, mutate, captureOpts, readerOpts } = {}) {
  const cap = createCapturePg(captureOpts);
  const reports = [];
  for (let i = 0; i < times; i++) reports.push(await importComprasFromSqlite(cap.pool, { sqlitePath, owner: OWNER }));
  const reader = cap.readerClient(TABLES, readerOpts);
  const r = await readDestPg(reader, OWNER);
  if (mutate) mutate(r.tables);
  return { cap, reader, reports, read: r, manifest: buildManifest({ side: 'dest', tables: r.tables, schemaIssues: r.schemaIssues, plain: true }) };
}

describe('canonicalización exacta', () => {
  test('importes a centavos sin deriva de punto flotante', () => {
    assert.equal(toScaled(1234.1, 2).v, 123410n);
    assert.equal(toScaled('3310.45', 2).v, 331045n);
    assert.equal(toScaled(-0.5, 2).v, -50n);
    assert.equal(toScaled(2935.99, 2).v, 293599n);
    assert.equal(toScaled(0.1 + 0.2, 2).exact, false, '0.30000000000000004 no es un importe exacto');
    assert.equal(toScaled(10.005, 2).exact, false);
    assert.deepEqual(parseDecimal('1.5e-7'), { int: 15n, scale: 8 });
    assert.equal(toScaled(1e21, 2).v, 100000000000000000000000n);
    assert.equal(toScaled(0.08165, 4, { round: true }).v, 817n);
    assert.equal(toScaled(-0.08165, 4, { round: true }).v, -817n);
  });
  test('JSON estable independiente del orden de claves', () => {
    assert.equal(stableStringify({ b: 1, a: [2, { d: 1, c: 2n }] }), stableStringify({ a: [2, { c: 2n, d: 1 }], b: 1 }));
  });
});

describe('contrato vs esquema destino', () => {
  test('005_compras.sql cumple el contrato', () => {
    const r = checkMigrationFile(MIGRATION);
    assert.deepEqual(r.issues, []);
    assert.ok(r.columns > 100);
  });
  test('detecta columna faltante, escala NUMERIC distinta y tipo distinto', () => {
    const sql = readFileSync(MIGRATION, 'utf8')
      .replace('amount      NUMERIC(12, 2) NOT NULL', 'amount      NUMERIC(12, 3) NOT NULL')
      .replace('  observed_at DATE NOT NULL,\n', '  observed_at TEXT NOT NULL,\n')
      .replace('  replaces_qty        NUMERIC(12, 3),\n', '');
    assert.notEqual(sql, readFileSync(MIGRATION, 'utf8'));
    const found = checkDestColumns(columnsFromMigrationSql(sql)).map((i) => `${i.table}: ${i.detail}`);
    assert.ok(found.some((d) => d.includes('ticket_lines: amount: escala 3')), found.join('\n'));
    assert.ok(found.some((d) => d.includes('prices: observed_at: tipo text')), found.join('\n'));
    assert.ok(found.some((d) => d.includes('list_items: falta columna replaces_qty')), found.join('\n'));
  });
  test('SELECT de destino: filtra por owner, lee todo como texto y traduce id -> source_id', () => {
    const sql = buildDestSelect(TABLES.find((t) => t.name === 'tickets'));
    assert.match(sql, /WHERE owner = \$1/);
    assert.match(sql, /source_id::text AS "id"/);
    assert.match(sql, /to_char\(date, 'YYYY-MM-DD'\)/);
    assert.match(sql, /total::text AS "total"/);
    assert.doesNotMatch(sql, /INSERT|UPDATE|DELETE/i);
  });
});

describe('manifiestos reproducibles', () => {
  test('mismo origen -> mismo digest; distinto orden físico de inserción -> mismo digest', () => {
    const a = source();
    const again = manifestOfSqlite(a.path, { plain: true });
    const b = source({ reverse: true });
    assert.equal(a.manifest.digest, again.digest);
    assert.equal(a.manifest.digest, b.manifest.digest);
    assert.equal(a.manifest.body.tickets.declaredTotalCents, EXPECTED_TOTAL_CENTS.toString());
    assert.equal(a.manifest.body.tables.ticket_lines.count, 5);
  });
  test('modo hash no expone textos y difiere de modo plain', () => {
    const a = source();
    const hashed = manifestOfSqlite(a.path);
    assert.ok(!JSON.stringify(hashed).includes('Pechuga'));
    assert.notEqual(hashed.digest, a.manifest.digest);
    assert.equal(compareManifests(a.manifest, { ...hashed, side: 'dest' }).verdict, 'CONTRATO');
  });
  test('informa tablas fuera del contrato (modules) sin ignorarlas en silencio', () => {
    const a = source();
    assert.deepEqual(a.manifest.meta.outsideContract, { modules: 1 });
  });
});

describe('importador real -> lector de destino -> comparación (positivo)', () => {
  test('conciliado: conteos, total en centavos, relaciones por ID con ids físicos distintos', async () => {
    const src = source();
    const dst = await importAndRead(src.path);
    const cmp = compareManifests(src.manifest, dst.manifest);
    assert.equal(cmp.verdict, 'OK', JSON.stringify(cmp, null, 1).slice(0, 3000));
    assert.equal(cmp.exitCode, 0);
    assert.equal(cmp.tickets.declaredTotal.dest, EXPECTED_TOTAL_CENTS.toString());
    // Los ids físicos de destino arrancan en 1000: la igualdad prueba la traducción id -> source_id.
    assert.ok(dst.read.tables.ticket_lines.every((l) => Number(l.ticket_id) >= 1000));
    assert.equal(dst.reports[0].reconciliation.ticketsTotalCents, Number(EXPECTED_TOTAL_CENTS));
  });
  test('la lectura de destino es READ ONLY y siempre termina en ROLLBACK', async () => {
    const src = source();
    const dst = await importAndRead(src.path);
    const st = dst.reader.statements;
    assert.match(st[0], /^BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY$/);
    assert.equal(st.at(-1), 'ROLLBACK');
    assert.ok(st.every((s) => !/\b(INSERT|UPDATE|DELETE|TRUNCATE|DROP|ALTER|CREATE)\b/i.test(s)));
  });
  test('importar dos veces no cambia conteos ni manifiesto', async () => {
    const src = source();
    const once = await importAndRead(src.path);
    const twice = await importAndRead(src.path, { times: 2 });
    assert.equal(once.manifest.digest, twice.manifest.digest);
    assert.equal(compareManifests(src.manifest, twice.manifest).verdict, 'OK');
  });
});

describe('casos negativos de conciliación', () => {
  const lineBy = (t, id) => t.ticket_lines.find((l) => l.id === String(id));

  test('línea faltante compensada en otra línea: total coincide pero NO concilia', async () => {
    const src = source();
    const dst = await importAndRead(src.path, {
      mutate: (t) => {
        // Ticket 1: se pierde la línea 2 (1000.00) y su importe se suma a la línea 1.
        lineBy(t, 1).amount = '1850.00';
        t.ticket_lines = t.ticket_lines.filter((l) => l.id !== '2');
      },
    });
    const cmp = compareManifests(src.manifest, dst.manifest);
    assert.equal(cmp.verdict, 'DIFERENCIAS');
    assert.equal(cmp.exitCode, 1);
    assert.ok(cmp.tickets.declaredTotal.equal);
    assert.ok(cmp.tickets.lineAmounts.equal);
    assert.deepEqual(cmp.tables.ticket_lines.missing, ['["2"]']);
    assert.equal(cmp.tables.ticket_lines.changed[0].fields[0].field, 'amount');
    assert.ok(cmp.tickets.perTicket.some((p) => p.key === '["1"]' && p.fields.some((f) => f.field === 'lines')));
    assert.match(cmp.notes.join(' '), /coincide.*NO está conciliado/);
  });

  test('relación cruzada (productos intercambiados entre líneas) con totales idénticos', async () => {
    const src = source();
    const dst = await importAndRead(src.path, {
      mutate: (t) => {
        const a = lineBy(t, 3);
        const b = lineBy(t, 4);
        [a.product_id, b.product_id] = [b.product_id, a.product_id];
      },
    });
    const cmp = compareManifests(src.manifest, dst.manifest);
    assert.equal(cmp.verdict, 'DIFERENCIAS');
    assert.ok(cmp.tickets.declaredTotal.equal);
    const rel = cmp.tables.ticket_lines.changed.flatMap((c) => c.fields).filter((f) => f.relation);
    assert.equal(rel.length, 2);
    assert.deepEqual(rel.map((f) => [f.source, f.dest]).sort(), [['2', '6'], ['6', '2']]);
  });

  test('ticket duplicado bajo otro source_id: sobrante con mismo contenido', async () => {
    const src = source();
    const dst = await importAndRead(src.path, {
      mutate: (t) => {
        t.tickets.push({ ...t.tickets[0], _dest_id: '9001', id: '99', imported_at: '2026-12-01T00:00:00.000000' });
      },
    });
    const cmp = compareManifests(src.manifest, dst.manifest);
    assert.equal(cmp.verdict, 'DIFERENCIAS');
    assert.deepEqual(cmp.tables.tickets.extra, ['["99"]']);
    assert.deepEqual(cmp.tables.tickets.extraDuplicatesOf, [{ key: '["99"]', sameContentAs: '["1"]' }]);
    assert.equal(cmp.tickets.declaredTotal.equal, false);
    assert.ok(cmp.anomalies.dest.some((a) => a.code === 'posible_ticket_duplicado'));
  });

  test('diferencia de 1 centavo en una línea', async () => {
    const src = source();
    const dst = await importAndRead(src.path, { mutate: (t) => { lineBy(t, 4).amount = '524.47'; } });
    const cmp = compareManifests(src.manifest, dst.manifest);
    assert.equal(cmp.verdict, 'DIFERENCIAS');
    assert.deepEqual(cmp.tables.ticket_lines.changed[0].fields, [{ field: 'amount', relation: false, source: '52446', dest: '52447' }]);
    assert.equal(cmp.totals['ticket_lines.amount'].equal, false);
  });

  test('cantidad fraccionaria truncada (0.734 -> 0.73)', async () => {
    const src = source();
    const dst = await importAndRead(src.path, { mutate: (t) => { lineBy(t, 3).qty = '0.730'; } });
    const cmp = compareManifests(src.manifest, dst.manifest);
    assert.deepEqual(cmp.tables.ticket_lines.changed[0].fields.map((f) => [f.field, f.source, f.dest]), [['qty', '734', '730']]);
  });

  test('fila de destino sin source_id y relación huérfana', async () => {
    const src = source();
    const dst = await importAndRead(src.path, {
      mutate: (t) => {
        t.products.push({ ...t.products[0], _dest_id: '7777', id: null, name: 'Producto manual' });
        lineBy(t, 5).product_id = '424242';
      },
    });
    const cmp = compareManifests(src.manifest, dst.manifest);
    const codes = cmp.anomalies.dest.map((a) => a.code);
    assert.ok(codes.includes('sin_clave_origen'));
    assert.ok(codes.includes('relacion_huerfana'));
    assert.equal(cmp.verdict, 'DIFERENCIAS');
  });

  test('importe con más de 2 decimales en origen: error de precisión y rechazo del importador', async () => {
    const src = source({ tweak: (db) => db.exec('UPDATE ticket_lines SET amount = 850.005 WHERE id = 1') });
    await assert.rejects(importAndRead(src.path), /centavo/);
    assert.ok(src.manifest.body.anomalies.some((a) => a.code === 'precision_excede_destino' && a.detail.startsWith('amount=850.005')));
  });

  test('ticket cuyas líneas no suman lines_total: aviso en el manifiesto de origen', () => {
    const src = source({ tweak: (db) => db.exec('UPDATE ticket_lines SET amount = 2935.98 WHERE id = 3') });
    const w = src.manifest.body.anomalies.find((a) => a.code === 'lineas_no_suman');
    assert.ok(w && w.key === '["2"]' && w.detail.includes('346044 vs lines_total 346045'), JSON.stringify(w));
    assert.equal(src.manifest.body.tickets.perTicket['["2"]'].linesMatchTotal, false);
  });

  test('nombres que SQLite NOCASE admite pero lower() de PostgreSQL hace colisionar', () => {
    const src = source({ tweak: (db) => db.exec("UPDATE products SET name = 'AZÚCAR' WHERE id = 5; INSERT INTO products(id, name) VALUES (7, 'azúcar')") });
    const err = src.manifest.body.anomalies.find((a) => a.code === 'colision_nombre_ci');
    assert.ok(err, 'debe detectar la colisión');
    assert.equal(err.severity, 'error');
  });

  test('hora en fecha comercial (observed_at) que el destino DATE descarta', () => {
    const src = source({ tweak: (db) => db.exec("UPDATE prices SET observed_at = '2026-11-21 13:45:10' WHERE id = 4") });
    const w = src.manifest.body.anomalies.find((a) => a.code === 'perdida_en_destino');
    assert.ok(w && w.severity === 'warning' && w.detail.includes('13:45:10'));
  });

  test('importación interrumpida: rollback total y el comparador lo reporta todo como faltante', async () => {
    const src = source();
    const cap = createCapturePg({ failAtInsert: 12 });
    await assert.rejects(importComprasFromSqlite(cap.pool, { sqlitePath: src.path, owner: OWNER }), /fallo simulado/);
    assert.ok(cap.log.includes('ROLLBACK'));
    assert.ok(!cap.log.includes('COMMIT'));
    assert.deepEqual(Object.values(cap.committed).flat(), []);
    const r = await readDestPg(cap.readerClient(TABLES), OWNER);
    const cmp = compareManifests(src.manifest, buildManifest({ side: 'dest', tables: r.tables, plain: true }));
    assert.equal(cmp.verdict, 'DIFERENCIAS');
    assert.equal(cmp.tables.ticket_lines.missing.length, 5);
    assert.equal(cmp.tickets.declaredTotal.dest, '0');
  });

  test('esquema destino incompleto: no lee datos y el veredicto es CONTRATO (sin presumir paridad)', async () => {
    const src = source();
    const dst = await importAndRead(src.path, { readerOpts: { dropColumn: 'ticket_lines.qty' } });
    assert.deepEqual(dst.read.schemaIssues, [{ table: 'ticket_lines', detail: 'falta columna qty' }]);
    assert.ok(!dst.reader.statements.some((s) => /FROM compras\.ticket_lines WHERE/.test(s)));
    const cmp = compareManifests(src.manifest, dst.manifest);
    assert.equal(cmp.verdict, 'CONTRATO');
    assert.equal(cmp.exitCode, 2);
  });

  test('origen con versión de esquema anterior (user_version 1): CONTRATO', () => {
    const p = join(newDir(), 'v1.db');
    const db = new DatabaseSync(p);
    db.exec('CREATE TABLE products (id INTEGER PRIMARY KEY, name TEXT); PRAGMA user_version = 1;');
    db.close();
    const m = manifestOfSqlite(p, { plain: true });
    const cmp = compareManifests(m, { ...m, side: 'dest' });
    assert.equal(cmp.verdict, 'CONTRATO');
    assert.ok(cmp.contract.some((c) => c.includes('user_version=1')));
  });
});

describe('ensayo de copia y restauración SQLite', () => {
  test('positivo: copia consistente, integridad, manifiesto idéntico y origen intacto', () => {
    const src = source();
    const before = fileDigest(src.path);
    const r = restoreDrill({ sqlitePath: src.path, workDir: newDir() });
    assert.ok(r.ok, JSON.stringify(r.steps, null, 1));
    assert.equal(fileDigest(src.path), before);
    assert.equal(r.steps.length, 6);
  });

  test('negativo: copia corrupta -> falla integridad', () => {
    const src = source();
    const work = newDir();
    const bad = join(work, 'corrupta.db');
    copyFileSync(src.path, bad);
    const buf = readFileSync(bad);
    buf.fill(0xa5, 4096, buf.length); // páginas 2..n destruidas, cabecera intacta
    writeFileSync(bad, buf);
    const r = restoreDrill({ sqlitePath: src.path, workDir: work, restoreFrom: bad });
    assert.equal(r.ok, false);
    assert.equal(r.steps.find((s) => s.name.startsWith('integridad')).ok, false);
    assert.ok(r.steps.find((s) => s.name.startsWith('origen sin')).ok);
  });

  test('negativo: copia alterada (un importe) -> manifiesto distinto', () => {
    const src = source();
    const work = newDir();
    const altered = join(work, 'alterada.db');
    makeSourceDb(altered, { tweak: (db) => db.exec('UPDATE ticket_lines SET amount = 524.45 WHERE id = 4') });
    const r = restoreDrill({ sqlitePath: src.path, workDir: work, restoreFrom: altered });
    assert.equal(r.ok, false);
    const s = r.steps.find((x) => x.name.startsWith('manifiesto restaurado'));
    assert.equal(s.ok, false);
    assert.equal(s.detail.verdict, 'DIFERENCIAS');
  });
});

describe('CLI de punta a punta', () => {
  const run = (...args) => spawnSync(process.execPath, ['--no-warnings', CLI, ...args], { encoding: 'utf8' });

  test('source + dest(dump) + compare: códigos 0 y 1, no sobrescribe salidas', async () => {
    const src = source();
    const dir = newDir();
    const mSrc = join(dir, 'm-src.json');
    let r = run('source', '--sqlite', src.path, '--out', mSrc);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /Total tickets: \$7\.260,45/);

    const cap = createCapturePg();
    await importComprasFromSqlite(cap.pool, { sqlitePath: src.path, owner: OWNER });
    const good = { format: 'compras-audit-dest-dump', version: 1, tables: cap.destTables(OWNER, TABLES) };
    const bad = structuredClone(good);
    bad.tables.ticket_lines = bad.tables.ticket_lines.slice(1);
    writeFileSync(join(dir, 'good.json'), JSON.stringify(good));
    writeFileSync(join(dir, 'bad.json'), JSON.stringify(bad));
    for (const name of ['good', 'bad']) {
      r = run('dest', '--dump', join(dir, `${name}.json`), '--out', join(dir, `m-${name}.json`));
      assert.equal(r.status, 0, r.stderr);
    }
    r = run('compare', mSrc, join(dir, 'm-good.json'));
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /Veredicto: OK/);
    r = run('compare', mSrc, join(dir, 'm-bad.json'), '--json', join(dir, 'informe.json'));
    assert.equal(r.status, 1);
    assert.match(r.stdout, /falta \["1"\]/);
    assert.equal(JSON.parse(readFileSync(join(dir, 'informe.json'), 'utf8')).verdict, 'DIFERENCIAS');
    r = run('source', '--sqlite', src.path, '--out', mSrc);
    assert.notEqual(r.status, 0, 'no debe sobrescribir un manifiesto existente');
  });

  test('drill y schema', () => {
    const src = source();
    let r = run('drill', '--sqlite', src.path);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Ensayo de restauración correcto/);
    r = run('schema');
    assert.equal(r.status, 0, r.stdout);
  });
});


