// CLI del importador explícito SQLite (copia de Nutrify) -> PostgreSQL `compras`.
// Sin auto-seed: sólo corre cuando se invoca de forma explícita.
//
// Uso:
//   pnpm import:compras --sqlite ./copia-nutrify.db --owner compras:v1:<hash> [--dry-run]
//   pnpm import:compras --sqlite ./copia-nutrify.db --owner-email persona@ejemplo.com [--dry-run]
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { comprasOwnerKey } from '../compras/auth.js';
import { formatComprasImportReport, importComprasFromSqlite } from '../compras/importer.js';
import { createPool } from '../db/pool.js';

type Args = {
  sqlitePath: string;
  owner: string;
  dryRun: boolean;
};

function usage(msg: string): never {
  process.stderr.write(
    `${msg}\n\nUso: compras-cli --sqlite <archivo.db> (--owner <clave> | --owner-email <email>) [--dry-run]\n`,
  );
  process.exit(2);
}

function parseArgs(argv: string[]): Args {
  let sqlitePath = '';
  let owner = '';
  let ownerEmail = '';
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (!v || v.startsWith('--')) usage(`Falta el valor de ${a}`);
      return v;
    };
    if (a === '--sqlite') sqlitePath = value();
    else if (a === '--owner') owner = value();
    else if (a === '--owner-email') ownerEmail = value();
    else if (a === '--dry-run') dryRun = true;
    else usage(`Argumento desconocido: ${a}`);
  }

  if (!sqlitePath) usage('Indicá la ruta a la copia SQLite con --sqlite <archivo.db>');
  const resolvedPath = resolve(sqlitePath);
  if (!existsSync(resolvedPath)) usage(`No se encontró el archivo SQLite: ${resolvedPath}`);

  if (owner && ownerEmail) usage('Indicá --owner o --owner-email, no ambos');
  const resolvedOwner = owner.trim() || (ownerEmail.trim() ? comprasOwnerKey(ownerEmail) : '');
  if (!resolvedOwner) usage('Indicá el propietario explícito con --owner o --owner-email');

  return { sqlitePath: resolvedPath, owner: resolvedOwner, dryRun };
}

const databaseUrl = process.env.DATABASE_URL?.trim();
if (!databaseUrl) usage('DATABASE_URL es obligatorio');

const args = parseArgs(process.argv.slice(2));
const pool = createPool(databaseUrl, 2);

try {
  const report = await importComprasFromSqlite(pool, {
    sqlitePath: args.sqlitePath,
    owner: args.owner,
    dryRun: args.dryRun,
  });
  process.stdout.write(`${formatComprasImportReport(report)}\n`);
} catch (err) {
  process.stderr.write(`Error en la importación de Compras: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
