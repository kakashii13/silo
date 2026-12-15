import { describe, expect, it } from 'vitest';
import { createPacedEmbedder, estimateTokens } from '../src/ai/embed-paced.js';
import type { Project } from '../src/domain.js';
import {
  buildLookup,
  createNotionClient,
  emptyLookups,
  importNotion,
  mapPage,
  ProjectMatcher,
  redactSecrets,
  shouldImport,
  type MapContext,
  type NotionPage,
  type NotionProperty,
  type NotionReader,
} from '../src/import/notion.js';
import { blocksToMarkdown, type NotionBlock, type NotionRichText } from '../src/import/notion-markdown.js';
import { silentLogger } from '../src/logger.js';
import { FakeAi, FakeStore } from './helpers/fakes.js';

// ---------------------------------------------------------------- helpers de fixtures (datos ficticios)

const rt = (text: string, annotations: NotionRichText['annotations'] = {}, href: string | null = null): NotionRichText => ({
  type: 'text',
  plain_text: text,
  href,
  annotations,
  text: { content: text, link: href ? { url: href } : null },
});

let blockSeq = 0;
function block(type: string, value: Record<string, unknown> = {}, children?: NotionBlock[]): NotionBlock {
  blockSeq++;
  return { id: `b${blockSeq}`, type, has_children: Boolean(children?.length), [type]: value, ...(children ? { children } : {}) };
}
const para = (text: string, children?: NotionBlock[]) => block('paragraph', { rich_text: [rt(text)] }, children);

const P = {
  title: (t: string): NotionProperty => ({ type: 'title', title: [rt(t)] }),
  text: (t: string): NotionProperty => ({ type: 'rich_text', rich_text: t ? [rt(t)] : [] }),
  select: (name: string | null): NotionProperty => ({ type: 'select', select: name ? { name } : null }),
  status: (name: string): NotionProperty => ({ type: 'status', status: { name } }),
  multi: (...names: string[]): NotionProperty => ({ type: 'multi_select', multi_select: names.map((name) => ({ name })) }),
  check: (v: boolean): NotionProperty => ({ type: 'checkbox', checkbox: v }),
  rel: (...ids: string[]): NotionProperty => ({ type: 'relation', relation: ids.map((id) => ({ id })) }),
  date: (start: string | null): NotionProperty => ({ type: 'date', date: start ? { start, end: null } : null }),
  url: (u: string | null): NotionProperty => ({ type: 'url', url: u }),
};

function page(id: string, properties: Record<string, NotionProperty>, over: Partial<NotionPage> = {}): NotionPage {
  return {
    object: 'page',
    id,
    created_time: '2025-03-10T14:00:00.000Z',
    archived: false,
    in_trash: false,
    url: `https://www.notion.so/${id.replace(/-/g, '')}`,
    properties,
    ...over,
  };
}

function project(over: Partial<Project> & Pick<Project, 'name' | 'slug' | 'scope'>): Project {
  return { id: `proj-${over.slug}`, description: null, aliases: [], is_active: true, created_at: new Date('2025-01-01'), ...over };
}

const PROJECTS: Project[] = [
  project({ name: 'Proyecto Alfa', slug: 'alfa', scope: 'work', aliases: ['alpha'] }),
  project({ name: 'Universidad', slug: 'uni', scope: 'personal' }),
  project({ name: 'Cliente Beta', slug: 'cliente-beta', scope: 'work' }),
];

function ctx(over: Partial<MapContext> = {}): MapContext {
  const lookups = emptyLookups();
  lookups.projects = buildLookup([page('np-1', { Nombre: P.title('Alfa') }), page('np-2', { Nombre: P.title('Proyecto Desconocido') })]);
  lookups.areas = buildLookup([
    page('na-1', { Nombre: P.title('Universidad - Álgebra Lineal'), Tipo: P.select('Academico') }),
    page('na-2', { Nombre: P.title('Finanzas Personales'), Tipo: P.select('Personal') }),
    page('na-3', { Nombre: P.title('Operaciones'), Tipo: P.select('Empresa') }),
  ]);
  lookups.topics = buildLookup([page('nt-1', { Nombre: P.title('Machine Learning') })]);
  return { lookups, matcher: new ProjectMatcher(PROJECTS), defaultScope: 'personal', ...over };
}

// ---------------------------------------------------------------- Markdown

