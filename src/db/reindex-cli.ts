// Reindexa los chunks (RAG profundo) de todos los ítems no archivados.
// Útil para documentos cargados antes de la migración 002 o importados en bloque.
// Respeta #privado: con IA externa, los chunks privados se guardan sin embedding.
// Uso: pnpm reindex [--dry-run]  ·  en producción: pnpm reindex:prod
import { createAiService } from '../ai/service.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import { indexItemChunks } from '../pipeline/process-capture.js';
import { buildItemChunks } from '../search/chunker.js';
import { createPool } from './pool.js';
import { PgStore } from './store.js';

const PAGE = 50;
/** Pausa entre ítems con chunks para no quemar la cuota de embeddings (100 RPM). */
const PAUSE_MS = 1_000;

const dryRun = process.argv.includes('--dry-run');
const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL, false);
const pool = createPool(config.DATABASE_URL, 2);
const store = new PgStore(pool);
const ai = createAiService(config, logger);

let scanned = 0;
let indexed = 0;
let chunks = 0;
let failed = 0;
try {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM items WHERE status <> 'archived' ORDER BY created_at ASC`,
  );
  const ids = rows.map((r) => r.id);
  for (let start = 0; start < ids.length; start += PAGE) {
    const pageIds = ids.slice(start, start + PAGE);
    const [items, privateIds] = await Promise.all([store.getItemsByIds(pageIds), store.privateItemIds(pageIds)]);
    for (const item of items) {
      scanned++;
      try {
        const attachments = await store.listAttachmentsByItem(item.id);
        const planned = buildItemChunks(item, attachments).length;
        if (dryRun) {
          if (planned > 0) {
            indexed++;
            chunks += planned;
          }
          continue;
        }
        const n = await indexItemChunks({ store, ai, logger }, item, attachments, privateIds.has(item.id));
        if (n > 0) {
          indexed++;
          chunks += n;
          await new Promise((r) => setTimeout(r, PAUSE_MS));
        }
      } catch (err) {
        failed++;
        logger.warn({ err, itemId: item.id }, 'No se pudo reindexar el ítem');
      }
    }
  }
  logger.info({ dryRun, scanned, indexed, chunks, failed }, 'Reindexado de chunks terminado');
} catch (err) {
  logger.error({ err }, 'Error reindexando chunks');
  process.exitCode = 1;
} finally {
  await pool.end();
}
