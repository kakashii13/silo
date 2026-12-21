// Simulación de copia y restauración de SQLite en un directorio temporal, sin tocar el original.
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { sha256 } from './canon.mjs';
import { compareManifests } from './compare.mjs';
import { buildManifest } from './manifest.mjs';
import { readSourceSqlite } from './source.mjs';

export function fileDigest(path) {
  return existsSync(path) ? sha256(readFileSync(path)) : null;
}

/** Copia consistente con VACUUM INTO desde una conexión de solo lectura (no requiere detener al escritor). */
export function snapshotSqlite(sourcePath, outPath) {
  if (existsSync(outPath)) throw new Error(`El destino de la copia ya existe: ${outPath}`);
  const db = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    db.exec(`VACUUM INTO '${outPath.replace(/'/g, "''")}'`);
  } finally {
    db.close();
  }
}

export function checkSqliteIntegrity(path) {
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    const integrity = db.prepare('PRAGMA integrity_check').all().map((r) => r.integrity_check);
    const fk = db.prepare('PRAGMA foreign_key_check').all();
    const userVersion = Number(db.prepare('PRAGMA user_version').get().user_version);
    return { ok: integrity.length === 1 && integrity[0] === 'ok' && fk.length === 0, integrity, foreignKeyViolations: fk.length, userVersion };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  } finally {
    db?.close();
  }
}

export function manifestOfSqlite(path, opts = {}) {
  const r = readSourceSqlite(path);
  return buildManifest({ side: 'source', tables: r.tables, schemaIssues: r.schemaIssues, meta: r.meta, plain: opts.plain });
}

/**
 * Ensayo completo: copia -> restauración -> integridad -> manifiesto idéntico -> origen intacto.
 * `restoreFrom` permite inyectar una copia alterada (pruebas negativas).
 */
export function restoreDrill({ sqlitePath, workDir, restoreFrom }) {
  const steps = [];
  const step = (name, ok, detail) => steps.push({ name, ok: Boolean(ok), detail });
  const before = { main: fileDigest(sqlitePath), wal: fileDigest(`${sqlitePath}-wal`) ?? sha256(new Uint8Array()) };

  const snap = join(workDir, 'snapshot.db');
  const restored = join(workDir, 'restored.db');
  let original;
  try {
    original = manifestOfSqlite(sqlitePath);
    step('manifiesto del origen', !original.body.anomalies.some((a) => a.code === 'contrato'), original.digest);
    snapshotSqlite(sqlitePath, snap);
    step('copia consistente (VACUUM INTO, solo lectura)', existsSync(snap), snap);
    copyFileSync(restoreFrom ?? snap, restored);
    step('restauración a archivo temporal', existsSync(restored), restored);
    const integ = checkSqliteIntegrity(restored);
    step('integridad y claves foráneas de la restauración', integ.ok, integ);
    if (integ.ok) {
      const rest = manifestOfSqlite(restored);
      const cmp = compareManifests(original, { ...rest, side: 'dest' });
      // Comparación origen vs restaurado: ambos se leen con el lector SQLite (mismo id físico = id de origen).
      step('manifiesto restaurado idéntico al origen', rest.digest === original.digest && cmp.verdict === 'OK', {
        source: original.digest,
        restored: rest.digest,
        verdict: cmp.verdict,
      });
    }
  } catch (e) {
    step('error', false, e instanceof Error ? e.message : String(e));
  }
  const after = { main: fileDigest(sqlitePath), wal: fileDigest(`${sqlitePath}-wal`) ?? sha256(new Uint8Array()) };
  step('origen sin modificaciones (sha256 antes = después)', before.main === after.main && before.wal === after.wal, { before, after });
  return { ok: steps.every((s) => s.ok), steps, sourceDigest: original?.digest ?? null };
}