describe('blocksToMarkdown', () => {
  it('renderiza párrafos con anotaciones, encabezados y listas anidadas', () => {
    const md = blocksToMarkdown([
      block('heading_1', { rich_text: [rt('Título')] }),
      block('paragraph', {
        rich_text: [rt('Hola '), rt('mundo', { bold: true }), rt(' y '), rt('cursiva ', { italic: true }), rt('x', { code: true }), rt(' '), rt('viejo', { strikethrough: true }), rt(' '), rt('link', {}, 'https://example.com')],
      }),
      block('heading_2', { rich_text: [rt('Sub')] }),
      block('bulleted_list_item', { rich_text: [rt('uno')] }, [block('bulleted_list_item', { rich_text: [rt('uno.a')] })]),
      block('bulleted_list_item', { rich_text: [rt('dos')] }),
      block('numbered_list_item', { rich_text: [rt('primero')] }),
      block('numbered_list_item', { rich_text: [rt('segundo')] }),
      block('to_do', { rich_text: [rt('hecho')], checked: true }),
      block('to_do', { rich_text: [rt('pendiente')], checked: false }),
      block('heading_3', { rich_text: [rt('H3')] }),
    ]);
    expect(md).toContain('# Título');
    expect(md).toContain('Hola **mundo** y _cursiva_ `x` ~~viejo~~ [link](https://example.com)');
    expect(md).toContain('## Sub');
    expect(md).toContain('- uno\n  - uno.a\n- dos');
    expect(md).toContain('1. primero\n2. segundo');
    expect(md).toContain('- [x] hecho\n- [ ] pendiente');
    expect(md).toContain('### H3');
    expect(md).not.toMatch(/\n{3,}/);
  });

  it('renderiza code, quote, callout, toggle, divider y ecuaciones', () => {
    const md = blocksToMarkdown([
      block('code', { rich_text: [rt('const a = 1;')], language: 'typescript' }),
      block('quote', { rich_text: [rt('cita')] }),
      block('callout', { rich_text: [rt('ojo')], icon: { type: 'emoji', emoji: '💡' } }, [para('detalle')]),
      block('toggle', { rich_text: [rt('abrir')] }, [para('oculto')]),
      block('divider'),
      block('paragraph', { rich_text: [{ type: 'equation', plain_text: 'E=mc^2', equation: { expression: 'E=mc^2' } }] }),
    ]);
    expect(md).toContain('```typescript\nconst a = 1;\n```');
    expect(md).toContain('> cita');
    expect(md).toContain('> 💡 ojo\n>\n> detalle');
    expect(md).toContain('- abrir\n  oculto');
    expect(md).toContain('---');
    expect(md).toContain('$E=mc^2$');
  });

  it('arma tablas GFM escapando |', () => {
    const row = (...cells: string[]) => block('table_row', { cells: cells.map((c) => [rt(c)]) });
    const md = blocksToMarkdown([block('table', { table_width: 2, has_column_header: true }, [row('Col A', 'Col B'), row('a|b', 'c')])]);
    expect(md).toBe('| Col A | Col B |\n| --- | --- |\n| a\\|b | c |');
  });

  it('usa imágenes externas pero reemplaza archivos firmados de Notion por marcadores', () => {
    const md = blocksToMarkdown([
      block('image', { type: 'external', external: { url: 'https://img.example.com/a.png' }, caption: [rt('diagrama')] }),
      block('image', { type: 'file', file: { url: 'https://s3.example.com/signed?X-Amz-Signature=abc', expiry_time: '2025-01-01' }, caption: [rt('captura')] }),
      block('file', { type: 'file', file: { url: 'https://s3.example.com/doc.pdf?sig=1' }, name: 'informe.pdf', caption: [] }),
      block('bookmark', { url: 'https://example.org/post', caption: [] }),
      block('child_page', { title: 'Subnota' }),
      block('child_database', { title: 'Tabla interna' }),
    ]);
    expect(md).toContain('![diagrama](https://img.example.com/a.png)');
    expect(md).toContain('[Imagen en Notion: captura]');
    expect(md).toContain('[Archivo en Notion: informe.pdf]');
    expect(md).not.toContain('s3.example.com');
    expect(md).toContain('[https://example.org/post](https://example.org/post)');
    expect(md).toContain('[Subpágina en Notion: Subnota]');
    expect(md).toContain('[Base embebida en Notion: Tabla interna]');
  });

  it('respeta maxDepth y maxChars', () => {
    const deep = block('bulleted_list_item', { rich_text: [rt('n0')] }, [
      block('bulleted_list_item', { rich_text: [rt('n1')] }, [block('bulleted_list_item', { rich_text: [rt('n2')] })]),
    ]);
    expect(blocksToMarkdown([deep], { maxDepth: 2 })).toBe('- n0\n  - n1');
    const long = blocksToMarkdown([para('x'.repeat(500))], { maxChars: 200 });
    expect(long.length).toBeLessThanOrEqual(200);
  });
});

