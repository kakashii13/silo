import { describe, expect, it, vi } from 'vitest';
import { buildAnswerPrompt } from '../src/ai/prompts.js';
import type { ClassifiedItem } from '../src/ai/schemas.js';
import { silentLogger } from '../src/logger.js';
import { indexItemChunks, processCapture, type PipelineDeps } from '../src/pipeline/process-capture.js';
import { hybridSearch } from '../src/search/hybrid.js';
import { FakeAi, FakeMessenger, FakeStore, makeItem } from './helpers/fakes.js';

const TZ = 'America/Argentina/Buenos_Aires';
const NOW = new Date('2026-12-15T13:00:00Z');

const longDoc = (topic: string, paragraphs = 25) =>
  Array.from(
    { length: paragraphs },
    (_, i) => `Sección ${i} sobre ${topic}. ${'Este párrafo describe detalles técnicos del contrato y sus cláusulas. '.repeat(4)}`,
  ).join('\n\n');

function classified(over: Partial<ClassifiedItem> = {}): ClassifiedItem {
  return {
    scope: 'work',
    kind: 'doc',
    title: 'Contrato de servicios ACME',
    summary: 'Contrato marco',
    body_md: 'Contrato marco con ACME',
    project_slug: null,
    tags: [],
    people: [],
    priority: 'normal',
    due_at: null,
    remind_at: null,
    missing_date_hint: false,
    confidence: 0.95,
    ...over,
  };
}

function setup() {
  const store = new FakeStore();
  const ai = new FakeAi();
  const files = new Map<string, Uint8Array>([['/data/uploads/c.pdf', new Uint8Array([1])]]);
  const deps: PipelineDeps = {
    store,
    ai,
    messenger: new FakeMessenger(),
    logger: silentLogger,
    config: { timezone: TZ, confidenceThreshold: 0.75, dataDir: '/data', linkFetchEnabled: true },
    readFile: vi.fn(async (p: string) => {
      const f = files.get(p.replace(/\\/g, '/'));
      if (!f) throw new Error(`no existe ${p}`);
      return f;
    }),
    fetchLink: vi.fn(async (url: string) => ({
      url,
      finalUrl: url,
      title: 'Artículo largo',
      siteName: 'Blog',
      excerpt: null,
      text: longDoc('arquitectura de microservicios', 15),
      contentType: 'text/html',
      truncated: false,
    })),
    extractPdf: vi.fn(async () => longDoc('penalidades por rescisión')),
    now: () => NOW,
  };
  return { store, ai, deps };
}

async function capture(store: FakeStore, text: string, extra: Parameters<FakeStore['createCapture']>[1], overrides = {}) {
  return store.createCapture(
    { source: 'telegram', external_message_ids: ['1'], raw_text: text, forwarded_meta: { chat_id: 42, status_message_id: 7, overrides } },
    extra,
  );
}

