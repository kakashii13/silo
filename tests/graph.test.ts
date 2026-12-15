import { describe, expect, it } from 'vitest';
import type { Item, NewItem } from '../src/domain.js';
import { buildKnowledgeGraph, buildRelatedItems } from '../src/search/graph.js';
import { FakeStore } from './helpers/fakes.js';

const add = (store: FakeStore, over: Partial<NewItem> & { title: string }) =>
  store.insertItem({ scope: 'work', kind: 'note', status: 'open', ...over });

/** Vector unitario en 2D con el ángulo dado: cos(Δθ) = similitud coseno entre dos ítems. */
const dir = (deg: number) => [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];

const key = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

describe('buildRelatedItems', () => {
  it('combina manual > semántico > persona > tag > proyecto, deduplica y ordena', async () => {
    const store = new FakeStore();
    const project = await store.createProject({ scope: 'work', name: 'BPAY', slug: 'bpay', aliases: [] });
    const base = await add(store, { title: 'Base', people: ['Juan'], tags: ['bpay'], project_id: project.id });
    const manual = await add(store, { title: 'Manual', people: ['juan'] }); // también comparte persona
    const semantic = await add(store, { title: 'Semántico', tags: ['BPAY'] }); // también comparte tag
    const person = await add(store, { title: 'Persona', people: ['JUAN'], tags: ['bpay'] });
    const tag = await add(store, { title: 'Tag', tags: ['Bpay'], project_id: project.id });
    const proj = await add(store, { title: 'Proyecto', project_id: project.id });
    await add(store, { title: 'Nada que ver', people: ['Ana'], tags: ['otro'] });

    await store.addItemLink(manual.id, base.id, 'blocks', 'urgente');
    await store.setItemEmbedding(base.id, dir(0));
    await store.setItemEmbedding(semantic.id, dir(30)); // cos 30° ≈ 0.866
    await store.setItemEmbedding(manual.id, dir(10)); // semántico también, pero manual gana

    const related = await buildRelatedItems(store, base);
    expect(related.map((r) => [r.item.title, r.reason])).toEqual([
      ['Manual', 'manual'],
      ['Semántico', 'semantic'],
      ['Persona', 'shared_person'],
      ['Tag', 'shared_tag'],
      ['Proyecto', 'project'],
    ]);
    const [m, s, p, t, pr] = related;
    expect(m).toMatchObject({ score: 1, relation: 'blocks', note: 'urgente', direction: 'in' });
    expect(s).toMatchObject({ detail: '87% similar' });
    expect(s!.score).toBeCloseTo(0.866, 2);
    expect(p).toMatchObject({ score: 0.78, detail: '👤 JUAN' });
    expect(t).toMatchObject({ score: 0.7, detail: '#Bpay' });
    expect(pr).toMatchObject({ score: 0.55, detail: '🗂 BPAY' });
  });

  it('excluye archivados y al propio ítem, y respeta limit/minSimilarity', async () => {
    const store = new FakeStore();
    const base = await add(store, { title: 'Base', tags: ['x'] });
    const archived = await add(store, { title: 'Archivado', tags: ['x'], status: 'archived' });
    const linkedArchived = await add(store, { title: 'Vinculado archivado', status: 'archived' });
    const far = await add(store, { title: 'Lejano' });
    await store.addItemLink(base.id, linkedArchived.id);
    await store.setItemEmbedding(base.id, dir(0));
    await store.setItemEmbedding(archived.id, dir(1));
    await store.setItemEmbedding(far.id, dir(60)); // 0.5 < 0.68

    const related = await buildRelatedItems(store, base);
    expect(related).toEqual([]);

    const loose = await buildRelatedItems(store, base, { minSimilarity: 0.4 });
    expect(loose.map((r) => r.item.title)).toEqual(['Lejano']);

    for (let i = 0; i < 12; i++) await add(store, { title: `T${i}`, tags: ['x'] });
    expect(await buildRelatedItems(store, base)).toHaveLength(8);
    expect(await buildRelatedItems(store, base, { limit: 3 })).toHaveLength(3);
    expect((await buildRelatedItems(store, base)).some((r) => r.item.id === base.id)).toBe(false);
  });

  it('los vínculos manuales salientes llevan direction out', async () => {
    const store = new FakeStore();
    const a = await add(store, { title: 'A' });
    const b = await add(store, { title: 'B' });
    await store.addItemLink(a.id, b.id, 'part_of');
    const [r] = await buildRelatedItems(store, a);
    expect(r).toMatchObject({ reason: 'manual', relation: 'part_of', direction: 'out' });
  });
});

describe('FakeStore · vínculos (contrato del Store)', () => {
  it('related es simétrico: B→A reutiliza A→B; otros tipos son dirigidos; borrar en ambos sentidos', async () => {
    const store = new FakeStore();
    const a = await add(store, { title: 'A' });
    const b = await add(store, { title: 'B' });
    await store.addItemLink(a.id, b.id);
    const again = await store.addItemLink(b.id, a.id, 'related', 'nota');
    expect(again).toMatchObject({ source_id: a.id, target_id: b.id, note: 'nota' });
    expect(store.links).toHaveLength(1);
    await store.addItemLink(a.id, b.id, 'blocks');
    expect(store.links).toHaveLength(1);
    expect(store.links[0]!.relation).toBe('blocks');
    await expect(store.addItemLink(a.id, a.id)).rejects.toThrow(/consigo mismo/);
    await store.removeItemLink(b.id, a.id);
    expect(await store.listItemLinks(a.id)).toEqual([]);
  });
});