// ---------------------------------------------------------------- Filtros y mapeo

describe('shouldImport', () => {
  it('excluye archivados, completados y en papelera', () => {
    expect(shouldImport(page('t1', { Estado: P.status('Completado') }), 'tasks')).toBe(false);
    expect(shouldImport(page('t2', { Estado: P.status('En proceso') }), 'tasks')).toBe(true);
    expect(shouldImport(page('t3', { Archivo: P.check(true) }), 'notes')).toBe(false);
    expect(shouldImport(page('r1', { Estado: P.select('Archivado') }), 'resources')).toBe(false);
    expect(shouldImport(page('r2', { Estado: P.select('Completado') }), 'resources')).toBe(true);
    expect(shouldImport(page('n1', {}, { in_trash: true }), 'notes')).toBe(false);
    expect(shouldImport(page('n2', {}, { archived: true }), 'notes')).toBe(false);
  });
});

describe('mapPage', () => {
  it('recursos: lee "Descripcion " con espacio final, URL y kind por Tipo', () => {
    const m = mapPage(
      page('r-1', {
        Nombre: P.title('Guía de pgvector'),
        'Descripcion ': P.text('  Índices HNSW  '),
        URL: P.url('https://example.com/pgvector'),
        Tipo: P.select('Documentación'),
        Proyectos: P.rel('np-1'),
      }),
      'resources',
      ctx(),
      null,
    );
    expect(m.item.summary).toBe('Índices HNSW');
    expect(m.linkUrl).toBe('https://example.com/pgvector');
    expect(m.item.kind).toBe('doc');
    expect(m.item.project_id).toBe('proj-alfa');
    expect(m.item.scope).toBe('work');
    expect(m.item.tags).toContain('documentacion');
    expect(m.item.tags).not.toContain('notion');
    const nota = mapPage(page('r-2', { Nombre: P.title('x'), Tipo: P.select('Nota') }), 'resources', ctx(), null);
    expect(nota.item.kind).toBe('note');
  });

  it('notas: usa "Proyecto" singular y match por prefijo de área heredando scope del proyecto', () => {
    const viaProyecto = mapPage(page('n-1', { Nombre: P.title('Idea suelta'), Proyecto: P.rel('np-1') }), 'notes', ctx(), null);
    expect(viaProyecto.item.project_id).toBe('proj-alfa');

    const viaArea = mapPage(page('n-2', { Nombre: P.title('Matrices'), Areas: P.rel('na-1') }), 'notes', ctx(), null);
    expect(viaArea.item.project_id).toBe('proj-uni');
    expect(viaArea.item.scope).toBe('personal');
    expect(viaArea.item.tags).toContain('algebra-lineal');
    expect(viaArea.item.kind).toBe('note');
  });

  it('áreas sin proyecto: conservan el nombre como tag y definen el ámbito por Tipo', () => {
    const work = mapPage(page('t-1', { Nombre: P.title('Revisar stock'), Areas: P.rel('na-3') }), 'tasks', ctx(), null);
    expect(work.item.project_id).toBeNull();
    expect(work.item.scope).toBe('work');
    expect(work.item.tags).toContain('operaciones');
    const pers = mapPage(page('t-2', { Nombre: P.title('Pagar'), Areas: P.rel('na-2') }), 'tasks', ctx(), null);
    expect(pers.item.scope).toBe('personal');
    expect(pers.item.tags).toContain('finanzas-personales');
    const none = mapPage(page('t-3', { Nombre: P.title('x') }), 'tasks', ctx({ defaultScope: 'work' }), null);
    expect(none.item.scope).toBe('work');
  });

  it('personas: excluye "Yo" y usa Sector-persona como fallback de proyecto sin duplicarlo', () => {
    const m = mapPage(
      page('t-4', { Nombre: P.title('Llamar'), 'Sector-persona': P.multi('Yo', 'Cliente Beta', 'Ana') }),
      'tasks',
      ctx(),
      null,
    );
    expect(m.item.project_id).toBe('proj-cliente-beta');
    expect(m.item.scope).toBe('work');
    expect(m.item.people).toEqual(['Ana']);
  });

  it('tareas: kind, prioridad, tags con señal, próximo paso y sin recordatorios retroactivos', () => {
    const m = mapPage(
      page('t-5', {
        Nombre: P.title('¿Conviene migrar?'),
        Tipo: P.select('Pregunta'),
        Prioridad: P.select('Urgente'),
        Estado: P.status('Estancado'),
        Categoría: P.select('Infraestructura'),
        Favorito: P.check(true),
        Topics: P.rel('nt-1'),
        'Próximo paso': P.text('Medir latencia'),
        'Fecha de Vencimiento': P.date('2025-02-01'),
        Proyectos: P.rel('np-2'),
      }),
      'tasks',
      ctx(),
      null,
    );
    expect(m.item.kind).toBe('task');
    expect(m.item.priority).toBe('high');
    expect(m.item.status).toBe('open');
    expect(m.item.tags).toEqual(expect.arrayContaining(['pregunta', 'estancado', 'infraestructura', 'favorito', 'machine-learning', 'proyecto-desconocido']));
    expect(m.item.tags).not.toContain('notion');
    expect(m.item.summary).toBe('Próximo paso: Medir latencia');
    expect(m.item.body_md).toBe('Próximo paso: Medir latencia');
    expect(m.item.due_at?.toISOString()).toBe('2025-02-01T12:00:00.000Z');
    expect(m.item.remind_at).toBeNull();
    expect(m.item.created_at?.toISOString()).toBe('2025-03-10T14:00:00.000Z');

    const idea = mapPage(page('t-6', { Nombre: P.title('x'), Tipo: P.select('Idea'), Estado: P.status('Inbox'), Prioridad: P.select('Baja') }), 'tasks', ctx(), null);
    expect(idea.item.kind).toBe('idea');
    expect(idea.item.priority).toBe('low');
    expect(idea.item.tags).toEqual([]);
    const plain = mapPage(page('t-7', { Nombre: P.title('x'), Tipo: P.select('Tarea'), Prioridad: P.select('Media') }), 'tasks', ctx(), null);
    expect(plain.item.tags).not.toContain('tarea');
    expect(plain.item.priority).toBe('normal');
  });

  it('notas largas derivan el resumen del primer párrafo', () => {
    const body = `# Encabezado\n\n${'Primer párrafo útil. '.repeat(20)}\n\nOtro párrafo ${'x'.repeat(200)}`;
    const m = mapPage(page('n-3', { Nombre: P.title('Nota larga') }), 'notes', ctx(), body);
    expect(m.item.summary?.startsWith('Primer párrafo útil.')).toBe(true);
    expect(m.item.summary!.length).toBeLessThanOrEqual(220);
  });
});

