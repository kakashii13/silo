// Reindexa embeddings y chunks (RAG profundo) de los ítems no archivados, con control de tasa
// para no superar la cuota de embeddings (gemini-embedding-001: 100 RPM / 30K TPM).
// - Rellena `items.embedding` cuando está en NULL.
// - Reconstruye `item_chunks` de cada ítem (con vector cuando corresponde).
// Respeta #privado: con IA externa, los privados no se vectorizan (chunks sin embedding).
// Uso: pnpm reindex [--dry-run] [--missing-only]  ·  en producción: pnpm reindex:prod
//   --missing-only: sólo ítems sin embedding o con chunks sin vector (no re-vectoriza lo ya hecho).
import { createPacedEmbedder, indexItemPaced } from '../ai/embed-paced.js';
import { createBudget } from '../ai/budget.js';
import { createAiService } from '../ai/service.js';
import { createRecorder } from '../ai/usage.js';
import { loadConfig } from '../config.js';
import { createLogger } from '../logger.js';
import { buildItemChunks } from '../search/chunker.js';
import { createPool } from './pool.js';
import { PgStore } from './store.js';

const PAGE = 50;

const dryRun = process.argv.includes('--dry-run');
const missingOnly = process.argv.includes('--missing-only');
const config = loadConfig();
const logger = createLogger(config.LOG_LEVEL, false);
const pool = createPool(config.DATABASE_URL, 2);
const store = new PgStore(pool);
const recorder = createRecorder(pool, () => logger.warn('No se pudo registrar el consumo de IA'));
const budget = config.AI_MONTHLY_BUDGET_USD ? createBudget(pool, { limitUsd: config.AI_MONTHLY_BUDGET_USD }) : undefined;
const ai = createAiService(config, logger, recorder, budget);
const embedder = createPacedEmbedder(ai, { logger });

let scanned = 0;
let itemEmbeddings = 0;
let indexed = 0;
let chunks = 0;
let chunkVectors = 0;
let failed = 0;
try {
  const { rows } = await pool.query<{ id: string; missing: boolean; chunks_without_vector: boolean }>(
    `SELECT i.id,
            i.embedding IS NULL AS missing,
            EXISTS (SELECT 1 FROM item_chunks c WHERE c.item_id = i.id AND c.embedding IS NULL) AS chunks_without_vector
       FROM items i
      WHERE i.status <> 'archived'
      ORDER BY i.created_at ASC`,
  );
  const missing = new Map(rows.map((r) => [r.id, r]));
  const ids = rows.filter((r) => !missingOnly || r.missing || r.chunks_without_vector).map((r) => r.id);
  for (let start = 0; start < ids.length; start += PAGE) {
    const pageIds = ids.slice(start, start + PAGE);
    const [items, privateIds] = await Promise.all([store.getItemsByIds(pageIds), store.privateItemIds(pageIds)]);
    for (const item of items) {
      scanned++;
      const isPrivate = privateIds.has(item.id);
      // En --missing-only, un #privado con IA externa nunca va a tener vector: no hay nada que completar.
      if (missingOnly && isPrivate && !ai.isLocal) continue;
      try {
        const attachments = await store.listAttachmentsByItem(item.id);
        const needsItemEmbedding = Boolean(missing.get(item.id)?.missing);
        if (dryRun) {
          const planned = buildItemChunks(item, attachments).length;
          if (needsItemEmbedding && (!isPrivate || ai.isLocal)) itemEmbeddings++;
          if (planned > 0) {
            indexed++;
            chunks += planned;
          }
          continue;
        }
        const r = await indexItemPaced({ store, ai, logger }, embedder, item, attachments, {
          isPrivate,
          withItemEmbedding: needsItemEmbedding,
          withChunks: true,
        });
        if (r.itemEmbedded) itemEmbeddings++;
        if (r.chunks > 0) {
          indexed++;
          chunks += r.chunks;
          chunkVectors += r.chunkVectors;
        }
      } catch (err) {
        failed++;
        logger.warn({ err, itemId: item.id }, 'No se pudo reindexar el ítem');
      }
    }
  }
  logger.info(
    { dryRun, missingOnly, scanned, itemEmbeddings, indexed, chunks, chunkVectors, failed, embedCalls: embedder.stats.calls },
    'Reindexado terminado',
  );
} catch (err) {
  logger.error({ err }, 'Error reindexando');
  process.exitCode = 1;
} finally {
  await recorder.flush();
  await budget?.flush();
  await pool.end();
}
