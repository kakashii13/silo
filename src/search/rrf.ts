import type { SearchHit } from '../domain.js';

export interface FusedHit {
  id: string;
  score: number;
  /** Posición (1-based) en cada ranking de origen, si apareció. */
  ranks: Record<string, number>;
}

/**
 * Reciprocal Rank Fusion: score(d) = Σ_r 1 / (k + rank_r(d)).
 * Ignora los puntajes crudos (incomparables entre full-text y coseno) y sólo usa posiciones.
 */
export function reciprocalRankFusion(
  rankings: Record<string, readonly SearchHit[]>,
  options: { k?: number; limit?: number } = {},
): FusedHit[] {
  const k = options.k ?? 60;
  const fused = new Map<string, FusedHit>();
  for (const [source, hits] of Object.entries(rankings)) {
    const seen = new Set<string>();
    hits.forEach((hit, idx) => {
      if (seen.has(hit.id)) return; // duplicados dentro del mismo ranking: cuenta el mejor
      seen.add(hit.id);
      const rank = idx + 1;
      const entry = fused.get(hit.id) ?? { id: hit.id, score: 0, ranks: {} };
      entry.score += 1 / (k + rank);
      entry.ranks[source] = rank;
      fused.set(hit.id, entry);
    });
  }
  const sorted = [...fused.values()].sort((a, b) => b.score - a.score || bestRank(a) - bestRank(b));
  return options.limit ? sorted.slice(0, options.limit) : sorted;
}

function bestRank(h: FusedHit): number {
  return Math.min(...Object.values(h.ranks));
}