describe('utilidades', () => {
  it('redacta tokens en mensajes de error', () => {
    const fake = 'ntn_' + 'A1b2C3d4E5f6G7h8I9j0';
    expect(redactSecrets(`falló con ${fake}`)).not.toContain(fake);
    expect(redactSecrets('Authorization: Bearer abc.def', 'abc.def')).not.toContain('abc.def');
  });

  it('estima tokens de forma conservadora', () => {
    expect(estimateTokens('a'.repeat(35))).toBe(10);
  });
});

// ---------------------------------------------------------------- Cliente HTTP (mock de fetch)

describe('createNotionClient', () => {
  it('pagina, reintenta 429 con Retry-After y sólo usa endpoints de lectura', async () => {
    const calls: Array<{ method: string; url: string }> = [];
    let first = true;
    const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
      calls.push({ method: init?.method ?? 'GET', url: String(url) });
      if (first) {
        first = false;
        return new Response('{}', { status: 429, headers: { 'retry-after': '1' } });
      }
      const body = init?.body ? (JSON.parse(String(init.body)) as { start_cursor?: string }) : {};
      if (String(url).includes('/databases/')) {
        return Response.json(
          body.start_cursor
            ? { results: [page('p2', {})], has_more: false, next_cursor: null }
            : { results: [page('p1', {})], has_more: true, next_cursor: 'c2' },
        );
      }
      return Response.json({ results: [], has_more: false, next_cursor: null });
    }) as typeof fetch;
    const sleeps: number[] = [];
    const client = createNotionClient({ token: 'test-token', fetch: fakeFetch, sleep: async (ms) => void sleeps.push(ms), paceMs: 0 });
    const pages = await client.queryDatabase('db1');
    expect(pages.map((p) => p.id)).toEqual(['p1', 'p2']);
    expect(sleeps).toContain(1000);
    await client.fetchBlockTree('p1');
    for (const c of calls) {
      expect(
        (c.method === 'POST' && /\/v1\/databases\/[^/]+\/query$/.test(c.url)) || (c.method === 'GET' && /\/v1\/blocks\/[^/]+\/children\?/.test(c.url)),
      ).toBe(true);
    }
  });
});

