import { describe, expect, it } from 'vitest';
import { reciprocalRankFusion } from '../src/search/rrf.js';
import { hybridSearch } from '../src/search/hybrid.js';
import { silentLogger } from '../src/logger.js';
import { FakeAi, FakeStore } from './helpers/fakes.js';

describe('reciprocalRankFusion', () => {
  it('premia documentos presentes en ambos rankings', () => {
    const fused = reciprocalRankFusion({
      fts: [{ id: 'a', score: 9 }, { id: 'b', score: 5 }, { id: 'c', score: 1 }],
      vec: [{ id: 'c', score: 0.99 }, { id: 'b', score: 0.9 }, { id: 'd', score: 0.5 }],
    });
    // c: 1/63 + 1/61 ≈ 0.032266 · b: 2/62 ≈ 0.032258 · a: 1/61 · d: 1/63
    expect(fused.map((f) => f.id)).toEqual(['c', 'b', 'a', 'd']);
    expect(fused[0]!.ranks).toEqual({ fts: 3, vec: 1 });
    expect(fused[1]!.ranks).toEqual({ fts: 2, vec: 2 });
  });

  it('calcula el puntaje con k=60 por defecto', () => {
    const [top] = reciprocalRankFusion({ x: [{ id: 'a', score: 0 }], y: [{ id: 'a', score: 0 }] });
    expect(top!.score).toBeCloseTo(2 / 61, 10);
  });

  it('ignora la escala de puntajes crudos y respeta limit', () => {
    const fused = reciprocalRankFusion({ fts: [{ id: 'a', score: 1000 }], vec: [{ id: 'b', score: 0.0001 }] }, { limit: 1 });
    expect(fused).toHaveLength(1);
  });

  it('deduplica dentro de un mismo ranking', () => {
    const fused = reciprocalRankFusion({ fts: [{ id: 'a', score: 1 }, { id: 'a', score: 1 }] });
    expect(fused[0]!.score).toBeCloseTo(1 / 61, 10);
  });

  it('rankings vacíos → vacío', () => {
    expect(reciprocalRankFusion({ fts: [], vec: [] })).toEqual([]);
  });
});

describe('hybridSearch', () => {
  async function seed(store: FakeStore, titles: string[]) {
    const ids: string[] = [];
    for (const title of titles) ids.push((await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title })).id);
    return ids;
  }

  it('fusiona full-text y vector cuando hay embeddings', async () => {
    const store = new FakeStore();
    const [a, b, c] = await seed(store, ['A', 'B', 'C']);
    store.ftsResults = [{ id: a!, score: 1 }, { id: b!, score: 0.5 }];
    store.vecResults = [{ id: b!, score: 0.9 }, { id: c!, score: 0.8 }];
    const res = await hybridSearch({ store, embedder: new FakeAi(), logger: silentLogger }, 'consulta');
    expect(res.mode).toBe('hybrid');
    expect(res.items.map((i) => i.title)).toEqual(['B', 'A', 'C']);
  });

  it('degrada a full-text si el embedding falla', async () => {
    const store = new FakeStore();
    const [a] = await seed(store, ['A']);
    store.ftsResults = [{ id: a!, score: 1 }];
    store.vecResults = [{ id: 'no-deberia-usarse', score: 1 }];
    const ai = new FakeAi();
    ai.embedResult = new Error('sin cuota');
    const res = await hybridSearch({ store, embedder: ai, logger: silentLogger }, 'consulta');
    expect(res.mode).toBe('fulltext');
    expect(res.items.map((i) => i.title)).toEqual(['A']);
  });

  it('degrada a full-text si no hay embedding disponible (null)', async () => {
    const store = new FakeStore();
    const [a] = await seed(store, ['A']);
    store.ftsResults = [{ id: a!, score: 1 }];
    const ai = new FakeAi();
    ai.embedResult = null;
    expect((await hybridSearch({ store, embedder: ai, logger: silentLogger }, 'x')).mode).toBe('fulltext');
  });

  it('usa ILIKE de respaldo si nada matchea', async () => {
    const store = new FakeStore();
    const [a] = await seed(store, ['A']);
    store.fallbackResults = [{ id: a!, score: 1 }];
    const ai = new FakeAi();
    ai.embedResult = null;
    const res = await hybridSearch({ store, embedder: ai, logger: silentLogger }, 'x');
    expect(res.mode).toBe('fallback');
    expect(res.items).toHaveLength(1);
  });

  it('consulta vacía no busca', async () => {
    const res = await hybridSearch({ store: new FakeStore(), embedder: new FakeAi(), logger: silentLogger }, '   ');
    expect(res).toEqual({ items: [], mode: 'empty' });
  });
});
