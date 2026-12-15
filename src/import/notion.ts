// Importador selectivo Notion → Silo.
// - 100 % solo lectura sobre Notion: únicamente `POST /databases/{id}/query` y `GET /blocks/{id}/children`.
// - Idempotente: cada página se registra como captura `source = 'notion'` con id externo `notion:<page_id>`;
//   si ya existe un ítem para esa página, se omite.
// - Tres pasadas: (1) ítems, (2) vínculos `item_links` entre páginas importadas, (3) embeddings + chunks.
// Todo el mapeo (filtros, proyecto, ámbito, tipo, tags, personas...) son funciones puras testeables.
import type { PacedEmbedder } from '../ai/embed-paced.js';
import { indexItemPaced } from '../ai/embed-paced.js';
import type { AiService } from '../ai/service.js';
import type { Item, Kind, NewAttachment, NewItem, Priority, Project, Scope, Store } from '../domain.js';
import type { Logger } from '../logger.js';
import { blocksToMarkdown, plainText, type NotionBlock, type NotionRichText } from './notion-markdown.js';

// ============================================================================ Tipos de la API

export type NotionProperty = {
  id?: string;
  type: string;
  title?: NotionRichText[];
  rich_text?: NotionRichText[];
  select?: { name?: string } | null;
  status?: { name?: string } | null;
  multi_select?: Array<{ name?: string }>;
  checkbox?: boolean;
  relation?: Array<{ id: string }>;
  date?: { start?: string | null; end?: string | null } | null;
  url?: string | null;
  number?: number | null;
  created_time?: string;
  formula?: { type?: string; string?: string | null; number?: number | null; boolean?: boolean | null; date?: { start?: string | null } | null };
  [key: string]: unknown;
};

export type NotionPage = {
  object?: string;
  id: string;
  created_time: string;
  last_edited_time?: string;
  archived?: boolean;
  in_trash?: boolean;
  url?: string | null;
  properties: Record<string, NotionProperty>;
};

/** Contrato mínimo (solo lectura) del cliente de Notion: fácil de mockear en tests. */
export interface NotionReader {
  queryDatabase(databaseId: string): Promise<NotionPage[]>;
  fetchBlockTree(blockId: string, maxDepth?: number): Promise<NotionBlock[]>;
}

// ============================================================================ Cliente HTTP

export const NOTION_API = 'https://api.notion.com/v1';
export const NOTION_VERSION = '2022-06-28';

export class NotionApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
    readonly code: string | null,
  ) {
    super(message);
    this.name = 'NotionApiError';
  }
}

export type NotionClientOptions = {
  token: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Pausa mínima entre requests (Notion admite ~3 req/s). */
  paceMs?: number;
  timeoutMs?: number;
  maxRetries?: number;
  logger?: Logger;
};

const TOKEN_LIKE_RE = /\b(secret_|ntn_)[A-Za-z0-9]{10,}/g;