// ---------------------------------------------------------------- Embeddings con control de tasa

describe('createPacedEmbedder', () => {
  it('respeta el presupuesto de tokens por minuto y reintenta lotes vacíos una vez', async () => {
    let t = 0;
    const sleeps: number[] = [];
    const ai = new FakeAi();
    let failNext = true;
    const orig = ai.embedMany.bind(ai);
    ai.embedMany = async (texts: string[]) => {
      if (failNext) {
        failNext = false;
        return texts.map(() => null);
      }
      return orig(texts);
    };
    const embedder = createPacedEmbedder(ai, {
      tokensPerMinute: 1_000,
      batchSize: 8,
      minIntervalMs: 700,
      retryDelayMs: [25_000, 25_000],
      now: () => t,
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
    });
    const texts = Array.from({ length: 6 }, () => 'x'.repeat(1_400)); // 400 tokens c/u
    const out = await embedder.embedTexts(texts);
    expect(out.every((v) => v !== null)).toBe(true);
    expect(embedder.stats.retries).toBe(1);
    expect(sleeps).toContain(25_000);
    // Lotes de 2 textos (800 tokens) bajo un presupuesto de 1.000 por minuto → hay esperas largas.
    expect(sleeps.some((s) => s > 30_000)).toBe(true);
  });
});

// ---------------------------------------------------------------- Flujo completo con FakeStore

function fixtureNotion(): { reader: NotionReader; requests: string[] } {
  const requests: string[] = [];
  const dbs: Record<string, NotionPage[]> = {
    projects: [page('np-1', { Nombre: P.title('Alfa') })],
    areas: [page('na-1', { Nombre: P.title('Universidad - Álgebra'), Tipo: P.select('Academico') })],
    topics: [page('nt-1', { Nombre: P.title('Bases de datos') })],
    notes: [
      page('note-1', { Nombre: P.title('Nota A'), Proyecto: P.rel('np-1'), Recursos: P.rel('res-1'), Topics: P.rel('nt-1') }),
      page('note-2', { Nombre: P.title('Nota archivada'), Archivo: P.check(true) }),
    ],
    resources: [
      page('res-1', {
        Nombre: P.title('Recurso A'),
        'Descripcion ': P.text('desc'),
        URL: P.url('https://example.com/a'),
        Notas: P.rel('note-1'),
        Areas: P.rel('na-1'),
      }),
      page('res-2', { Nombre: P.title('Recurso archivado'), Estado: P.select('Archivado') }),
    ],
    tasks: [
      page('task-1', { Nombre: P.title('Tarea A'), Notas: P.rel('note-1', 'note-2', 'externa-1'), Proyectos: P.rel('np-1'), 'Fecha de Vencimiento': P.date('2020-01-01') }),
      page('task-2', { Nombre: P.title('Tarea hecha'), Estado: P.status('Completado'), Notas: P.rel('note-1') }),
    ],
  };
  const reader: NotionReader = {
    async queryDatabase(id) {
      requests.push(`query:${id}`);
      return structuredClone(dbs[id] ?? []);
    },
    async fetchBlockTree(id) {
      requests.push(`blocks:${id}`);
      return [para(`Contenido de ${id}`)];
    },
  };
  return { reader, requests };
}

const DBS = { tasks: 'tasks', resources: 'resources', notes: 'notes', projects: 'projects', areas: 'areas', topics: 'topics' };