describe('processCapture → item_chunks', () => {
  it('genera chunks para PDF y link largos usando embedMany', async () => {
    const { store, ai, deps } = setup();
    ai.classification = { items: [classified()], attachment_extractions: [] };
    const cap = await capture(store, 'contrato https://blog.com/a', [
      { kind: 'pdf', storage_path: 'uploads/c.pdf', mime_type: 'application/pdf', original_filename: 'contrato.pdf' },
      { kind: 'link', source_url: 'https://blog.com/a' },
    ]);
    const { items } = await processCapture(deps, cap.id);
    const chunks = store.chunksOf(items[0]!.id);
    expect(chunks.length).toBeGreaterThan(3);
    expect(chunks.length).toBeLessThanOrEqual(40);
    expect(new Set(chunks.map((c) => c.source_label))).toEqual(new Set(['contrato.pdf', 'https://blog.com/a']));
    expect(chunks.map((c) => c.chunk_index)).toEqual(chunks.map((_, i) => i));
    expect(chunks.every((c) => c.embedding?.length === 768)).toBe(true);
    expect(ai.embedManyCalls).toHaveLength(1);
    const embedded = ai.embedManyCalls[0]!;
    expect(embedded).toHaveLength(chunks.length);
    // el texto vectorizado lleva título + fuente, pero en la DB queda el contenido limpio
    expect(embedded[0]!.startsWith('Contrato de servicios ACME (contrato.pdf)\n')).toBe(true);
    expect(chunks[0]!.content.startsWith('Contrato de servicios ACME')).toBe(false);
    expect(chunks.some((c) => c.content.includes('penalidades por rescisión'))).toBe(true);
  });

  it('sin embedMany, cae a embed uno por uno', async () => {
    const { store, ai, deps } = setup();
    (ai as { embedMany?: unknown }).embedMany = undefined;
    ai.classification = { items: [classified()], attachment_extractions: [] };
    const cap = await capture(store, 'contrato', [
      { kind: 'pdf', storage_path: 'uploads/c.pdf', mime_type: 'application/pdf', original_filename: 'contrato.pdf' },
    ]);
    const { items } = await processCapture(deps, cap.id);
    const chunks = store.chunksOf(items[0]!.id);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.embedding)).toBe(true);
    expect(ai.embedCalls.length).toBe(chunks.length + 1); // + embedding del ítem
  });

  it('si fallan los embeddings guarda los chunks igual, sin vector', async () => {
    const { store, ai, deps } = setup();
    ai.embedResult = new Error('cuota agotada');
    ai.classification = { items: [classified()], attachment_extractions: [] };
    const cap = await capture(store, 'contrato', [
      { kind: 'pdf', storage_path: 'uploads/c.pdf', mime_type: 'application/pdf', original_filename: 'contrato.pdf' },
    ]);
    const { items } = await processCapture(deps, cap.id);
    const chunks = store.chunksOf(items[0]!.id);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.embedding === null)).toBe(true);
    expect(store.captures.get(cap.id)?.status).toBe('processed');
  });

  it('#privado con IA externa: chunks sólo de texto, 0 llamadas externas', async () => {
    const { store, ai, deps } = setup();
    const cap = await capture(
      store,
      'mi contrato privado',
      [{ kind: 'pdf', storage_path: 'uploads/c.pdf', mime_type: 'application/pdf', original_filename: 'privado.pdf' }],
      { isPrivate: true },
    );
    const { items } = await processCapture(deps, cap.id);
    const chunks = store.chunksOf(items[0]!.id);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((c) => c.embedding === null)).toBe(true);
    expect(chunks.some((c) => c.source_label === 'privado.pdf')).toBe(true);
    expect(ai.classifyCalls).toHaveLength(0);
    expect(ai.embedCalls).toHaveLength(0);
    expect(ai.embedManyCalls).toHaveLength(0);
    expect(deps.fetchLink).not.toHaveBeenCalled();
  });

  it('#privado con proveedor local sí vectoriza los chunks', async () => {
    const { store, ai, deps } = setup();
    ai.isLocal = true;
    ai.provider = 'ollama';
    const cap = await capture(
      store,
      'mi contrato privado',
      [{ kind: 'pdf', storage_path: 'uploads/c.pdf', mime_type: 'application/pdf', original_filename: 'privado.pdf' }],
      { isPrivate: true },
    );
    const { items } = await processCapture(deps, cap.id);
    expect(store.chunksOf(items[0]!.id).every((c) => c.embedding?.length === 768)).toBe(true);
    expect(ai.embedManyCalls).toHaveLength(1);
  });

  it('capturas cortas no generan chunks', async () => {
    const { store, ai, deps } = setup();
    ai.classification = { items: [classified({ kind: 'task', title: 'Llamar a Juan' })], attachment_extractions: [] };
    const cap = await capture(store, 'llamar a Juan', []);
    const { items } = await processCapture(deps, cap.id);
    expect(store.chunksOf(items[0]!.id)).toHaveLength(0);
    expect(ai.embedManyCalls).toHaveLength(0);
  });

  it('indexItemChunks reemplaza los chunks al reindexar (p. ej. nota editada)', async () => {
    const { store, ai } = setup();
    const item = await store.insertItem({ scope: 'personal', kind: 'note', status: 'open', title: 'Diario', body_md: longDoc('viaje', 10) });
    const deps = { store, ai, logger: silentLogger };
    const first = await indexItemChunks(deps, item, [], false);
    expect(first).toBeGreaterThan(1);
    const n = await indexItemChunks(deps, { ...item, body_md: 'ahora es corta' }, [], false);
    expect(n).toBe(0);
    expect(store.chunksOf(item.id)).toHaveLength(0);
  });
});

