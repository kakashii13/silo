import type { Logger } from 'pino';
import type { ChunkSearchHit, Item, SearchHit, Store } from '../domain.js';
import { reciprocalRankFusion } from './rrf.js';

export interface Embedder {
  embed(text: string, purpose: 'document' | 'query'): Promise<number[] | null>;
}

export interface HybridSearchResult {
  items: Item[];
  mode: 'hybrid' | 'fulltext' | 'fallback' | 'empty';
  /** Fragmentos de chunks más relevantes por itemId (presente sólo si hubo matches en item_chunks). */
  excerpts?: Record<string, string[]>;
}

const MAX_EXCERPTS_PER_ITEM = 2;

/** Ranking de chunks → ranking de ítems (cada ítem queda en la posición de su mejor chunk). */
function chunksToItemHits(hits: readonly ChunkSearchHit[]): SearchHit[] {
  const seen = new Set<string>();
  const out: SearchHit[] = [];
  for (const h of hits) {
    if (seen.has(h.item_id)) continue;
    seen.add(h.item_id);
    out.push({ id: h.item_id, score: h.score });
  }
  return out;
}

function chunkIds(hits: readonly ChunkSearchHit[]): SearchHit[] {
  return hits.map((h) => ({ id: h.chunk_id, score: h.score }));
}

/**
 * Búsqueda híbrida: full-text español (tsvector) + similitud coseno (pgvector) sobre ítems Y sobre
 * sus chunks (PDFs, links, notas largas), fusionadas con RRF. Si no hay embeddings disponibles
 * degrada a full-text; si full-text no encuentra nada, intenta un ILIKE simple.
 */
export async function hybridSearch(
  deps: { store: Store; embedder: Embedder; logger: Logger },
  query: string,
  limit = 8,
  scope?: 'personal' | 'work',
): Promise<HybridSearchResult> {
  const q = query.trim();
  if (!q) return { items: [], mode: 'empty' };
  const candidates = Math.max(limit * 3, 20);
  const { store, logger } = deps;

  const [fts, chunkFts, vectors] = await Promise.all([
    store.fullTextSearch(q, candidates, scope).catch((err) => {
      logger.warn({ err }, 'Falló la búsqueda full-text');
      return [] as SearchHit[];
    }),
    store.fullTextSearchChunks(q, candidates, scope).catch((err) => {
      logger.warn({ err }, 'Falló la búsqueda full-text en chunks');
      return [] as ChunkSearchHit[];
    }),
    (async (): Promise<{ vec: SearchHit[]; chunkVec: ChunkSearchHit[] }> => {
      let emb: number[] | null;
      try {
        emb = await deps.embedder.embed(q, 'query');
      } catch (err) {
        logger.warn({ err }, 'Búsqueda vectorial no disponible, degradando a full-text');
        return { vec: [], chunkVec: [] };
      }
      if (!emb) return { vec: [], chunkVec: [] };
      const [vec, chunkVec] = await Promise.all([
        store.vectorSearch(emb, candidates, scope).catch((err) => {
          logger.warn({ err }, 'Falló la búsqueda vectorial');
          return [] as SearchHit[];
        }),
        store.vectorSearchChunks(emb, candidates, scope).catch((err) => {
          logger.warn({ err }, 'Falló la búsqueda vectorial en chunks');
          return [] as ChunkSearchHit[];
        }),
      ]);
      return { vec, chunkVec };
    })(),
  ]);
  const { vec, chunkVec } = vectors;

  let mode: HybridSearchResult['mode'] = vec.length > 0 || chunkVec.length > 0 ? 'hybrid' : 'fulltext';
  let fused = reciprocalRankFusion(
    { fts, vec, chunkFts: chunksToItemHits(chunkFts), chunkVec: chunksToItemHits(chunkVec) },
    { limit },
  );
  let chunkRanking = reciprocalRankFusion({ chunkFts: chunkIds(chunkFts), chunkVec: chunkIds(chunkVec) });
  let chunkHits: ChunkSearchHit[] = [...chunkFts, ...chunkVec];

  if (fused.length === 0) {
    const [fb, fbChunks] = await Promise.all([
      store.fallbackSearch(q, limit, scope).catch((err) => {
        logger.warn({ err }, 'Falló la búsqueda de respaldo');
        return [] as SearchHit[];
      }),
      store.fallbackSearchChunks(q, candidates, scope).catch((err) => {
        logger.warn({ err }, 'Falló la búsqueda de respaldo en chunks');
        return [] as ChunkSearchHit[];
      }),
    ]);
    fused = reciprocalRankFusion({ fb, fbChunks: chunksToItemHits(fbChunks) }, { limit });
    chunkRanking = reciprocalRankFusion({ fbChunks: chunkIds(fbChunks) });
    chunkHits = fbChunks;
    mode = fused.length ? 'fallback' : 'empty';
  }

  const items = (await store.getItemsByIds(fused.map((f) => f.id))).filter(i => !scope || i.scope === scope);
  const result: HybridSearchResult = { items, mode };

  if (chunkRanking.length > 0 && items.length > 0) {
    const itemOfChunk = new Map(chunkHits.map((h) => [h.chunk_id, h.item_id]));
    const wanted = new Set(items.map((i) => i.id));
    const perItem = new Map<string, number>();
    const selected: string[] = [];
    for (const { id } of chunkRanking) {
      const itemId = itemOfChunk.get(id);
      if (!itemId || !wanted.has(itemId)) continue;
      const n = perItem.get(itemId) ?? 0;
      if (n >= MAX_EXCERPTS_PER_ITEM) continue;
      perItem.set(itemId, n + 1);
      selected.push(id);
    }
    if (selected.length > 0) {
      try {
        const chunks = await store.getChunksByIds(selected);
        const excerpts: Record<string, string[]> = {};
        for (const ch of chunks) {
          if (wanted.has(ch.item_id)) (excerpts[ch.item_id] ??= []).push(ch.content);
        }
        if (Object.keys(excerpts).length > 0) result.excerpts = excerpts;
      } catch (err) {
        logger.warn({ err }, 'No se pudieron leer los fragmentos de chunks');
      }
    }
  }
  return result;
}