async function seededStore(): Promise<FakeStore> {
  const store = new FakeStore();
  await store.createProject({ scope: 'work', name: 'Proyecto Alfa', slug: 'alfa', aliases: [] });
  await store.createProject({ scope: 'personal', name: 'Universidad', slug: 'universidad', aliases: [] });
  return store;
}

describe('importNotion', () => {
  it('--dry-run no escribe nada y no baja bloques', async () => {
    const store = await seededStore();
    const { reader, requests } = fixtureNotion();
    const report = await importNotion({ store, notion: reader, logger: silentLogger }, { databases: DBS, dryRun: true });
    expect(store.items.size).toBe(0);
    expect(store.captures.size).toBe(0);
    expect(store.links).toHaveLength(0);
    expect(requests.some((r) => r.startsWith('blocks:'))).toBe(false);
    expect(report.databases.notes).toMatchObject({ found: 2, excluded: 1, created: 1 });
    expect(report.databases.tasks).toMatchObject({ found: 2, excluded: 1, created: 1 });
    expect(report.links.created).toBe(2);
    expect(report.byProject['Proyecto Alfa']).toBe(2);
    expect(report.byProject.Universidad).toBe(1);
  });

  it('importa, vincula, vectoriza y es idempotente en la segunda corrida', async () => {
    const store = await seededStore();
    const ai = new FakeAi();
    const embedder = createPacedEmbedder(ai, { minIntervalMs: 0, sleep: async () => undefined });
    const { reader } = fixtureNotion();
    const first = await importNotion({ store, notion: reader, ai, embedder, logger: silentLogger }, { databases: DBS });

    expect(store.items.size).toBe(3);
    expect(first.errors).toEqual([]);
    const items = [...store.items.values()];
    const byTitle = (t: string) => items.find((i) => i.title === t)!;
    const res = byTitle('Recurso A');
    expect(res.kind).toBe('doc');
    expect(res.summary).toBe('desc');
    expect(res.created_at.toISOString()).toBe('2025-03-10T14:00:00.000Z');
    const resAtt = store.attachments.filter((a) => a.item_id === res.id);
    expect(resAtt).toEqual([expect.objectContaining({ kind: 'link', source_url: 'https://example.com/a' })]);
    expect(byTitle('Tarea A').due_at?.toISOString()).toBe('2020-01-01T12:00:00.000Z');
    expect(byTitle('Tarea A').remind_at).toBeNull();
    expect(byTitle('Nota A').body_md).toBe('Contenido de note-1');
    for (const i of items) expect(i.tags).not.toContain('notion');

    const cap = store.captures.get(res.capture_id!)!;
    expect(cap.source).toBe('notion');
    expect(cap.external_message_ids).toEqual(['notion:res-1']);
    expect(cap.status).toBe('processed');
    expect(cap.forwarded_meta.notion).toMatchObject({ page_id: 'res-1', database: 'resources' });

    // Vínculos: nota↔recurso (declarado en ambos lados, deduplicado) y tarea→nota; se ignora la relación externa.
    expect(store.links).toHaveLength(2);
    expect(first.links).toEqual({ created: 2, existing: 0, unresolved: 1 }); // note-2 está archivada
    expect(store.reminders).toHaveLength(0);
    expect(first.embeddings.items).toBe(3);
    expect(store.embeddings.size).toBe(3);

    const second = await importNotion({ store, notion: reader, ai, embedder, logger: silentLogger }, { databases: DBS, embed: false });
    expect(store.items.size).toBe(3);
    expect(store.captures.size).toBe(3);
    expect(store.links).toHaveLength(2);
    const created = Object.values(second.databases).reduce((a, r) => a + r.created, 0);
    const skipped = Object.values(second.databases).reduce((a, r) => a + r.skipped, 0);
    expect(created).toBe(0);
    expect(skipped).toBe(3);
    expect(second.links).toMatchObject({ created: 0, existing: 2 });
  });

  it('--limit acota las páginas por base', async () => {
    const store = await seededStore();
    const { reader } = fixtureNotion();
    const report = await importNotion({ store, notion: reader, logger: silentLogger }, { databases: { notes: 'notes' }, limit: 0, embed: false });
    expect(store.items.size).toBe(0);
    expect(report.databases.notes).toMatchObject({ eligible: 1, created: 0 });
  });
});