describe('buildKnowledgeGraph', () => {
  it('prioriza manual > semántico > persona > tag > proyecto por par y calcula degree', async () => {
    const store = new FakeStore();
    const project = await store.createProject({ scope: 'work', name: 'ACME', slug: 'acme', aliases: [] });
    const a = await add(store, { title: 'A', tags: ['t'], people: ['Ana'], project_id: project.id });
    const b = await add(store, { title: 'B', tags: ['T'], people: ['ana'], project_id: project.id });
    const c = await add(store, { title: 'C', tags: ['t'], project_id: project.id });
    const d = await add(store, { title: 'D', project_id: project.id });
    const e = await add(store, { title: 'E' });
    await store.setItemEmbedding(a.id, dir(0));
    await store.setItemEmbedding(c.id, dir(20)); // 0.94
    await store.setItemEmbedding(e.id, dir(90)); // ortogonal
    await store.addItemLink(b.id, a.id, 'derived_from', 'nota'); // manual pisa persona/tag/proyecto

    const g = await buildKnowledgeGraph(store);
    const byPair = new Map(g.edges.map((x) => [key(x.source, x.target), x]));
    expect(byPair.get(key(a.id, b.id))).toMatchObject({ kind: 'manual', weight: 1, relation: 'derived_from', label: 'nota', source: b.id });
    expect(byPair.get(key(a.id, c.id))).toMatchObject({ kind: 'semantic', label: '94%' });
    expect(byPair.get(key(b.id, c.id))).toMatchObject({ kind: 'tag', weight: 0.65, label: '#t' });
    // C–D sólo por proyecto (cadena de inserción: A-B, B-C, C-D)
    expect(byPair.get(key(c.id, d.id))).toMatchObject({ kind: 'project', weight: 0.45, label: 'ACME' });
    expect(byPair.has(key(a.id, d.id))).toBe(false); // cadena, no clique
    expect(byPair.has(key(a.id, e.id))).toBe(false);
    // Sin pares duplicados
    expect(byPair.size).toBe(g.edges.length);

    const deg = Object.fromEntries(g.nodes.map((n) => [n.title, n.degree]));
    expect(deg).toEqual({ A: 2, B: 2, C: 3, D: 1, E: 0 });
    expect(g.projects).toEqual([{ id: project.id, name: 'ACME', scope: 'work' }]);
  });

  it('persona compartida por > 8 nodos se encadena (≤ 2 vecinos), no clique N²', async () => {
    const store = new FakeStore();
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push((await add(store, { title: `N${i}`, people: ['Juan'] })).id);
    const g = await buildKnowledgeGraph(store);
    const person = g.edges.filter((e) => e.kind === 'person');
    // cadena de vecinos a distancia 1 y 2: (n-1) + (n-2)
    expect(person).toHaveLength(11 + 10);
    expect(Math.max(...g.nodes.map((n) => n.degree))).toBeLessThanOrEqual(4);
    expect(person[0]!.label).toBe('👤 Juan');

    const small = new FakeStore();
    for (let i = 0; i < 5; i++) await add(small, { title: `S${i}`, tags: ['x'] });
    expect((await buildKnowledgeGraph(small)).edges).toHaveLength(10); // clique C(5,2)
  });

  it('filtros: ámbito, proyecto, hechos y aristas sólo entre nodos devueltos', async () => {
    const store = new FakeStore();
    const p = await store.createProject({ scope: 'personal', name: 'Casa', slug: 'casa', aliases: [] });
    const w = await add(store, { title: 'Trabajo', tags: ['x'] });
    const h1 = await add(store, { title: 'Casa 1', scope: 'personal', tags: ['x'], project_id: p.id });
    const h2 = await add(store, { title: 'Casa 2', scope: 'personal', tags: ['x'], project_id: p.id, status: 'done' });
    await add(store, { title: 'Archivado', scope: 'personal', tags: ['x'], status: 'archived' });
    await store.addItemLink(w.id, h1.id);

    const all = await buildKnowledgeGraph(store);
    expect(all.nodes.map((n) => n.title).sort()).toEqual(['Casa 1', 'Trabajo']);

    const withDone = await buildKnowledgeGraph(store, { includeDone: true });
    expect(withDone.nodes.map((n) => n.title).sort()).toEqual(['Casa 1', 'Casa 2', 'Trabajo']);

    const personal = await buildKnowledgeGraph(store, { scope: 'personal', includeDone: true });
    expect(personal.nodes.map((n) => n.id).sort()).toEqual([h1.id, h2.id].sort());
    expect(personal.edges.every((e) => e.source !== w.id && e.target !== w.id)).toBe(true);
    expect(personal.projects.map((x) => x.name)).toEqual(['Casa']);

    const byProject = await buildKnowledgeGraph(store, { projectId: p.id });
    expect(byProject.nodes.map((n) => n.title)).toEqual(['Casa 1']);
    expect(byProject.edges).toEqual([]);

    const limited = await buildKnowledgeGraph(store, { includeDone: true, limit: 1 });
    expect(limited.nodes).toHaveLength(1);
  });

  it('pares semánticos: sólo con embedding, por encima del umbral y deduplicados', async () => {
    const store = new FakeStore();
    const items: Item[] = [];
    for (const deg of [0, 5, 10, 80]) {
      const it = await add(store, { title: `deg${deg}` });
      await store.setItemEmbedding(it.id, dir(deg));
      items.push(it);
    }
    await add(store, { title: 'sin embedding' });
    const pairs = await store.findTopSemanticPairs(items.map((i) => i.id), 0.72, 3);
    expect(pairs.every((p) => p.a < p.b && p.score >= 0.72)).toBe(true);
    expect(pairs).toHaveLength(3); // 0-5, 0-10, 5-10
    expect(await store.findTopSemanticPairs([items[0]!.id])).toEqual([]);
  });
});