/** Quita tokens (el propio y cualquier cosa con forma de token de Notion) de un texto. */
export function redactSecrets(text: string, token?: string): string {
  let out = text;
  if (token && token.length >= 6) out = out.split(token).join('[redactado]');
  return out.replace(TOKEN_LIKE_RE, '[redactado]').replace(/(authorization["':\s]+)(bearer\s+)?[^\s"',}]+/gi, '$1[redactado]');
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function createNotionClient(opts: NotionClientOptions): NotionReader {
  const doFetch = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const paceMs = opts.paceMs ?? 340;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const maxRetries = opts.maxRetries ?? 3;
  let lastAt = 0;

  async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      const wait = lastAt + paceMs - Date.now();
      if (wait > 0) await sleep(wait);
      lastAt = Date.now();
      let res: Response;
      try {
        res = await doFetch(`${NOTION_API}${path}`, {
          method,
          headers: {
            Authorization: `Bearer ${opts.token}`,
            'Notion-Version': NOTION_VERSION,
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const msg = redactSecrets(err instanceof Error ? err.message : String(err), opts.token);
        if (attempt < maxRetries) {
          opts.logger?.warn({ path, attempt: attempt + 1, error: msg }, 'Error de red con Notion: reintentando');
          await sleep(1_000 * 2 ** attempt);
          continue;
        }
        throw new NotionApiError(`Error de red con Notion (${method} ${path}): ${msg}`, null, null);
      }
      if (res.ok) return (await res.json()) as T;
      const retriable = res.status === 429 || res.status >= 500;
      if (retriable && attempt < maxRetries) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const delay = res.status === 429 && Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1_000 : 1_000 * 2 ** attempt;
        opts.logger?.warn({ path, status: res.status, attempt: attempt + 1, delayMs: delay }, 'Notion respondió con error transitorio: reintentando');
        await res.body?.cancel().catch(() => undefined);
        await sleep(delay);
        continue;
      }
      let code: string | null = null;
      let message = res.statusText;
      try {
        const j = (await res.json()) as { code?: string; message?: string };
        code = j.code ?? null;
        message = j.message ?? message;
      } catch {
        /* cuerpo no JSON */
      }
      throw new NotionApiError(`Notion ${res.status} en ${method} ${path}: ${redactSecrets(message, opts.token)}`, res.status, code);
    }
  }

  async function listChildren(blockId: string): Promise<NotionBlock[]> {
    const out: NotionBlock[] = [];
    let cursor: string | null = null;
    do {
      const qs = new URLSearchParams({ page_size: '100' });
      if (cursor) qs.set('start_cursor', cursor);
      const page: { results: NotionBlock[]; has_more: boolean; next_cursor: string | null } = await request(
        'GET',
        `/blocks/${encodeURIComponent(blockId)}/children?${qs.toString()}`,
      );
      out.push(...page.results);
      cursor = page.has_more ? page.next_cursor : null;
    } while (cursor);
    return out;
  }

  async function tree(blockId: string, maxDepth: number, depth: number): Promise<NotionBlock[]> {
    const blocks = await listChildren(blockId);
    if (depth + 1 >= maxDepth) return blocks;
    for (const b of blocks) {
      if (b.has_children && b.type !== 'child_page' && b.type !== 'child_database') {
        b.children = await tree(b.id, maxDepth, depth + 1);
      }
    }
    return blocks;
  }

  return {
    async queryDatabase(databaseId) {
      const out: NotionPage[] = [];
      let cursor: string | null = null;
      do {
        const page: { results: NotionPage[]; has_more: boolean; next_cursor: string | null } = await request(
          'POST',
          `/databases/${encodeURIComponent(databaseId)}/query`,
          { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) },
        );
        out.push(...page.results.filter((r) => (r.object ?? 'page') === 'page'));
        cursor = page.has_more ? page.next_cursor : null;
      } while (cursor);
      return out;
    },
    async fetchBlockTree(blockId, maxDepth = 4) {
      return tree(blockId, Math.max(1, maxDepth), 0);
    },
  };
}

// ============================================================================ Propiedades

/** Minúsculas, sin acentos, espacios colapsados y recortado. */
export function normalizeText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Tag normalizado: minúsculas, sin acentos, con guiones. */
export function toTag(s: string): string {
  return normalizeText(s)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function normalizeId(id: string): string {
  return id.replace(/-/g, '').toLowerCase();
}

/** Busca una propiedad por nombre, sin importar mayúsculas, acentos ni espacios sobrantes. */
export function findProp(page: NotionPage, ...names: string[]): NotionProperty | undefined {
  const wanted = new Set(names.map(normalizeText));
  for (const [key, prop] of Object.entries(page.properties ?? {})) {
    if (wanted.has(normalizeText(key))) return prop;
  }
  return undefined;
}

export function propText(prop: NotionProperty | undefined): string {
  if (!prop) return '';
  switch (prop.type) {
    case 'title':
      return plainText(prop.title).trim();
    case 'rich_text':
      return plainText(prop.rich_text).trim();
    case 'select':
      return prop.select?.name?.trim() ?? '';
    case 'status':
      return prop.status?.name?.trim() ?? '';
    case 'multi_select':
      return (prop.multi_select ?? []).map((o) => o.name ?? '').filter(Boolean).join(', ');
    case 'url':
      return prop.url?.trim() ?? '';
    case 'number':
      return prop.number == null ? '' : String(prop.number);
    case 'date':
      return prop.date?.start ?? '';
    case 'created_time':
      return prop.created_time ?? '';
    case 'formula': {
      const f = prop.formula;
      if (!f) return '';
      if (f.type === 'string') return f.string ?? '';
      if (f.type === 'number') return f.number == null ? '' : String(f.number);
      if (f.type === 'boolean') return f.boolean == null ? '' : String(f.boolean);
      if (f.type === 'date') return f.date?.start ?? '';
      return '';
    }
    default:
      return '';
  }
}

/** Valores de una propiedad multi-valor (multi_select, select, status o texto separado por comas). */
export function propValues(prop: NotionProperty | undefined): string[] {
  if (!prop) return [];
  if (prop.type === 'multi_select') return (prop.multi_select ?? []).map((o) => o.name?.trim() ?? '').filter(Boolean);
  if (prop.type === 'rich_text' || prop.type === 'title') {
    return propText(prop)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  const t = propText(prop);
  return t ? [t] : [];
}

export function propCheckbox(prop: NotionProperty | undefined): boolean {
  if (!prop) return false;
  if (prop.type === 'checkbox') return prop.checkbox === true;
  if (prop.type === 'formula') return prop.formula?.boolean === true;
  return false;
}

export function propRelationIds(prop: NotionProperty | undefined): string[] {
  if (!prop || prop.type !== 'relation') return [];
  return (prop.relation ?? []).map((r) => r.id);
}

export function pageTitle(page: NotionPage): string {
  for (const prop of Object.values(page.properties ?? {})) {
    if (prop.type === 'title') return plainText(prop.title).replace(/\s+/g, ' ').trim();
  }
  return '';
}

/** Fecha ISO de Notion → Date. Las fechas sin hora se fijan al mediodía UTC (mismo día en América). */
export function parseNotionDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T12:00:00.000Z` : value;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

// ============================================================================ Filtros

export type NotionDatabaseKind = 'tasks' | 'resources' | 'notes';

/** Decide si la página se importa (activa, no archivada ni completada). */
export function shouldImport(page: NotionPage, db: NotionDatabaseKind): boolean {
  if (page.archived || page.in_trash) return false;
  if (propCheckbox(findProp(page, 'Archivo'))) return false;
  const estado = normalizeText(propText(findProp(page, 'Estado')));
  if (db === 'tasks' && estado === 'completado') return false;
  if (db === 'resources' && estado === 'archivado') return false;
  return true;
}

// ============================================================================ Proyectos

export type LookupEntry = { title: string; tipo: string };
export type LookupMap = Map<string, LookupEntry>;

export type Lookups = { projects: LookupMap; areas: LookupMap; topics: LookupMap };

export function emptyLookups(): Lookups {
  return { projects: new Map(), areas: new Map(), topics: new Map() };
}

export function buildLookup(pages: ReadonlyArray<NotionPage>): LookupMap {
  const map: LookupMap = new Map();
  for (const p of pages) {
    map.set(normalizeId(p.id), { title: pageTitle(p), tipo: propText(findProp(p, 'Tipo')) });
  }
  return map;
}

export type ProjectMatch = { project: Project; suffixTag: string | null };

export class ProjectMatcher {
  private readonly keys = new Map<string, Project>();

  constructor(projects: ReadonlyArray<Project>) {
    for (const p of projects) {
      for (const k of [p.slug, p.name, ...p.aliases]) {
        for (const key of [normalizeText(k), toTag(k)]) {
          if (key && !this.keys.has(key)) this.keys.set(key, p);
        }
      }
    }
  }

  exact(title: string): Project | null {
    return this.keys.get(normalizeText(title)) ?? this.keys.get(toTag(title)) ?? null;
  }

  /** (a) match exacto por slug/nombre/alias; (b) prefijo antes de " - " o ":" (+ sufijo como tag). */
  match(title: string): ProjectMatch | null {
    const t = title.trim();
    if (!t) return null;
    const direct = this.exact(t);
    if (direct) return { project: direct, suffixTag: null };
    const m = /^(.+?)\s+-\s+(.+)$|^(.+?):\s*(.+)$/.exec(t);
    if (!m) return null;
    const prefix = (m[1] ?? m[3] ?? '').trim();
    const suffix = (m[2] ?? m[4] ?? '').trim();
    const project = prefix ? this.exact(prefix) : null;
    if (!project) return null;
    const suffixTag = suffix ? toTag(suffix) : '';
    return { project, suffixTag: suffixTag || null };
  }
}

// ============================================================================ Mapeo

export type MapContext = {
  lookups: Lookups;
  matcher: ProjectMatcher;
  defaultScope: Scope;
};

export type MappedPage = {
  pageId: string;
  database: NotionDatabaseKind;
  url: string | null;
  item: NewItem;
  linkUrl: string | null;
  project: Project | null;
};

const ESTADO_TAGS = new Set(['estancado', 'en-proceso', 'testing', 'fijo', 'en-curso', 'leido', 'visto']);
const TIPO_TAGS = new Set(['pregunta', 'rutina', 'libro', 'articulo', 'curso', 'video', 'documentacion', 'nota-reflexion', 'nota-libro']);
const MAX_TAGS = 10;
const SUMMARY_MAX = 220;
const NOTE_SUMMARY_MIN_BODY = 300;

export function mapPriority(value: string): Priority {
  const v = normalizeText(value);
  if (v === 'urgente' || v === 'alta' || v === 'alto') return 'high';
  if (v === 'baja' || v === 'bajo') return 'low';
  return 'normal';
}

export function mapKind(db: NotionDatabaseKind, tipo: string): Kind {
  const t = normalizeText(tipo);
  if (db === 'tasks') return t === 'idea' ? 'idea' : 'task';
  if (db === 'resources') return t === 'nota' ? 'note' : 'doc';
  return 'note';
}

function areaScope(tipo: string): Scope | null {
  const t = normalizeText(tipo);
  if (t === 'empresa') return 'work';
  if (t === 'personal' || t === 'academico') return 'personal';
  return null;
}

/** Primer párrafo "de texto" (no encabezado, no tabla, no código) para usar como resumen. */
export function firstParagraph(md: string, max = SUMMARY_MAX): string | null {
  for (const raw of md.split(/\n{2,}/)) {
    const p = raw.trim();
    if (!p || /^(#{1,6}\s|```|\||---$|!\[|\[(Imagen|Archivo|Subpágina|Base embebida) en Notion)/.test(p)) continue;
    const clean = p
      .split('\n')
      .map((l) => l.replace(/^\s*(?:[-*]\s+(?:\[[ x]\]\s+)?|\d+\.\s+|>\s?)/, '').trim())
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean) continue;
    return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
  }
  return null;
}

function addTag(tags: string[], value: string | null | undefined): void {
  if (!value) return;
  const t = toTag(value);
  if (t && t !== 'notion' && !tags.includes(t)) tags.push(t);
}

/** Mapea una página de Notion a un ítem de Silo (función pura). `bodyMd` es el contenido ya convertido. */
export function mapPage(page: NotionPage, db: NotionDatabaseKind, ctx: MapContext, bodyMd: string | null): MappedPage {
  const tags: string[] = [];
  let project: Project | null = null;
  let scopeFromArea: Scope | null = null;

  const resolveTitles = (titles: string[], isArea: boolean, tipos: string[]) => {
    titles.forEach((title, i) => {
      if (!title) return;
      const m = ctx.matcher.match(title);
      if (m) {
        if (!project) project = m.project;
        if (m.suffixTag) addTag(tags, m.suffixTag);
      } else {
        // Sin proyecto equivalente en Silo: el nombre se conserva como tag.
        addTag(tags, title);
      }
      if (isArea && !scopeFromArea) scopeFromArea = areaScope(tipos[i] ?? '');
    });
  };

  const projIds = propRelationIds(findProp(page, 'Proyectos', 'Proyecto'));
  const areaIds = propRelationIds(findProp(page, 'Areas', 'Area'));
  const projEntries = projIds.map((id) => ctx.lookups.projects.get(normalizeId(id))).filter((e): e is LookupEntry => Boolean(e));
  const areaEntries = areaIds.map((id) => ctx.lookups.areas.get(normalizeId(id))).filter((e): e is LookupEntry => Boolean(e));
  resolveTitles(
    projEntries.map((e) => e.title),
    false,
    projEntries.map((e) => e.tipo),
  );
  resolveTitles(
    areaEntries.map((e) => e.title),
    true,
    areaEntries.map((e) => e.tipo),
  );

  // Personas; como último recurso, un valor de Sector-persona puede ser el nombre de un proyecto.
  const sectorValues = propValues(findProp(page, 'Sector-persona', 'Sector persona', 'Sector'));
  let fallbackValue: string | null = null;
  if (!project) {
    for (const v of sectorValues) {
      const p = ctx.matcher.exact(v);
      if (p) {
        project = p;
        fallbackValue = v;
        break;
      }
    }
  }
  const people = [
    ...new Set(sectorValues.filter((v) => normalizeText(v) !== 'yo' && v !== fallbackValue).map((v) => v.trim())),
  ].filter(Boolean);

  const resolvedProject = project as Project | null;
  const scope: Scope = resolvedProject ? resolvedProject.scope : (scopeFromArea ?? ctx.defaultScope);

  // Tipo / kind
  const tipo = propText(findProp(page, 'Tipo'));
  const kind = mapKind(db, tipo);

  // Tags: topics, categoría, estado y tipo con señal, favorito.
  for (const id of propRelationIds(findProp(page, 'Topics', 'Topic', 'Temas', 'Tema'))) {
    addTag(tags, ctx.lookups.topics.get(normalizeId(id))?.title);
  }
  if (db === 'tasks') for (const c of propValues(findProp(page, 'Categoria', 'Categorias'))) addTag(tags, c);
  const estadoTag = toTag(propText(findProp(page, 'Estado')));
  if (ESTADO_TAGS.has(estadoTag)) addTag(tags, estadoTag);
  const tipoTag = toTag(tipo);
  if (TIPO_TAGS.has(tipoTag)) addTag(tags, tipoTag);
  if (propCheckbox(findProp(page, 'Favorito'))) addTag(tags, 'favorito');

  // Texto
  const title = (pageTitle(page) || 'Sin título').slice(0, 300);
  let body = bodyMd?.trim() ? bodyMd.trim() : null;
  let summary: string | null = null;
  let linkUrl: string | null = null;
  if (db === 'resources') {
    const desc = propText(findProp(page, 'Descripcion', 'Descripción'));
    summary = desc ? desc.slice(0, 1000) : null;
    const url = propText(findProp(page, 'URL', 'Link', 'Enlace'));
    linkUrl = /^https?:\/\/\S+$/i.test(url) ? url : null;
  } else if (db === 'tasks') {
    const next = propText(findProp(page, 'Proximo paso', 'Próximo paso'));
    if (next) {
      summary = `Próximo paso: ${next}`.slice(0, 1000);
      if (!body) body = summary;
    }
  } else if (body && body.length > NOTE_SUMMARY_MIN_BODY) {
    summary = firstParagraph(body);
  }

  const due = parseNotionDate(findProp(page, 'Fecha de Vencimiento', 'Vencimiento')?.date?.start ?? null);
  const createdProp = findProp(page, 'Fecha creacion', 'Fecha de creacion');
  const created = parseNotionDate(propText(createdProp) || null) ?? parseNotionDate(page.created_time);

  const item: NewItem = {
    scope,
    kind,
    status: 'open',
    title,
    summary,
    body_md: body,
    project_id: resolvedProject?.id ?? null,
    tags: tags.slice(0, MAX_TAGS),
    people,
    priority: mapPriority(propText(findProp(page, 'Prioridad'))),
    due_at: due,
    // Sin recordatorios retroactivos: lo importado nunca agenda avisos.
    remind_at: null,
    confidence: 1,
    ...(created ? { created_at: created } : {}),
  };
  return { pageId: page.id, database: db, url: page.url ?? null, item, linkUrl, project: resolvedProject };
}

/** IDs de páginas relacionadas (todas las relaciones excepto proyectos/áreas/topics). */
export function relatedPageIds(page: NotionPage): string[] {
  const skip = new Set(['proyectos', 'proyecto', 'areas', 'area', 'topics', 'topic', 'temas', 'tema'].map(normalizeText));
  const out: string[] = [];
  for (const [key, prop] of Object.entries(page.properties ?? {})) {
    if (prop.type !== 'relation' || skip.has(normalizeText(key))) continue;
    for (const id of propRelationIds(prop)) out.push(id);
  }
  return out;
}

// ============================================================================ Importador

export type ImportDatabases = {
  tasks?: string;
  resources?: string;
  notes?: string;
  projects?: string;
  areas?: string;
  topics?: string;
};

export type ImportOptions = {
  databases: ImportDatabases;
  defaultScope?: Scope;
  dryRun?: boolean;
  embed?: boolean;
  /** Máximo de páginas a procesar por base (útil para pruebas). */
  limit?: number;
  /** Profundidad máxima de bloques anidados. */
  maxDepth?: number;
};

export type ImportDeps = {
  store: Store;
  notion: NotionReader;
  ai?: AiService;
  embedder?: PacedEmbedder;
  logger?: Logger;
};

export type DbReport = { found: number; excluded: number; eligible: number; created: number; skipped: number; errors: number };

export type ImportReport = {
  dryRun: boolean;
  databases: Partial<Record<NotionDatabaseKind, DbReport>>;
  byProject: Record<string, number>;
  byScope: Record<string, number>;
  byKind: Record<string, number>;
  withoutProject: number;
  links: { created: number; existing: number; unresolved: number };
  embeddings: { items: number; chunks: number; chunkVectors: number; failed: number };
  errors: Array<{ pageId: string; database: NotionDatabaseKind; message: string }>;
};

const RAW_TEXT_MAX = 2_000;
const DB_ORDER: NotionDatabaseKind[] = ['notes', 'resources', 'tasks'];

export async function importNotion(deps: ImportDeps, opts: ImportOptions): Promise<ImportReport> {
  const { store, notion, logger } = deps;
  const dryRun = Boolean(opts.dryRun);
  const report: ImportReport = {
    dryRun,
    databases: {},
    byProject: {},
    byScope: {},
    byKind: {},
    withoutProject: 0,
    links: { created: 0, existing: 0, unresolved: 0 },
    embeddings: { items: 0, chunks: 0, chunkVectors: 0, failed: 0 },
    errors: [],
  };

  // Lookups de bases auxiliares (opcionales).
  const lookups = emptyLookups();
  if (opts.databases.projects) lookups.projects = buildLookup(await notion.queryDatabase(opts.databases.projects));
  if (opts.databases.areas) lookups.areas = buildLookup(await notion.queryDatabase(opts.databases.areas));
  if (opts.databases.topics) lookups.topics = buildLookup(await notion.queryDatabase(opts.databases.topics));
  const projects = await store.listProjects(false);
  const ctx: MapContext = { lookups, matcher: new ProjectMatcher(projects), defaultScope: opts.defaultScope ?? 'personal' };

  // ---------------------------------------------------------------- Pasada 1: ítems
  const knownPageIds = new Set<string>();
  const pageIdToItemId = new Map<string, string>();
  const importedPages: NotionPage[] = [];
  const newItems: Item[] = [];
  const projectName = (id: string | null | undefined) => (id ? (projects.find((p) => p.id === id)?.name ?? id) : null);
  const count = (rec: Record<string, number>, key: string) => {
    rec[key] = (rec[key] ?? 0) + 1;
  };

  for (const db of DB_ORDER) {
    const dbId = opts.databases[db];
    if (!dbId) continue;
    const pages = await notion.queryDatabase(dbId);
    for (const p of pages) knownPageIds.add(normalizeId(p.id));
    const eligible = pages.filter((p) => shouldImport(p, db));
    const selected = opts.limit !== undefined ? eligible.slice(0, Math.max(0, opts.limit)) : eligible;
    const r: DbReport = { found: pages.length, excluded: pages.length - eligible.length, eligible: eligible.length, created: 0, skipped: 0, errors: 0 };
    report.databases[db] = r;

    for (const page of selected) {
      const externalId = `notion:${page.id}`;
      try {
        const existing = await store.findItemByExternalId('notion', externalId);
        if (existing) {
          pageIdToItemId.set(normalizeId(page.id), existing.id);
          importedPages.push(page);
          r.skipped++;
          tally(existing.project_id, existing.scope, existing.kind);
          continue;
        }
        if (dryRun) {
          const mapped = mapPage(page, db, ctx, null);
          pageIdToItemId.set(normalizeId(page.id), `dry-run:${page.id}`);
          importedPages.push(page);
          r.created++;
          tally(mapped.item.project_id ?? null, mapped.item.scope, mapped.item.kind);
          continue;
        }
        const blocks = await notion.fetchBlockTree(page.id, opts.maxDepth ?? 4);
        const body = blocksToMarkdown(blocks, { maxDepth: opts.maxDepth ?? 4 });
        const mapped = mapPage(page, db, ctx, body || null);
        const attachments: NewAttachment[] = mapped.linkUrl
          ? [{ kind: 'link', source_url: mapped.linkUrl, metadata: { origin: 'notion' } }]
          : [];
        const rawText = [mapped.item.title, mapped.item.summary, body].filter(Boolean).join('\n\n').slice(0, RAW_TEXT_MAX);
        const capture = await store.createCapture(
          {
            source: 'notion',
            external_message_ids: [externalId],
            raw_text: rawText,
            forwarded_meta: { notion: { page_id: page.id, database: db, url: mapped.url } },
          },
          attachments,
        );
        try {
          const item = await store.insertItem({ ...mapped.item, capture_id: capture.id });
          await store.linkAttachmentsToItem(capture.id, item.id);
          await store.setCaptureStatus(capture.id, 'processed');
          pageIdToItemId.set(normalizeId(page.id), item.id);
          importedPages.push(page);
          newItems.push(item);
          r.created++;
          tally(item.project_id, item.scope, item.kind);
        } catch (err) {
          await store.setCaptureStatus(capture.id, 'failed', errorMessage(err)).catch(() => undefined);
          throw err;
        }
      } catch (err) {
        r.errors++;
        report.errors.push({ pageId: page.id, database: db, message: errorMessage(err) });
        logger?.warn({ pageId: page.id, database: db, error: errorMessage(err) }, 'No se pudo importar la página de Notion');
      }
    }
    logger?.info({ database: db, ...r }, 'Base de Notion procesada');
  }

  function tally(projectId: string | null, scope: Scope, kind: Kind) {
    const name = projectName(projectId);
    if (name) count(report.byProject, name);
    else report.withoutProject++;
    count(report.byScope, scope);
    count(report.byKind, kind);
  }

  // ---------------------------------------------------------------- Pasada 2: vínculos
  const pairs = new Map<string, [string, string]>();
  for (const page of importedPages) {
    const from = normalizeId(page.id);
    for (const rawId of relatedPageIds(page)) {
      const to = normalizeId(rawId);
      // Relaciones hacia bases no importadas (proyectos, áreas, otras): se ignoran.
      if (!knownPageIds.has(to) || to === from) continue;
      const key = from < to ? `${from}|${to}` : `${to}|${from}`;
      if (!pairs.has(key)) pairs.set(key, from < to ? [from, to] : [to, from]);
    }
  }
  const linkCache = new Map<string, Set<string>>();
  const linkedTo = async (itemId: string): Promise<Set<string>> => {
    let set = linkCache.get(itemId);
    if (!set) {
      set = new Set<string>();
      for (const l of await store.listItemLinks(itemId)) set.add(l.source_id === itemId ? l.target_id : l.source_id);
      linkCache.set(itemId, set);
    }
    return set;
  };
  for (const [a, b] of pairs.values()) {
    const ia = pageIdToItemId.get(a);
    const ib = pageIdToItemId.get(b);
    if (!ia || !ib || ia === ib) {
      report.links.unresolved++;
      continue;
    }
    if (dryRun) {
      if (!ia.startsWith('dry-run:') && !ib.startsWith('dry-run:') && (await linkedTo(ia)).has(ib)) report.links.existing++;
      else report.links.created++;
      continue;
    }
    try {
      if ((await linkedTo(ia)).has(ib)) {
        report.links.existing++;
        continue;
      }
      await store.addItemLink(ia, ib, 'related', null);
      linkCache.get(ia)?.add(ib);
      (await linkedTo(ib)).add(ia);
      report.links.created++;
    } catch (err) {
      report.links.unresolved++;
      logger?.warn({ a: ia, b: ib, error: errorMessage(err) }, 'No se pudo crear el vínculo');
    }
  }

  // ---------------------------------------------------------------- Pasada 3: embeddings + chunks
  if (!dryRun && opts.embed !== false && deps.ai && deps.embedder && newItems.length > 0) {
    for (const [i, item] of newItems.entries()) {
      try {
        const attachments = await store.listAttachmentsByItem(item.id);
        const res = await indexItemPaced({ store, ai: deps.ai, ...(logger ? { logger } : {}) }, deps.embedder, item, attachments, {
          isPrivate: false,
          withItemEmbedding: true,
          withChunks: true,
        });
        if (res.itemEmbedded) report.embeddings.items++;
        else report.embeddings.failed++;
        report.embeddings.chunks += res.chunks;
        report.embeddings.chunkVectors += res.chunkVectors;
      } catch (err) {
        report.embeddings.failed++;
        logger?.warn({ itemId: item.id, error: errorMessage(err) }, 'No se pudo vectorizar el ítem importado');
      }
      if ((i + 1) % 25 === 0) logger?.info({ done: i + 1, total: newItems.length }, 'Embeddings en curso');
    }
  }

  return report;
}

function errorMessage(err: unknown): string {
  return redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 500);
}

// ============================================================================ Resumen

export function formatReport(report: ImportReport): string {
  const lines: string[] = [];
  lines.push(report.dryRun ? '== Importación Notion (DRY-RUN: sin escrituras) ==' : '== Importación Notion ==');
  lines.push('Base       encontradas  excluidas  elegibles  creados  omitidos  errores');
  for (const db of DB_ORDER) {
    const r = report.databases[db];
    if (!r) continue;
    lines.push(
      `${db.padEnd(10)} ${String(r.found).padStart(11)}  ${String(r.excluded).padStart(9)}  ${String(r.eligible).padStart(9)}  ${String(r.created).padStart(7)}  ${String(r.skipped).padStart(8)}  ${String(r.errors).padStart(7)}`,
    );
  }
  const sorted = (rec: Record<string, number>) =>
    Object.entries(rec)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([k, v]) => `  ${k}: ${v}`);
  lines.push(report.dryRun ? 'Por proyecto (planeado):' : 'Por proyecto:', ...sorted(report.byProject), `  (sin proyecto): ${report.withoutProject}`);
  lines.push('Por ámbito:', ...sorted(report.byScope));
  lines.push('Por tipo:', ...sorted(report.byKind));
  lines.push(
    `Vínculos: ${report.dryRun ? 'planeados' : 'creados'} ${report.links.created} · ya existentes ${report.links.existing} · no resueltos ${report.links.unresolved}`,
  );
  if (!report.dryRun) {
    lines.push(
      `Embeddings: ítems ${report.embeddings.items} · chunks ${report.embeddings.chunks} (con vector ${report.embeddings.chunkVectors}) · fallidos ${report.embeddings.failed}`,
    );
  }
  if (report.errors.length > 0) {
    lines.push(`Errores (${report.errors.length}):`);
    for (const e of report.errors.slice(0, 20)) lines.push(`  [${e.database}] ${e.pageId}: ${e.message}`);
  }
  return lines.join('\n');
}
