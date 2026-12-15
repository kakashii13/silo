import type { Logger } from 'pino';
import type { Item, Store } from '../domain.js';
import { reciprocalRankFusion } from './rrf.js';

export interface Embedder {
  embed(text: string, purpose: 'document' | 'query'): Promise<number[] | null>;
}

export interface HybridSearchResult {
  items: Item[];
  mode: 'hybrid' | 'fulltext' | 'fallback' | 'empty';
}

/**
 * Búsqueda híbrida: full-text español (tsvector) + similitud coseno (pgvector), fusionadas con RRF.
 * Si no hay embeddings disponibles (proveedor caído, ítems sin vector), degrada a full-text;
 * si full-text no encuentra nada, intenta un ILIKE simple.
 */
export async function hybridSearch(
  deps: { store: Store; embedder: Embedder; logger: Logger },
  query: string,
  limit = 8,
): Promise<HybridSearchResult> {
  const q = query.trim();
  if (!q) return { items: [], mode: 'empty' };
  const candidates = Math.max(limit * 3, 20);

  const [fts, vec] = await Promise.all([
    deps.store.fullTextSearch(q, candidates).catch((err) => {
      deps.logger.warn({ err }, 'Falló la búsqueda full-text');
      return [];
    }),
    (async () => {
      try {
        const emb = await deps.embedder.embed(q, 'query');
        return emb ? await deps.store.vectorSearch(emb, candidates) : [];
      } catch (err) {
        deps.logger.warn({ err }, 'Búsqueda vectorial no disponible, degradando a full-text');
        return [];
      }
    })(),
  ]);

  let mode: HybridSearchResult['mode'] = vec.length > 0 ? 'hybrid' : 'fulltext';
  let fused = reciprocalRankFusion({ fts, vec }, { limit });
  if (fused.length === 0) {
    const fb = await deps.store.fallbackSearch(q, limit);
    fused = reciprocalRankFusion({ fb }, { limit });
    mode = fused.length ? 'fallback' : 'empty';
  }
  const items = await deps.store.getItemsByIds(fused.map((f) => f.id));
  return { items, mode };
}