describe('hybridSearch con chunks', () => {
  async function seed(store: FakeStore) {
    const doc = await store.insertItem({ scope: 'work', kind: 'doc', status: 'open', title: 'Contrato ACME' });
    const other = await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title: 'Otra nota' });
    await store.replaceItemChunks(doc.id, [
      { chunk_index: 0, source_label: 'contrato.pdf', content: 'Cláusula 1: objeto del contrato.' },
      { chunk_index: 1, source_label: 'contrato.pdf', content: 'Cláusula 9: penalidad del 15% por rescisión anticipada.' },
      { chunk_index: 2, source_label: 'contrato.pdf', content: 'Cláusula 12: jurisdicción en CABA.' },
    ]);
    const chunk = (i: number) => store.chunksOf(doc.id)[i]!;
    return { doc, other, chunk };
  }

  it('encuentra ítems cuyo match vive sólo en item_chunks (FTS) y devuelve excerpts', async () => {
    const store = new FakeStore();
    const { doc, chunk } = await seed(store);
    store.chunkFtsResults = [
      { chunk_id: chunk(1).id, item_id: doc.id, score: 0.9 },
      { chunk_id: chunk(2).id, item_id: doc.id, score: 0.5 },
      { chunk_id: chunk(0).id, item_id: doc.id, score: 0.1 },
    ];
    const ai = new FakeAi();
    ai.embedResult = null;
    const res = await hybridSearch({ store, embedder: ai, logger: silentLogger }, 'penalidad rescisión');
    expect(res.mode).toBe('fulltext');
    expect(res.items.map((i) => i.id)).toEqual([doc.id]);
    expect(res.excerpts?.[doc.id]).toEqual([chunk(1).content, chunk(2).content]); // máx 2 por ítem, en orden de relevancia
  });

  it('match sólo vectorial en chunks → modo híbrido', async () => {
    const store = new FakeStore();
    const { doc, other, chunk } = await seed(store);
    store.ftsResults = [{ id: other.id, score: 1 }];
    store.chunkVecResults = [{ chunk_id: chunk(1).id, item_id: doc.id, score: 0.88 }];
    const res = await hybridSearch({ store, embedder: new FakeAi(), logger: silentLogger }, '¿cuánto cuesta cancelar?');
    expect(res.mode).toBe('hybrid');
    expect(res.items.map((i) => i.id).sort()).toEqual([doc.id, other.id].sort());
    expect(res.excerpts).toEqual({ [doc.id]: [chunk(1).content] });
  });

  it('degrada limpio si falla el embedder (no consulta vectores de chunks)', async () => {
    const store = new FakeStore();
    const { doc, chunk } = await seed(store);
    store.chunkFtsResults = [{ chunk_id: chunk(0).id, item_id: doc.id, score: 1 }];
    store.chunkVecResults = [{ chunk_id: 'no-deberia-usarse', item_id: 'x', score: 1 }];
    const ai = new FakeAi();
    ai.embedResult = new Error('sin cuota');
    const res = await hybridSearch({ store, embedder: ai, logger: silentLogger }, 'objeto');
    expect(res.mode).toBe('fulltext');
    expect(res.items.map((i) => i.id)).toEqual([doc.id]);
    expect(res.excerpts).toEqual({ [doc.id]: [chunk(0).content] });
  });

  it('respaldo ILIKE sobre chunks cuando nada más matchea', async () => {
    const store = new FakeStore();
    const { doc, chunk } = await seed(store);
    store.chunkFallbackResults = [{ chunk_id: chunk(2).id, item_id: doc.id, score: 1 }];
    const ai = new FakeAi();
    ai.embedResult = null;
    const res = await hybridSearch({ store, embedder: ai, logger: silentLogger }, 'CABA');
    expect(res.mode).toBe('fallback');
    expect(res.items.map((i) => i.id)).toEqual([doc.id]);
    expect(res.excerpts).toEqual({ [doc.id]: [chunk(2).content] });
  });

  it('sin matches en chunks no incluye la propiedad excerpts', async () => {
    const store = new FakeStore();
    const { other } = await seed(store);
    store.ftsResults = [{ id: other.id, score: 1 }];
    const ai = new FakeAi();
    ai.embedResult = null;
    const res = await hybridSearch({ store, embedder: ai, logger: silentLogger }, 'otra');
    expect(res).not.toHaveProperty('excerpts');
  });
});

describe('buildAnswerPrompt con excerpts', () => {
  it('usa los fragmentos exactos en lugar del body truncado', () => {
    const item = makeItem({ title: 'Contrato ACME', body_md: 'CUERPO-LARGO '.repeat(200) });
    const { user } = buildAnswerPrompt(
      '¿penalidad?',
      [{ n: 1, item, excerpts: ['Cláusula 9: penalidad del 15%.', 'Cláusula 12: jurisdicción CABA.'] }],
      NOW,
      TZ,
    );
    expect(user).toContain('Fragmentos relevantes:\nCláusula 9: penalidad del 15%.\n---\nCláusula 12: jurisdicción CABA.');
    expect(user).not.toContain('CUERPO-LARGO');
  });

  it('acota los fragmentos a ~2800 caracteres por fuente', () => {
    const { user } = buildAnswerPrompt('x', [{ n: 1, item: makeItem(), excerpts: ['a'.repeat(2000), 'b'.repeat(2000)] }], NOW, TZ);
    expect(user.length).toBeLessThan(3300);
  });

  it('sin excerpts mantiene el comportamiento anterior (body_md)', () => {
    const { user } = buildAnswerPrompt('x', [{ n: 1, item: makeItem({ body_md: 'detalle del cuerpo' }) }], NOW, TZ);
    expect(user).toContain('detalle del cuerpo');
    expect(user).not.toContain('Fragmentos relevantes');
  });
});
