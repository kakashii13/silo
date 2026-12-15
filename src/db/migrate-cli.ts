import { createLogger } from '../logger.js';
import { createPool } from './pool.js';
import { runMigrations } from './migrate.js';

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL no está definido');
  process.exit(1);
}
const logger = createLogger(process.env.LOG_LEVEL ?? 'info', false);
const pool = createPool(url, 1);
try {
  const applied = await runMigrations(pool, logger);
  logger.info({ applied }, applied.length ? 'Migraciones aplicadas' : 'Base al día, nada para migrar');
} catch (err) {
  logger.error({ err }, 'Error ejecutando migraciones');
  process.exitCode = 1;
} finally {
  await pool.end();
}
