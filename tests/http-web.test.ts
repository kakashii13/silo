import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { WebServices } from '../src/http/api.js';
import { createWebAuthenticator, deriveSessionToken, type WebAuthConfig } from '../src/http/auth.js';
import { buildApp } from '../src/http/server.js';
import { silentLogger } from '../src/logger.js';
import { MUTED_UNTIL_KEY } from '../src/reminders/dispatcher.js';
import { FakeAi, FakeMessenger, FakeStore } from './helpers/fakes.js';
import { makeKeyPair, signJwt } from './helpers/jwt.js';

const TZ = 'America/Argentina/Buenos_Aires';
const NOW = new Date('2026-12-15T13:00:00Z'); // martes 10:00 local
const TOKEN = 'token-de-prueba-super-largo-123';
const COOKIE = `silo_session=${deriveSessionToken(TOKEN)}`;
const TEAM = 'silo-team.cloudflareaccess.com';
const AUD = 'aud-0123456789abcdef';

let dataDir: string;

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), 'silo-web-'));
  await mkdir(join(dataDir, 'uploads', '2026', '12'), { recursive: true });
  await writeFile(join(dataDir, 'uploads', '2026', '12', 'factura.pdf'), '%PDF-1.4 prueba');
  await writeFile(join(dataDir, 'uploads', '2026', '12', 'pagina.html'), '<script>alert(1)</script>');
});

afterAll(async () => {
  await rm(dataDir, { recursive: true, force: true });
});

function setup(auth: WebAuthConfig) {
  const store = new FakeStore();
  const ai = new FakeAi();
  const messenger = new FakeMessenger();
  const enqueueCapture = vi.fn(async (_id: string) => 'job-1');
  const web: WebServices = {
    auth: createWebAuthenticator(auth),
    store,
    ai,
    messenger,
    logger: silentLogger,
    config: { timezone: TZ, confidenceThreshold: 0.75, dataDir },
    enqueueCapture,
    now: () => NOW,
  };
  const app = buildApp({ db: async () => true, queue: async () => true }, { startedAt: NOW, version: 'test', web });
  return { app, store, ai, messenger, enqueueCapture };
}

const authed = (init: RequestInit = {}, extra: Record<string, string> = {}): RequestInit => ({
  ...init,
  headers: { cookie: COOKIE, 'X-Requested-With': 'fetch', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...extra },
});
const json = (method: string, body: unknown): RequestInit => ({ method, body: JSON.stringify(body) });

describe('Web App · modo off (default)', () => {
  it('no monta nada: / responde texto plano y /api 404', async () => {
    const { app } = setup({ mode: 'off' });
    const root = await app.request('/');
    expect(root.status).toBe(200);
    expect(await root.text()).toContain('Silo está vivo');
    expect((await app.request('/api/overview', authed())).status).toBe(404);
    expect((await app.request('/api/auth/status')).status).toBe(404);
    expect((await app.request('/app.js')).status).toBe(404);
    const health = await app.request('/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ status: 'ok', db: true, queue: true });
  });
});

describe('Web App · modo token', () => {
  it('sin auth: 401 en la API, el shell carga para mostrar el login', async () => {
    const { app } = setup({ mode: 'token', token: TOKEN });
    expect((await app.request('/api/overview')).status).toBe(401);
    expect((await app.request('/api/items')).status).toBe(401);
    expect(await (await app.request('/api/auth/status')).json()).toEqual({ mode: 'token', authenticated: false });
    const shell = await app.request('/');
    expect(shell.status).toBe(200);
    expect(shell.headers.get('content-type')).toContain('text/html');
    expect(shell.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(shell.headers.get('x-frame-options')).toBe('DENY');
    expect(shell.headers.get('cache-control')).toBe('no-cache');
    expect(await shell.text()).toMatch(/<script type="module" crossorigin src="\/assets\/index-[\w-]+\.js"><\/script>/);
    for (const asset of ['/index.html', '/manifest.webmanifest', '/icon.svg', '/favicon.svg', '/esfera-180.png', '/esfera-192.png', '/esfera-512.png', '/sw.js']) {
      const res = await app.request(asset);
      expect(res.status, asset).toBe(200);
      expect(res.headers.get('cache-control'), asset).toBe('no-cache');
    }
    expect((await app.request('/sw.js')).headers.get('service-worker-allowed')).toBe('/');
    // El frontend viejo (src/web) ya no se sirve.
    expect((await app.request('/app.js')).status).toBe(404);
    expect((await app.request('/health')).status).toBe(200);
  });

  it('login: token incorrecto 401, correcto setea cookie HttpOnly que autentica', async () => {
    const { app } = setup({ mode: 'token', token: TOKEN });
    const bad = await app.request('/api/auth/login', json('POST', { token: 'nope' }));
    expect(bad.status).toBe(401);
    const ok = await app.request('/api/auth/login', { ...json('POST', { token: TOKEN }), headers: { 'X-Forwarded-Proto': 'https' } });
    expect(ok.status).toBe(200);
    const cookie = ok.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(`silo_session=${deriveSessionToken(TOKEN)}`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Secure');
    expect(cookie).not.toContain(TOKEN);
    const status = await app.request('/api/auth/status', { headers: { cookie: cookie.split(';')[0]! } });
    expect(await status.json()).toEqual({ mode: 'token', authenticated: true });
    const out = await app.request('/api/auth/logout', { method: 'POST' });
    expect(out.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('Bearer token también autentica y respuestas /api llevan no-store', async () => {
    const { app } = setup({ mode: 'token', token: TOKEN });
    const res = await app.request('/api/projects', { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('overview: stats, ítems del día filtrados por ámbito, proyectos y silencio', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 'Vencida', due_at: new Date('2026-12-14T12:00:00Z') });
    await store.insertItem({ scope: 'personal', kind: 'reminder', status: 'open', title: 'Hoy', remind_at: new Date('2026-12-15T20:00:00Z') });
    await store.insertItem({ scope: 'personal', kind: 'task', status: 'open', title: 'Mañana', due_at: new Date('2026-12-16T15:00:00Z') });
    await store.insertItem({ scope: 'work', kind: 'note', status: 'needs_review', title: 'Revisar' });
    await store.setSetting(MUTED_UNTIL_KEY, '2026-12-15T18:00:00.000Z');
    const res = await app.request('/api/overview', authed());
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown> & { dueItems: Array<{ title: string }>; stats: Record<string, number> };
    expect(body.timezone).toBe(TZ);
    expect(body.mutedUntil).toBe('2026-12-15T18:00:00.000Z');
    expect(body.stats).toEqual({ openTasks: 3, needsReview: 1, doneToday: 0, totalActive: 4 });
    expect(body.dueItems.map((i) => i.title).sort()).toEqual(['Hoy', 'Vencida']);
    const work = (await (await app.request('/api/overview?scope=work', authed())).json()) as { dueItems: Array<{ title: string }> };
    expect(work.dueItems.map((i) => i.title)).toEqual(['Vencida']);
  });

  it('items: vistas pendientes / revisar / recientes y validación de filtros', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const project = await store.createProject({ scope: 'work', name: 'ACME', slug: 'acme', aliases: [] });
    await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 'T1', project_id: project.id, due_at: new Date('2026-12-20T12:00:00Z') });
    await store.insertItem({ scope: 'work', kind: 'reminder', status: 'open', title: 'R1', remind_at: new Date('2026-12-18T12:00:00Z') });
    await store.insertItem({ scope: 'personal', kind: 'idea', status: 'open', title: 'Idea' });
    await store.insertItem({ scope: 'personal', kind: 'task', status: 'needs_review', title: 'Rev' });
    await store.insertItem({ scope: 'personal', kind: 'task', status: 'done', title: 'Hecha' });
    await store.insertItem({ scope: 'personal', kind: 'note', status: 'archived', title: 'Borrada' });
    const titles = async (q: string) => ((await (await app.request(`/api/items${q}`, authed())).json()) as { items: Array<{ title: string }> }).items.map((i) => i.title);

    expect(await titles('?view=pendientes')).toEqual(['R1', 'T1']);
    expect(await titles(`?view=pendientes&projectId=${project.id}`)).toEqual(['T1']);
    expect(await titles('?view=pendientes&projectId=none')).toEqual(['R1']);
    expect(await titles('?view=pendientes&status=done')).toEqual(['Hecha']);
    expect(await titles('?view=revisar')).toEqual(['Rev']);
    expect(await titles('?view=recientes&kind=idea')).toEqual(['Idea']);
    expect(await titles('?view=recientes')).not.toContain('Borrada');
    expect((await app.request('/api/items?status=bogus', authed())).status).toBe(400);
    expect((await app.request('/api/items?projectId=not-a-uuid', authed())).status).toBe(400);
  });

  it('items: filtros combinables (kinds, priority, tag, person, q) y orden updated/priority/title', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const project = await store.createProject({ scope: 'work', name: 'Proyecto Alfa', slug: 'proyecto-alfa', aliases: [] });
    await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 'beta tarea', priority: 'low', tags: ['urgente'], people: ['Ana'] });
    await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 'Alfa tarea', priority: 'high', tags: ['Urgente', 'x'], project_id: project.id });
    await store.insertItem({ scope: 'personal', kind: 'note', status: 'open', title: 'Gamma nota', summary: 'resumen con 100% de algo', people: ['ana'] });
    await store.insertItem({ scope: 'personal', kind: 'idea', status: 'open', title: 'Delta idea', priority: 'high' });
    await store.insertItem({ scope: 'personal', kind: 'doc', status: 'archived', title: 'Archivado urgente', tags: ['urgente'] });
    type Page = { items: Array<{ title: string }>; total: number; hasMore: boolean; nextOffset: number | null };
    const get = async (q: string) => (await (await app.request(`/api/items${q}`, authed())).json()) as Page;
    const titles = async (q: string) => (await get(q)).items.map((i) => i.title);

    expect(await titles('?kinds=note,idea&sort=title')).toEqual(['Delta idea', 'Gamma nota']);
    expect(await titles('?priority=high&sort=title')).toEqual(['Alfa tarea', 'Delta idea']);
    expect(await titles('?tag=URGENTE&sort=title')).toEqual(['Alfa tarea', 'beta tarea']);
    expect(await titles('?person=ANA&sort=title')).toEqual(['beta tarea', 'Gamma nota']);
    expect(await titles('?q=tarea&sort=title')).toEqual(['Alfa tarea', 'beta tarea']);
    expect(await titles('?q=100%25')).toEqual(['Gamma nota']);
    expect(await titles('?q=_')).toEqual([]);
    expect(await titles(`?projectId=${project.id}&kinds=task`)).toEqual(['Alfa tarea']);
    expect(await titles('?sort=title')).toEqual(['Alfa tarea', 'beta tarea', 'Delta idea', 'Gamma nota']);
    expect((await titles('?sort=priority')).slice(0, 2).sort()).toEqual(['Alfa tarea', 'Delta idea']);
    expect((await titles('?sort=priority')).at(-1)).toBe('beta tarea');
    // updated: la última editada primero
    const first = (await (await app.request('/api/items?q=beta', authed())).json()) as { items: Array<{ id: string }> };
    await store.updateItem(first.items[0]!.id, { summary: 'editada' });
    expect((await titles('?sort=updated'))[0]).toBe('beta tarea');

    expect((await app.request('/api/items?kinds=task,bogus', authed())).status).toBe(400);
    expect((await app.request('/api/items?sort=random', authed())).status).toBe(400);
    expect((await app.request('/api/items?priority=urgent', authed())).status).toBe(400);
    expect((await app.request(`/api/items?q=${'a'.repeat(201)}`, authed())).status).toBe(400);
    expect((await app.request('/api/items?offset=-1', authed())).status).toBe(400);
    expect((await app.request('/api/items?offset=10001', authed())).status).toBe(400);
    expect((await app.request('/api/items?limit=101', authed())).status).toBe(400);
  });

  it('items: paginación (limit, offset, total, hasMore, nextOffset) y vistas biblioteca / tareas', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    for (let n = 1; n <= 7; n++) {
      await store.insertItem({ scope: 'personal', kind: n % 2 ? 'note' : 'doc', status: 'open', title: `Nota ${n}`, created_at: new Date(Date.UTC(2026, 10, n)) });
    }
    await store.insertItem({ scope: 'personal', kind: 'idea', status: 'needs_review', title: 'Idea por revisar', created_at: new Date(Date.UTC(2026, 10, 20)) });
    await store.insertItem({ scope: 'personal', kind: 'note', status: 'done', title: 'Nota hecha' });
    await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 'Tarea A', due_at: new Date('2026-12-16T12:00:00Z') });
    await store.insertItem({ scope: 'work', kind: 'reminder', status: 'open', title: 'Recordatorio B', remind_at: new Date('2026-12-15T20:00:00Z') });
    await store.insertItem({ scope: 'work', kind: 'task', status: 'done', title: 'Tarea hecha' });
    type Page = { items: Array<{ title: string }>; total: number; hasMore: boolean; nextOffset: number | null };
    const get = async (q: string) => (await (await app.request(`/api/items${q}`, authed())).json()) as Page;

    expect((await get('?view=biblioteca&from=2026-11-01&through=2026-11-01')).items.map(i=>i.title)).toEqual(['Nota 2']);
    expect((await get('?view=tareas&dateField=due_at&through=2026-12-15')).items.map(i=>i.title)).toEqual(['Recordatorio B']);
    expect((await get('?view=tareas&missing=1')).total).toBe(0);
    expect((await app.request('/api/items?from=2026-12-02&through=2026-12-01', authed())).status).toBe(400);
    const p1 = await get('?view=biblioteca&limit=3');
    expect(p1.total).toBe(8);
    expect(p1.items.map((i) => i.title)).toEqual(['Idea por revisar', 'Nota 7', 'Nota 6']);
    expect(p1.hasMore).toBe(true);
    expect(p1.nextOffset).toBe(3);
    const p3 = await get('?view=biblioteca&limit=3&offset=6');
    expect(p3.items.map((i) => i.title)).toEqual(['Nota 2', 'Nota 1']);
    expect(p3.hasMore).toBe(false);
    expect(p3.nextOffset).toBeNull();
    expect((await get('?view=biblioteca&kinds=doc')).total).toBe(3);
    expect((await get('?view=biblioteca&status=done')).items.map((i) => i.title)).toEqual(['Nota hecha']);
    expect((await get('?view=biblioteca&sort=title&limit=2')).items.map((i) => i.title)).toEqual(['Idea por revisar', 'Nota 1']);

    const tareas = await get('?view=tareas');
    expect(tareas.items.map((i) => i.title)).toEqual(['Recordatorio B', 'Tarea A']);
    expect(tareas).toMatchObject({ total: 2, hasMore: false, nextOffset: null });
    expect((await get('?view=pendientes')).items.map((i) => i.title)).toEqual(['Recordatorio B', 'Tarea A']);
    expect((await get('?view=tareas&status=done')).items.map((i) => i.title)).toEqual(['Tarea hecha']);
    expect((await get('?view=tareas&kind=reminder')).items.map((i) => i.title)).toEqual(['Recordatorio B']);
    const page = await get('?view=tareas&limit=1');
    expect(page).toMatchObject({ total: 2, hasMore: true, nextOffset: 1 });

    // Todas las variantes devuelven total/hasMore/nextOffset.
    for (const view of ['hoy', 'revisar', 'recientes']) {
      const body = await get(`?view=${view}`);
      expect(typeof body.total, view).toBe('number');
      expect(typeof body.hasMore, view).toBe('boolean');
      expect('nextOffset' in body, view).toBe(true);
    }
    expect((await get('?view=hoy')).items.map((i) => i.title)).toEqual(['Recordatorio B']);
    expect((await get('?view=revisar')).total).toBe(1);
  });

  it('proyectos: withCounts agrega conteos por proyecto y unassignedCounts', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const a = await store.createProject({ scope: 'work', name: 'Proyecto Uno', slug: 'proyecto-uno', aliases: [] });
    const b = await store.createProject({ scope: 'personal', name: 'Proyecto Dos', slug: 'proyecto-dos', aliases: [] });
    await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 't1', project_id: a.id });
    await store.insertItem({ scope: 'work', kind: 'reminder', status: 'needs_review', title: 'r1', project_id: a.id });
    await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title: 'n1', project_id: a.id });
    await store.insertItem({ scope: 'work', kind: 'task', status: 'done', title: 'hecha', project_id: a.id });
    await store.insertItem({ scope: 'work', kind: 'doc', status: 'archived', title: 'arch', project_id: a.id });
    await store.insertItem({ scope: 'personal', kind: 'idea', status: 'open', title: 'suelta' });
    await store.insertItem({ scope: 'personal', kind: 'task', status: 'open', title: 'suelta 2' });

    const plain = (await (await app.request('/api/projects', authed())).json()) as Record<string, unknown>;
    expect(plain).not.toHaveProperty('unassignedCounts');
    expect((plain.projects as Array<Record<string, unknown>>)[0]).not.toHaveProperty('counts');

    const res = await app.request('/api/projects?withCounts=true', authed());
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      projects: Array<{ id: string; counts: { openTasks: number; knowledge: number; totalActive: number } }>;
      unassignedCounts: { openTasks: number; knowledge: number; totalActive: number };
    };
    expect(body.projects.find((p) => p.id === a.id)?.counts).toEqual({ openTasks: 2, knowledge: 1, totalActive: 3 });
    expect(body.projects.find((p) => p.id === b.id)?.counts).toEqual({ openTasks: 0, knowledge: 0, totalActive: 0 });
    expect(body.unassignedCounts).toEqual({ openTasks: 1, knowledge: 1, totalActive: 2 });
    expect((await app.request('/api/projects?withCounts=true')).status).toBe(401);
  });

  it('facets: etiquetas y personas por frecuencia, filtrables por tipo y proyecto', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const project = await store.createProject({ scope: 'work', name: 'Proyecto Uno', slug: 'proyecto-uno', aliases: [] });
    await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title: 'a', tags: ['zeta', 'alfa'], people: ['Ana'], project_id: project.id });
    await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title: 'b', tags: ['zeta', 'beta'], people: ['ana', 'Beto'] });
    await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 'c', tags: ['zeta', 'tarea'], people: ['Beto'] });
    await store.insertItem({ scope: 'work', kind: 'note', status: 'archived', title: 'd', tags: ['oculta'] });
    type Facets = { tags: Array<{ value: string; count: number }>; people: Array<{ value: string; count: number }> };
    const get = async (q: string) => (await (await app.request(`/api/facets${q}`, authed())).json()) as Facets;

    const all = await get('');
    expect(all.tags).toEqual([
      { value: 'zeta', count: 3 },
      { value: 'alfa', count: 1 },
      { value: 'beta', count: 1 },
      { value: 'tarea', count: 1 },
    ]);
    expect(all.people.map((p) => [p.value.toLowerCase(), p.count])).toEqual([
      ['ana', 2],
      ['beto', 2],
    ]);
    const notes = await get('?kinds=note,doc,idea');
    expect(notes.tags.map((t) => t.value)).toEqual(['zeta', 'alfa', 'beta']);
    expect((await get(`?projectId=${project.id}`)).tags.map((t) => t.value)).toEqual(['alfa', 'zeta']);
    expect((await get('?status=archived')).tags.map((t) => t.value)).toEqual(['oculta']);
    expect((await app.request('/api/facets?kinds=nope', authed())).status).toBe(400);
    expect((await app.request('/api/facets')).status).toBe(401);
  });

  it('POST /items: creación directa sin IA, herencia de ámbito, recordatorio, validaciones y CSRF', async () => {
    const { app, store, ai } = setup({ mode: 'token', token: TOKEN });
    const project = await store.createProject({ scope: 'work', name: 'Proyecto Uno', slug: 'proyecto-uno', aliases: [] });
    const post = (body: unknown, extra: Record<string, string> = {}) => app.request('/api/items', authed(json('POST', body), extra));

    let res = await post({ title: '  Nota directa  ', body_md: '## Título\n\nCuerpo largo', tags: ['#Ideas', 'ideas', ' Web '], people: ['Ana', 'Ana'] });
    expect(res.status).toBe(201);
    const note = ((await res.json()) as { item: Record<string, unknown> }).item;
    expect(note).toMatchObject({ title: 'Nota directa', kind: 'note', scope: 'personal', status: 'open', priority: 'normal', project_id: null });
    expect(note.tags).toEqual(['ideas', 'web']);
    expect(note.people).toEqual(['Ana']);
    expect(ai.classifyCalls).toHaveLength(0);
    await vi.waitFor(() => expect(store.embeddings.has(note.id as string)).toBe(true));
    await vi.waitFor(() => expect(store.replaceChunksCalls.some((c) => c.itemId === note.id)).toBe(true));

    res = await post({ title: 'Tarea de proyecto', kind: 'task', project_id: project.id, due_at: '2026-12-16T09:00', priority: 'high' });
    expect(res.status).toBe(201);
    const task = ((await res.json()) as { item: { id: string; scope: string; due_at: string; remind_at: string; priority: string } }).item;
    expect(task.scope).toBe('work');
    expect(task.priority).toBe('high');
    expect(task.due_at).toBe('2026-12-16T12:00:00.000Z');
    expect(task.remind_at).toBe(task.due_at);
    expect(store.activeReminders(task.id)).toHaveLength(1);

    res = await post({ title: 'Personal en proyecto de trabajo', project_id: project.id, scope: 'personal' });
    expect(((await res.json()) as { item: { scope: string } }).item.scope).toBe('personal');

    res = await post({ title: 'Nota con fecha', kind: 'note', due_at: '2026-12-16T09:00' });
    const dated = ((await res.json()) as { item: { id: string; remind_at: string | null } }).item;
    expect(dated.remind_at).toBeNull();

    expect((await post({ title: '' })).status).toBe(400);
    expect((await post({ kind: 'task' })).status).toBe(400);
    expect((await post({ title: 'x', kind: 'evento' })).status).toBe(400);
    expect((await post({ title: 'x', status: 'done' })).status).toBe(400);
    expect((await post({ title: 'x', extra: true })).status).toBe(400);
    expect((await post({ title: 'x', due_at: 'mañana a la tarde' })).status).toBe(400);
    expect((await post({ title: 'x', project_id: 'no-uuid' })).status).toBe(400);
    const missing = await post({ title: 'x', project_id: '00000000-0000-4000-8000-000000000000' });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'Proyecto inexistente' });
    const before = store.items.size;
    const csrf = await app.request('/api/items', { method: 'POST', body: JSON.stringify({ title: 'x' }), headers: { cookie: COOKIE, 'Content-Type': 'application/json' } });
    expect(csrf.status).toBe(403);
    expect((await app.request('/api/items', { method: 'POST', body: JSON.stringify({ title: 'x' }), headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' } })).status).toBe(401);
    expect(store.items.size).toBe(before);
  });

  it('detalle de ítem: 400 con id inválido, 404 inexistente, adjuntos sin rutas internas', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const cap = await store.createCapture({ source: 'telegram', external_message_ids: [], raw_text: 'x', forwarded_meta: { overrides: { isPrivate: true } } }, [
      { kind: 'pdf', storage_path: 'uploads/2026/12/factura.pdf', mime_type: 'application/pdf', original_filename: 'factura.pdf' },
      { kind: 'link', source_url: 'https://example.com/a' },
    ]);
    const item = await store.insertItem({ scope: 'work', kind: 'doc', status: 'open', title: 'Factura', capture_id: cap.id, due_at: new Date('2026-12-16T12:00:00Z') });
    await store.linkAttachmentsToItem(cap.id, item.id);
    expect((await app.request('/api/items/nope', authed())).status).toBe(400);
    expect((await app.request('/api/items/00000000-0000-4000-8000-000000000000', authed())).status).toBe(404);
    const res = await app.request(`/api/items/${item.id}`, authed());
    const body = (await res.json()) as { item: { title: string }; attachments: Array<Record<string, unknown>>; isPrivate: boolean; gcalUrl: string | null };
    expect(body.item.title).toBe('Factura');
    expect(body.isPrivate).toBe(true);
    expect(body.gcalUrl).toContain('calendar.google.com');
    expect(body.attachments).toHaveLength(2);
    expect(body.attachments[0]).toMatchObject({ kind: 'pdf', has_file: true });
    expect(JSON.stringify(body.attachments)).not.toContain('uploads/');
  });

  it('PATCH: done, snooze, quickDate, confirm, edición con corrección y refresco del recibo', async () => {
    const { app, store, messenger } = setup({ mode: 'token', token: TOKEN });
    const item = await store.insertItem({
      scope: 'personal',
      kind: 'task',
      status: 'needs_review',
      title: 'Llamar a Juan',
      telegram_chat_id: 42,
      due_at: new Date('2026-12-15T14:00:00Z'),
      remind_at: new Date('2026-12-15T14:00:00Z'),
    });
    await store.setItemReceipt(item.id, 42, 500);
    const patch = (body: unknown) => app.request(`/api/items/${item.id}`, authed(json('PATCH', body)));

    // confirm
    let res = await patch({ confirm: true });
    expect(res.status).toBe(200);
    let body = (await res.json()) as { item: Record<string, unknown>; changed: string[] };
    expect(body.item.status).toBe('open');
    expect(body.changed).toEqual(expect.arrayContaining(['status', 'confidence']));

    // scope → registra corrección y edita el recibo en Telegram
    res = await patch({ scope: 'work' });
    body = (await res.json()) as typeof body;
    expect(body.item.scope).toBe('work');
    expect(store.corrections.some((c) => c.field === 'scope' && c.old_value === 'personal' && c.new_value === 'work')).toBe(true);
    expect(messenger.messages.some((m) => m.edited && m.chatId === 42 && m.messageId === 500)).toBe(true);

    // quickDate tom9 → mañana 09:00 local (12:00Z) en due y remind, con recordatorio programado
    res = await patch({ quickDate: 'tom9' });
    body = (await res.json()) as typeof body;
    expect(body.item.due_at).toBe('2026-12-16T12:00:00.000Z');
    expect(body.item.remind_at).toBe('2026-12-16T12:00:00.000Z');
    expect(store.activeReminders(item.id)[0]?.trigger_at.toISOString()).toBe('2026-12-16T12:00:00.000Z');

    // snooze p2h → remind 15:00Z, due se mantiene (es posterior)
    res = await patch({ snooze: 'p2h' });
    body = (await res.json()) as typeof body;
    expect(body.item.remind_at).toBe('2026-12-15T15:00:00.000Z');
    expect(body.item.due_at).toBe('2026-12-16T12:00:00.000Z');
    expect(store.activeReminders(item.id)[0]?.status).toBe('snoozed');

    // due_at local → arrastra remind_at
    res = await patch({ due_at: '2026-12-19T10:30', tags: ['#Ventas', 'ventas', ' cliente '] });
    body = (await res.json()) as typeof body;
    expect(body.item.due_at).toBe('2026-12-19T13:30:00.000Z');
    expect(body.item.remind_at).toBe('2026-12-19T13:30:00.000Z');
    expect(body.item.tags).toEqual(['ventas', 'cliente']);

    // done → completa recordatorios
    res = await patch({ status: 'done' });
    body = (await res.json()) as typeof body;
    expect(body.item.status).toBe('done');
    expect(store.activeReminders(item.id)).toHaveLength(0);

    // sin cambios → changed vacío
    body = (await (await patch({ status: 'done' })).json()) as typeof body;
    expect(body.changed).toEqual([]);
  });

  it('PATCH: validaciones (fecha inválida, proyecto inexistente, campos desconocidos)', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const item = await store.insertItem({ scope: 'personal', kind: 'task', status: 'open', title: 'X' });
    const patch = (body: unknown) => app.request(`/api/items/${item.id}`, authed(json('PATCH', body)));
    expect((await patch({ due_at: 'mañana' })).status).toBe(400);
    expect((await patch({ project_id: '00000000-0000-4000-8000-000000000000' })).status).toBe(400);
    expect((await patch({ telegram_chat_id: 1 })).status).toBe(400);
    expect((await patch({ title: '' })).status).toBe(400);
    expect((await app.request('/api/items/zzz', authed(json('PATCH', { status: 'done' })))).status).toBe(400);
  });

  it('CSRF: mutación sin X-Requested-With → 403', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const item = await store.insertItem({ scope: 'personal', kind: 'task', status: 'open', title: 'X' });
    const res = await app.request(`/api/items/${item.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'done' }),
      headers: { cookie: COOKIE, 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'CSRF check failed' });
    expect((await store.getItem(item.id))?.status).toBe('open');
  });

  it('vínculos: POST crea (201), valida auto-vínculo, destino, cuerpo y CSRF; DELETE en ambos sentidos', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const a = await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title: 'A' });
    const b = await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 'B' });
    const missing = '00000000-0000-4000-8000-000000000000';

    const created = await app.request(`/api/items/${a.id}/links`, authed(json('POST', { targetId: b.id, relation: 'blocks', note: '  antes del deploy ' })));
    expect(created.status).toBe(201);
    expect(((await created.json()) as { link: unknown }).link).toMatchObject({ source_id: a.id, target_id: b.id, relation: 'blocks', note: 'antes del deploy' });

    // default related
    const c = await store.insertItem({ scope: 'work', kind: 'idea', status: 'open', title: 'C' });
    const rel = await app.request(`/api/items/${a.id}/links`, authed(json('POST', { targetId: c.id })));
    expect(((await rel.json()) as { link: { relation: string; note: null } }).link).toMatchObject({ relation: 'related', note: null });

    const self = await app.request(`/api/items/${a.id}/links`, authed(json('POST', { targetId: a.id })));
    expect(self.status).toBe(400);
    expect(await self.json()).toEqual({ error: 'Un ítem no puede vincularse consigo mismo' });
    const noTarget = await app.request(`/api/items/${a.id}/links`, authed(json('POST', { targetId: missing })));
    expect(noTarget.status).toBe(404);
    expect(await noTarget.json()).toEqual({ error: 'Ítem destino no encontrado' });
    expect((await app.request(`/api/items/${missing}/links`, authed(json('POST', { targetId: b.id })))).status).toBe(404);
    expect((await app.request('/api/items/nope/links', authed(json('POST', { targetId: b.id })))).status).toBe(400);
    expect((await app.request(`/api/items/${a.id}/links`, authed(json('POST', { targetId: b.id, relation: 'odia' })))).status).toBe(400);
    expect((await app.request(`/api/items/${a.id}/links`, authed(json('POST', { targetId: b.id, extra: 1 })))).status).toBe(400);
    expect((await app.request(`/api/items/${a.id}/links`, authed(json('POST', { targetId: b.id, note: 'x'.repeat(201) })))).status).toBe(400);

    const csrf = await app.request(`/api/items/${a.id}/links`, {
      method: 'POST',
      body: JSON.stringify({ targetId: b.id }),
      headers: { cookie: COOKIE, 'Content-Type': 'application/json' },
    });
    expect(csrf.status).toBe(403);
    const csrfDel = await app.request(`/api/items/${a.id}/links/${b.id}`, { method: 'DELETE', headers: { cookie: COOKIE } });
    expect(csrfDel.status).toBe(403);
    expect(store.links).toHaveLength(2);

    expect((await app.request(`/api/items/${a.id}/links/nope`, authed({ method: 'DELETE' }))).status).toBe(400);
    // Borrar desde el otro extremo también elimina el vínculo
    const del = await app.request(`/api/items/${b.id}/links/${a.id}`, authed({ method: 'DELETE' }));
    expect(del.status).toBe(200);
    expect(await del.json()).toEqual({ ok: true });
    expect(store.links.map((l) => l.target_id)).toEqual([c.id]);
  });

  it('detalle incluye related y /items/:id/related devuelve manuales + automáticos', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const a = await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title: 'A', people: ['Juan'] });
    const b = await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 'B' });
    const c = await store.insertItem({ scope: 'personal', kind: 'idea', status: 'open', title: 'C', people: ['juan'] });
    await store.addItemLink(a.id, b.id, 'part_of');

    const detail = (await (await app.request(`/api/items/${a.id}`, authed())).json()) as { related: Array<{ item: { id: string }; reason: string; relation?: string }> };
    expect(detail.related.map((r) => [r.item.id, r.reason])).toEqual([
      [b.id, 'manual'],
      [c.id, 'shared_person'],
    ]);
    expect(detail.related[0]!.relation).toBe('part_of');

    const res = await app.request(`/api/items/${a.id}/related`, authed());
    expect(res.status).toBe(200);
    expect(((await res.json()) as { related: unknown[] }).related).toHaveLength(2);
    expect((await app.request('/api/items/nope/related', authed())).status).toBe(400);
    expect((await app.request('/api/items/00000000-0000-4000-8000-000000000000/related', authed())).status).toBe(404);

    // Si el cálculo falla, el detalle sigue respondiendo con related: []
    store.listItemLinks = async () => {
      throw new Error('boom');
    };
    const degraded = await app.request(`/api/items/${a.id}`, authed());
    expect(degraded.status).toBe(200);
    expect(((await degraded.json()) as { related: unknown[] }).related).toEqual([]);
  });

  it('grafo: nodos, aristas, proyectos, filtros y validación', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const p = await store.createProject({ scope: 'work', name: 'ACME', slug: 'acme', aliases: [] });
    const a = await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title: 'A', tags: ['x'], project_id: p.id });
    const b = await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 'B', tags: ['x'] });
    await store.insertItem({ scope: 'personal', kind: 'task', status: 'done', title: 'Hecho', tags: ['x'] });
    await store.addItemLink(a.id, b.id);

    const res = await app.request('/api/graph', authed());
    expect(res.status).toBe(200);
    const g = (await res.json()) as { nodes: Array<{ title: string; degree: number }>; edges: Array<{ kind: string }>; projects: Array<{ name: string }> };
    expect(g.nodes.map((n) => n.title).sort()).toEqual(['A', 'B']);
    expect(g.edges).toEqual([expect.objectContaining({ kind: 'manual', weight: 1 })]);
    expect(g.nodes.every((n) => n.degree === 1)).toBe(true);
    expect(g.projects.map((x) => x.name)).toEqual(['ACME']);

    const done = (await (await app.request('/api/graph?includeDone=true&scope=personal', authed())).json()) as { nodes: Array<{ title: string }> };
    expect(done.nodes.map((n) => n.title)).toEqual(['Hecho']);
    const proj = (await (await app.request(`/api/graph?projectId=${p.id}&limit=5`, authed())).json()) as { nodes: Array<{ title: string }> };
    expect(proj.nodes.map((n) => n.title)).toEqual(['A']);

    for (const bad of ['scope=otro', 'projectId=nope', 'limit=0', 'limit=500', 'includeDone=si']) {
      expect((await app.request(`/api/graph?${bad}`, authed())).status, bad).toBe(400);
    }
    expect((await app.request('/api/graph')).status).toBe(401);
  });

  it('shell: index.html referencia assets hasheados que se sirven inmutables con su content-type', async () => {
    const { app } = setup({ mode: 'token', token: TOKEN });
    const html = await (await app.request('/')).text();
    const js = /src="(\/assets\/index-[\w-]+\.js)"/.exec(html)?.[1];
    const css = /href="(\/assets\/index-[\w-]+\.css)"/.exec(html)?.[1];
    expect(js).toBeTruthy();
    expect(css).toBeTruthy();
    expect(html).not.toMatch(/<script>(?!<\/script>)/); // sin scripts inline (CSP script-src 'self')

    const jsRes = await app.request(js!);
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(jsRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(jsRes.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect((await jsRes.text()).length).toBeGreaterThan(1000);

    const cssRes = await app.request(css!);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(cssRes.headers.get('cache-control')).toContain('immutable');

    const sw = await (await app.request('/sw.js')).text();
    expect(sw).toContain("'silo-shell-v8'");
    expect(sw).toContain("'/api/'");
  });

  it('assets: rechaza path traversal, extensiones fuera de lista blanca y archivos inexistentes', async () => {
    const { app } = setup({ mode: 'token', token: TOKEN });
    for (const bad of ['/assets/..%2F..%2Fpackage.json', '/assets/..%2Findex.html', '/assets/%2E%2E%2Fsw.js', '/assets/.env']) {
      expect((await app.request(bad)).status, bad).toBe(400);
    }
    for (const ext of ['/assets/index.html', '/assets/x.map', '/assets/evil.mjs', '/assets/archivo', '/assets/a.JS.exe']) {
      expect((await app.request(ext)).status, ext).toBe(400);
    }
    expect((await app.request('/assets/no-existe-123.js')).status).toBe(404);
    expect((await app.request('/assets/sub/dir.js')).status).toBe(404); // fuera del patrón /assets/:file
  });

  it('captura web: crea raw_capture sin chat_id, encola y permite polling', async () => {
    const { app, store, enqueueCapture } = setup({ mode: 'token', token: TOKEN });
    const res = await app.request('/api/captures', authed(json('POST', { text: 'w: t: revisar https://example.com/doc. #privado' })));
    expect(res.status).toBe(202);
    const { captureId, status } = (await res.json()) as { captureId: string; status: string };
    expect(status).toBe('pending');
    expect(enqueueCapture).toHaveBeenCalledWith(captureId);
    const cap = await store.getCapture(captureId);
    expect(cap?.source).toBe('web');
    expect(cap?.forwarded_meta).toEqual({ overrides: { scope: 'work', kind: 'task', isPrivate: true } });
    expect(cap?.forwarded_meta.chat_id).toBeUndefined();
    expect(cap?.raw_text).toBe('revisar https://example.com/doc.');
    expect((await store.listAttachments(captureId)).map((a) => a.source_url)).toEqual(['https://example.com/doc']);

    await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 'Revisar doc', capture_id: captureId });
    await store.setCaptureStatus(captureId, 'processed');
    const poll = (await (await app.request(`/api/captures/${captureId}`, authed())).json()) as { capture: { status: string }; items: Array<{ title: string }> };
    expect(poll.capture.status).toBe('processed');
    expect(poll.items.map((i) => i.title)).toEqual(['Revisar doc']);

    expect((await app.request('/api/captures', authed(json('POST', { text: '   ' })))).status).toBe(400);
    expect((await app.request('/api/captures/00000000-0000-4000-8000-000000000000', authed())).status).toBe(404);
  });

  it('búsqueda híbrida y modo', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const a = await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title: 'Presupuesto ACME' });
    store.ftsResults = [{ id: a.id, score: 1 }];
    store.vecResults = [{ id: a.id, score: 0.9 }];
    const body = (await (await app.request('/api/search?q=acme', authed())).json()) as { items: Array<{ title: string }>; mode: string };
    expect(body.mode).toBe('hybrid');
    expect(body.items.map((i) => i.title)).toEqual(['Presupuesto ACME']);
    expect(await (await app.request('/api/search?q=', authed())).json()).toEqual({ items: [], mode: 'empty' });
  });

  it('búsqueda devuelve excerpts de chunks y PATCH de body_md reindexa los chunks', async () => {
    const { app, store, ai } = setup({ mode: 'token', token: TOKEN });
    const doc = await store.insertItem({ scope: 'work', kind: 'doc', status: 'open', title: 'Contrato ACME' });
    await store.replaceItemChunks(doc.id, [{ chunk_index: 0, source_label: 'contrato.pdf', content: 'Cláusula 9: penalidad del 15%.' }]);
    const chunk = store.chunksOf(doc.id)[0]!;
    store.chunkFtsResults = [{ chunk_id: chunk.id, item_id: doc.id, score: 1 }];
    const body = (await (await app.request('/api/search?q=penalidad', authed())).json()) as {
      items: Array<{ id: string }>;
      excerpts: Record<string, string[]>;
    };
    expect(body.items.map((i) => i.id)).toEqual([doc.id]);
    expect(body.excerpts).toEqual({ [doc.id]: ['Cláusula 9: penalidad del 15%.'] });

    const note = await store.insertItem({ scope: 'personal', kind: 'note', status: 'open', title: 'Diario' });
    const longBody = Array.from({ length: 12 }, (_, i) => `Párrafo ${i}. ${'Texto largo de la nota editada desde la web. '.repeat(5)}`).join('\n\n');
    const res = await app.request(`/api/items/${note.id}`, authed(json('PATCH', { body_md: longBody })));
    expect(res.status).toBe(200);
    expect(store.chunksOf(note.id).length).toBeGreaterThan(1);
    expect(ai.embedManyCalls).toHaveLength(1);
    // editar otro campo no reindexa
    await app.request(`/api/items/${note.id}`, authed(json('PATCH', { title: 'Diario 2' })));
    expect(ai.embedManyCalls).toHaveLength(1);
  });

  it('filtra las notas por ámbito antes de responder y antes de enviar contexto a IA', async () => {
    const { app, store, ai } = setup({ mode: 'token', token: TOKEN });
    const a = await store.insertItem({ scope: 'personal', kind: 'note', status: 'open', title: 'SoloPersonal' });
    const b = await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title: 'SoloTrabajo' });
    store.ftsResults = [{ id: a.id, score: 1 }, { id: b.id, score: 0.5 }];
    const search = vi.spyOn(store, 'fullTextSearch');
    const res = await app.request('/api/search?q=notas&scope=work', authed());
    expect(await res.json()).toMatchObject({items:[{id:b.id}]});
    expect(search).toHaveBeenCalledWith('notas', expect.any(Number), 'work');
    const answer = await app.request('/api/ask', authed(json('POST',{question:'notas sobre viajes',area:'personal'})));
    expect(await answer.json()).toMatchObject({sources:[{id:a.id}]});
    expect(ai.answerCalls[0]?.user).toContain('SoloPersonal');
    expect(ai.answerCalls[0]?.user).not.toContain('SoloTrabajo');
    expect((await app.request('/api/search?q=notas&scope=typo',authed())).status).toBe(400);
  });

  it('preguntar (RAG) excluye ítems #privado con IA externa', async () => {
    const { app, store, ai } = setup({ mode: 'token', token: TOKEN });
    const cap = await store.createCapture({ source: 'web', external_message_ids: [], raw_text: 'clave', forwarded_meta: { overrides: { isPrivate: true } } }, []);
    const priv = await store.insertItem({ scope: 'personal', kind: 'note', status: 'open', title: 'Secreto', capture_id: cap.id });
    const pub = await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title: 'Público' });
    store.ftsResults = [
      { id: priv.id, score: 1 },
      { id: pub.id, score: 0.5 },
    ];
    const res = await app.request('/api/ask', authed(json('POST', { question: '¿qué tengo?' })));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { answer: string; sources: Array<{ n: number; id: string; title: string }> };
    expect(body.answer).toBe('respuesta [1]');
    expect(body.sources).toEqual([expect.objectContaining({ n: 1, id: pub.id, title: 'Público' })]);
    const prompt = ai.answerCalls[0];
    expect(prompt?.user).toContain('Público');
    expect(prompt?.user).not.toContain('Secreto');

    // Con IA local, los privados sí participan
    ai.isLocal = true;
    const local = (await (await app.request('/api/ask', authed(json('POST', { question: '¿qué tengo?' })))).json()) as { sources: unknown[] };
    expect(local.sources).toHaveLength(2);
    expect((await app.request('/api/ask', authed(json('POST', { question: '' })))).status).toBe(400);
  });

  it('proyectos: listar y crear con slug', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const res = await app.request('/api/projects', authed(json('POST', { scope: 'work', name: 'Cliente Ñandú', aliases: ['ÑAN', ' nan '] })));
    expect(res.status).toBe(201);
    const { project } = (await res.json()) as { project: { slug: string; aliases: string[] } };
    expect(project.slug).toBe('cliente-nandu');
    expect(project.aliases).toEqual(['ñan', 'nan']);
    expect(store.projects).toHaveLength(1);
    expect(((await (await app.request('/api/projects', authed())).json()) as { projects: unknown[] }).projects).toHaveLength(1);
    expect((await app.request('/api/projects', authed(json('POST', { scope: 'work', name: '!!!' })))).status).toBe(400);
    expect((await app.request('/api/projects', authed(json('POST', { scope: 'otro', name: 'X' })))).status).toBe(400);
  });

  it('proyectos: GET filtra archivados salvo includeInactive=true', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const a = await store.createProject({ scope: 'work', name: 'Activo', slug: 'activo', aliases: [] });
    const b = await store.createProject({ scope: 'personal', name: 'Viejo', slug: 'viejo', aliases: [] });
    await store.updateProject(b.id, { is_active: false });
    type List = { projects: Array<{ id: string; is_active: boolean }> };
    const active = (await (await app.request('/api/projects', authed())).json()) as List;
    expect(active.projects.map((p) => p.id)).toEqual([a.id]);
    const all = (await (await app.request('/api/projects?includeInactive=true', authed())).json()) as List;
    expect(all.projects.map((p) => p.id).sort()).toEqual([a.id, b.id].sort());
    expect(all.projects.find((p) => p.id === b.id)?.is_active).toBe(false);
  });

  it('proyectos: PATCH edita, normaliza alias, archiva y reactiva', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const p = await store.createProject({ scope: 'work', name: 'Viejo', slug: 'viejo', aliases: ['x'] });
    type One = { project: { name: string; slug: string; scope: string; aliases: string[]; description: string | null; is_active: boolean } };
    const res = await app.request(
      `/api/projects/${p.id}`,
      authed(json('PATCH', { name: '  Nuevo  ', scope: 'personal', aliases: [' Foo ', 'FOO', 'bar', '  '], description: ' Desc ' })),
    );
    expect(res.status).toBe(200);
    const { project } = (await res.json()) as One;
    expect(project).toMatchObject({ name: 'Nuevo', slug: 'viejo', scope: 'personal', aliases: ['foo', 'bar'], description: 'Desc', is_active: true });

    const archived = (await (await app.request(`/api/projects/${p.id}`, authed(json('PATCH', { is_active: false })))).json()) as One;
    expect(archived.project.is_active).toBe(false);
    expect(await store.listProjects(true)).toHaveLength(0);
    const back = (await (await app.request(`/api/projects/${p.id}`, authed(json('PATCH', { is_active: true })))).json()) as One;
    expect(back.project.is_active).toBe(true);
    expect(back.project.name).toBe('Nuevo');

    const cleared = (await (await app.request(`/api/projects/${p.id}`, authed(json('PATCH', { description: null })))).json()) as One;
    expect(cleared.project.description).toBeNull();
  });

  it('proyectos: PATCH valida id, campos, existencia y CSRF', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const p = await store.createProject({ scope: 'work', name: 'P', slug: 'p', aliases: [] });
    expect((await app.request('/api/projects/no-uuid', authed(json('PATCH', { name: 'X' })))).status).toBe(400);
    expect((await app.request(`/api/projects/${p.id}`, authed(json('PATCH', { slug: 'otro' })))).status).toBe(400);
    expect((await app.request(`/api/projects/${p.id}`, authed(json('PATCH', { scope: 'otro' })))).status).toBe(400);
    expect((await app.request(`/api/projects/${p.id}`, authed(json('PATCH', { name: '   ' })))).status).toBe(400);
    expect(
      (await app.request('/api/projects/00000000-0000-4000-8000-000000000000', authed(json('PATCH', { name: 'X' })))).status,
    ).toBe(404);
    const csrf = await app.request(`/api/projects/${p.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_active: false }),
      headers: { cookie: COOKIE, 'Content-Type': 'application/json' },
    });
    expect(csrf.status).toBe(403);
    expect((await store.getProject(p.id))?.is_active).toBe(true);
    expect((await store.getProject(p.id))?.slug).toBe('p');
  });

  it('silencio: setea y limpia muted_until', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const on = (await (await app.request('/api/silence', authed(json('POST', { hours: 2 })))).json()) as { mutedUntil: string };
    expect(on.mutedUntil).toBe('2026-12-15T15:00:00.000Z');
    expect(await store.getSetting(MUTED_UNTIL_KEY)).toBe('2026-12-15T15:00:00.000Z');
    const off = (await (await app.request('/api/silence', authed(json('POST', { hours: 0 })))).json()) as { mutedUntil: null };
    expect(off.mutedUntil).toBeNull();
    expect(await store.getSetting(MUTED_UNTIL_KEY)).toBeNull();
    expect((await app.request('/api/silence', authed(json('POST', { hours: 999 })))).status).toBe(400);
  });

  it('archivos adjuntos: sirve dentro de DATA_DIR, neutraliza HTML y bloquea path traversal', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const cap = await store.createCapture({ source: 'telegram', external_message_ids: [], raw_text: null, forwarded_meta: {} }, [
      { kind: 'pdf', storage_path: 'uploads/2026/12/factura.pdf', mime_type: 'application/pdf', original_filename: 'factura "final".pdf' },
      { kind: 'file', storage_path: 'uploads/2026/12/pagina.html', mime_type: 'text/html', original_filename: 'pagina.html' },
      { kind: 'file', storage_path: '../../../../etc/passwd', mime_type: 'text/plain' },
      { kind: 'file', storage_path: 'uploads/no-existe.bin' },
    ]);
    const [pdf, html, evil, missing] = await store.listAttachments(cap.id);

    const ok = await app.request(`/api/attachments/${pdf!.id}/file`, authed());
    expect(ok.status).toBe(200);
    expect(ok.headers.get('content-type')).toBe('application/pdf');
    expect(ok.headers.get('x-content-type-options')).toBe('nosniff');
    expect(ok.headers.get('content-disposition')).toBe('inline; filename="factura _final_.pdf"');
    expect(await ok.text()).toBe('%PDF-1.4 prueba');

    const neutral = await app.request(`/api/attachments/${html!.id}/file`, authed());
    expect(neutral.status).toBe(200);
    expect(neutral.headers.get('content-type')).toBe('application/octet-stream');
    expect(neutral.headers.get('content-disposition')).toMatch(/^attachment;/);

    expect((await app.request(`/api/attachments/${evil!.id}/file`, authed())).status).toBe(400);
    expect((await app.request(`/api/attachments/${missing!.id}/file`, authed())).status).toBe(404);
    expect((await app.request('/api/attachments/..%2F..%2Fetc/file', authed())).status).toBe(400);
    expect((await app.request(`/api/attachments/${pdf!.id}/file`)).status).toBe(401);
  });

  it('el webhook de Telegram no queda detrás de la auth web', async () => {
    const store = new FakeStore();
    const web: WebServices = {
      auth: createWebAuthenticator({ mode: 'token', token: TOKEN }),
      store,
      ai: new FakeAi(),
      messenger: new FakeMessenger(),
      logger: silentLogger,
      config: { timezone: TZ, confidenceThreshold: 0.75, dataDir },
      enqueueCapture: async () => null,
      now: () => NOW,
    };
    const { Bot } = await import('grammy');
    const bot = new Bot('123456:TEST-token-for-unit-tests', { botInfo: { id: 1, is_bot: true, first_name: 'Silo', username: 'silo_bot', can_join_groups: false, can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false } as never });
    const app = buildApp({ db: async () => true, queue: async () => true }, { startedAt: NOW, version: 't', web, webhook: { bot, path: '/telegram/webhook', secret: 'secreto-webhook' } });
    const res = await app.request('/telegram/webhook', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
    expect(res.status).toBe(401); // lo rechaza grammy por secretToken, no la auth web
  });
});

describe('Web App · modo cloudflare', () => {
  const key = makeKeyPair('cf-1');
  const jwt = () =>
    signJwt(key.privateKey, 'cf-1', {
      iss: `https://${TEAM}`,
      aud: [AUD],
      exp: Math.floor(Date.now() / 1000) + 600,
      email: 'yo@example.com',
    });
  const cfAuth: WebAuthConfig = { mode: 'cloudflare', cloudflare: { teamDomain: TEAM, aud: AUD, allowedEmails: ['yo@example.com'], getKeys: async () => [key.jwk] } };

  it('sin JWT: shell y API 401, /health 200', async () => {
    const { app } = setup(cfAuth);
    expect((await app.request('/')).status).toBe(401);
    expect((await app.request('/sw.js')).status).toBe(401);
    expect((await app.request('/icon.svg')).status).toBe(401);
    expect((await app.request('/api/overview')).status).toBe(401);
    expect((await app.request('/api/overview', { headers: { 'Cf-Access-Jwt-Assertion': 'basura.basura.basura' } })).status).toBe(401);
    expect((await app.request('/health')).status).toBe(200);
  });

  it('assets hasheados: fail-closed sin JWT o con JWT inválido (antes de validar la ruta)', async () => {
    const { app } = setup(cfAuth);
    const html = await (await app.request('/', { headers: { 'Cf-Access-Jwt-Assertion': jwt() } })).text();
    const js = /src="(\/assets\/index-[\w-]+\.js)"/.exec(html)?.[1];
    expect(js).toBeTruthy();
    expect((await app.request(js!)).status).toBe(401);
    expect((await app.request(js!, { headers: { 'Cf-Access-Jwt-Assertion': 'basura.basura.basura' } })).status).toBe(401);
    expect((await app.request('/assets/..%2F..%2Fpackage.json')).status).toBe(401);
    expect((await app.request('/assets/no-existe.js')).status).toBe(401);
  });

  it('con Cf-Access-Jwt-Assertion válido: 200 en shell y API, email en status', async () => {
    const { app } = setup(cfAuth);
    const headers = { 'Cf-Access-Jwt-Assertion': jwt() };
    const shell = await app.request('/', { headers });
    expect(shell.status).toBe(200);
    expect((await app.request('/api/overview', { headers })).status).toBe(200);
    const js = /src="(\/assets\/index-[\w-]+\.js)"/.exec(await shell.text())?.[1];
    expect((await app.request(js!, { headers })).status).toBe(200);
    expect(await (await app.request('/api/auth/status', { headers })).json()).toEqual({ mode: 'cloudflare', authenticated: true, email: 'yo@example.com' });
    expect((await app.request('/api/auth/login', json('POST', { token: 'x' }))).status).toBe(404);
  });
});

describe('Web App · acciones en lote y revisión semanal', () => {
  type BulkBody = {
    updated: number;
    items: Array<Record<string, unknown>>;
    previous: Array<{ id: string; scope: string; kind: string; status: string; priority: string; project_id: string | null; tags: string[] }>;
    unchanged: number;
    notFound: string[];
  };
  const bulk = (app: ReturnType<typeof setup>['app'], body: unknown) => app.request('/api/items/bulk', authed(json('PATCH', body)));

  it('PATCH /items/bulk: mueve a proyecto heredando ámbito, fusiona/quita tags y devuelve snapshot previous', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const project = await store.createProject({ scope: 'work', name: 'Proyecto Alfa', slug: 'proyecto-alfa', aliases: [] });
    const a = await store.insertItem({ scope: 'personal', kind: 'note', status: 'open', title: 'A', tags: ['Viejo', 'compartido'] });
    const b = await store.insertItem({ scope: 'personal', kind: 'idea', status: 'open', title: 'B', tags: ['otro'] });
    const missing = '00000000-0000-4000-8000-000000000001';

    const res = await bulk(app, {
      ids: [a.id, b.id, a.id.toUpperCase(), missing],
      patch: { project_id: project.id, inherit_project_scope: true, add_tags: ['#Nuevo', 'compartido'], remove_tags: ['VIEJO'] },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as BulkBody;
    expect(body.updated).toBe(2);
    expect(body.notFound).toEqual([missing]);
    const byId = Object.fromEntries(body.items.map((i) => [i.id as string, i]));
    expect(byId[a.id]).toMatchObject({ project_id: project.id, scope: 'work', tags: ['compartido', 'nuevo'] });
    expect(byId[b.id]).toMatchObject({ project_id: project.id, scope: 'work', tags: ['otro', 'nuevo', 'compartido'] });
    expect(body.previous).toEqual(
      expect.arrayContaining([
        { id: a.id, scope: 'personal', kind: 'note', status: 'open', priority: 'normal', project_id: null, tags: ['Viejo', 'compartido'] },
        { id: b.id, scope: 'personal', kind: 'idea', status: 'open', priority: 'normal', project_id: null, tags: ['otro'] },
      ]),
    );
    expect(store.corrections.some((c) => c.item_id === a.id && c.field === 'project_id')).toBe(true);

    // Ámbito explícito gana sobre la herencia.
    const c = await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title: 'C' });
    const explicit = (await (await bulk(app, { ids: [c.id], patch: { project_id: project.id, inherit_project_scope: true, scope: 'personal' } })).json()) as BulkBody;
    expect(explicit.items[0]).toMatchObject({ scope: 'personal', project_id: project.id });

    // Deshacer: restaura el snapshot exacto (tags con mayúsculas incluidas).
    const undo = await bulk(app, { restore: body.previous });
    expect(undo.status).toBe(200);
    expect(((await undo.json()) as BulkBody).updated).toBe(2);
    expect(await store.getItem(a.id)).toMatchObject({ scope: 'personal', project_id: null, tags: ['Viejo', 'compartido'] });
    expect(await store.getItem(b.id)).toMatchObject({ scope: 'personal', project_id: null, tags: ['otro'] });

    // Sin cambios efectivos → updated 0 y previous vacío.
    const noop = (await (await bulk(app, { ids: [a.id], patch: { scope: 'personal' } })).json()) as BulkBody;
    expect(noop).toMatchObject({ updated: 0, unchanged: 1, previous: [] });
  });

  it('PATCH /items/bulk: done completa y archived cancela recordatorios; recibos sólo en lotes chicos', async () => {
    const { app, store, messenger } = setup({ mode: 'token', token: TOKEN });
    const at = new Date('2026-12-16T12:00:00Z');
    const mk = async (title: string) => {
      const item = await store.insertItem({ scope: 'personal', kind: 'task', status: 'open', title, due_at: at, remind_at: at, telegram_chat_id: 42 });
      await store.scheduleReminder(item.id, at);
      return item;
    };
    const x = await mk('X');
    const y = await mk('Y');
    await store.setItemReceipt(x.id, 42, 701);
    await store.setItemReceipt(y.id, 42, 702);

    let res = await bulk(app, { ids: [x.id], patch: { status: 'done' } });
    expect(res.status).toBe(200);
    expect(store.activeReminders(x.id)).toHaveLength(0);
    expect(store.reminders.some((r) => r.item_id === x.id && r.status === 'done')).toBe(true);
    res = await bulk(app, { ids: [y.id], patch: { status: 'archived', priority: 'high' } });
    expect(store.activeReminders(y.id)).toHaveLength(0);
    expect(store.reminders.some((r) => r.item_id === y.id && r.status === 'cancelled')).toBe(true);
    expect(messenger.messages.filter((m) => m.edited).map((m) => m.messageId).sort()).toEqual([701, 702]);

    // Deshacer el archivado reprograma el recordatorio.
    const prev = ((await res.json()) as BulkBody).previous;
    await bulk(app, { restore: prev });
    expect(store.activeReminders(y.id)).toHaveLength(1);

    // Lote con más de 5 recibos: no se edita ningún mensaje de Telegram.
    const many = [];
    for (let n = 0; n < 6; n++) {
      const item = await mk(`M${n}`);
      await store.setItemReceipt(item.id, 42, 800 + n);
      many.push(item.id);
    }
    const before = messenger.messages.length;
    const big = (await (await bulk(app, { ids: many, patch: { kind: 'reminder' } })).json()) as BulkBody;
    expect(big.updated).toBe(6);
    expect(messenger.messages.length).toBe(before);
  });

  it('PATCH /items/bulk: validaciones (400), proyecto/ítems inexistentes (404) y CSRF (403)', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const item = await store.insertItem({ scope: 'personal', kind: 'task', status: 'open', title: 'X' });
    const ghost = '00000000-0000-4000-8000-000000000002';
    expect((await bulk(app, { ids: [], patch: { status: 'done' } })).status).toBe(400);
    expect((await bulk(app, { ids: [item.id], patch: {} })).status).toBe(400);
    expect((await bulk(app, { ids: [item.id], patch: { inherit_project_scope: true } })).status).toBe(400);
    expect((await bulk(app, { ids: [item.id], patch: { title: 'nope' } })).status).toBe(400);
    expect((await bulk(app, { ids: ['zzz'], patch: { status: 'done' } })).status).toBe(400);
    expect((await bulk(app, { ids: Array.from({ length: 101 }, () => item.id), patch: { status: 'done' } })).status).toBe(400);
    expect((await bulk(app, { ids: [item.id], patch: { add_tags: Array.from({ length: 21 }, (_, i) => `t${i}`) } })).status).toBe(400);
    expect((await bulk(app, { ids: [item.id], patch: { status: 'done' }, extra: 1 })).status).toBe(400);
    expect((await bulk(app, { restore: [{ id: item.id, scope: 'work' }] })).status).toBe(400);
    let res = await bulk(app, { ids: [item.id], patch: { project_id: ghost } });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Proyecto inexistente' });
    expect((await bulk(app, { restore: [{ id: item.id, scope: 'work', kind: 'task', status: 'open', priority: 'normal', project_id: ghost, tags: [] }] })).status).toBe(404);
    res = await bulk(app, { ids: [ghost], patch: { status: 'done' } });
    expect(res.status).toBe(404);
    res = await app.request('/api/items/bulk', {
      method: 'PATCH',
      body: JSON.stringify({ ids: [item.id], patch: { status: 'done' } }),
      headers: { cookie: COOKIE, 'Content-Type': 'application/json' },
    });
    expect(res.status).toBe(403);
    expect((await app.request('/api/items/bulk', { ...json('PATCH', { ids: [item.id], patch: { status: 'done' } }), headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' } })).status).toBe(401);
    expect((await store.getItem(item.id))?.status).toBe('open');
  });

  it('GET /review/weekly y POST /review/weekly/complete', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const project = await store.createProject({ scope: 'work', name: 'Proyecto Alfa', slug: 'proyecto-alfa', aliases: [] });
    await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 'Vencida', project_id: project.id, due_at: new Date('2026-12-14T12:00:00Z') });
    await store.insertItem({ scope: 'personal', kind: 'note', status: 'open', title: 'Suelta' });
    await store.insertItem({ scope: 'personal', kind: 'task', status: 'done', title: 'Hecha' });

    let res = await app.request('/api/review/weekly', authed());
    expect(res.status).toBe(200);
    const data = (await res.json()) as Record<string, any>;
    expect(data.period).toMatchObject({ until: NOW.toISOString(), days: 7 });
    expect(data.lastReviewedAt).toBeNull();
    expect(data.summary).toMatchObject({ doneThisWeek: 1, overdue: 1, unassigned: 1, totalOpenTasks: 1 });
    expect(data.overdueItems[0].title).toBe('Vencida');
    expect(data.projectHealth[0]).toMatchObject({ slug: 'proyecto-alfa', openTasks: 1, inactiveDays: 0 });

    const work = (await (await app.request('/api/review/weekly?scope=work', authed())).json()) as Record<string, any>;
    expect(work.summary).toMatchObject({ doneThisWeek: 0, unassigned: 0, overdue: 1 });
    expect((await app.request('/api/review/weekly?scope=otro', authed())).status).toBe(400);
    expect((await app.request('/api/review/weekly')).status).toBe(401);

    expect((await app.request('/api/review/weekly/complete', { method: 'POST', headers: { cookie: COOKIE } })).status).toBe(403);
    res = await app.request('/api/review/weekly/complete', authed({ method: 'POST' }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ lastReviewedAt: NOW.toISOString() });
    expect(await store.getSetting('weekly_review_last_at')).toBe(NOW.toISOString());
    const after = (await (await app.request('/api/review/weekly', authed())).json()) as Record<string, any>;
    expect(after.lastReviewedAt).toBe(NOW.toISOString());
  });
});

it('Google vincula la cuenta con PKCE y no expone el token al navegador', async () => {
  vi.stubEnv('GOOGLE_CLIENT_ID','test');
  vi.stubEnv('GOOGLE_CLIENT_SECRET','test');
  vi.stubEnv('GOOGLE_VAULT_KEY',Buffer.alloc(32,7).toString('base64'));
  vi.stubEnv('GOOGLE_REDIRECT_URI','https://silo.gnrx.ar/api/google/callback');
  try {
    const {app}=setup({mode:'token',token:TOKEN});
    const response=await app.request('/api/google/connect',authed(json('POST',{scope:'work',services:['calendar']})));
    const url=new URL((await response.json() as {url:string}).url);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    const callback='/api/google/callback?code=abc&state='+url.searchParams.get('state');
    expect((await app.request(callback,authed())).status).toBe(400);
    const cookie=COOKIE+'; '+response.headers.get('set-cookie')!.split(';')[0];
    vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(Response.json({access_token:'tmp',refresh_token:'hidden',scope:url.searchParams.get('scope')}))
      .mockResolvedValueOnce(Response.json({email_verified:true,sub:'abc',email:'test@example.org'})));
    expect((await app.request(callback,authed({},{cookie}))).status).toBe(302);
    expect((await app.request(callback,authed({},{cookie}))).status).toBe(400);
    expect(await (await app.request('/api/google/accounts',authed())).json()).toEqual({enabled:true,accounts:[{id:'abc',email:'test@example.org',scope:'work',services:['calendar'],calendarWrite:false,gmailWrite:false}]});
    const denied=await app.request('/api/google/create',authed(json('POST',{id:'abc',action:'task',title:'Prueba',confirm:true})));
    expect(denied.status).toBe(403);
    const renew=await app.request('/api/google/renew',authed(json('POST',{id:'abc',write:false})));
    const authorization=new URL((await renew.json() as {url:string}).url);
    expect(authorization.searchParams.get('scope')).not.toContain('tasks.readonly');
    expect(authorization.searchParams.get('scope')).not.toMatch(/gmail|drive/);
    const missing=await app.request('/api/ask',authed(json('POST',{question:'Mails no leídos',area:'work'})));
    expect((await missing.json() as {answer:string}).answer).toContain('sin permiso');
  } finally {vi.unstubAllGlobals();vi.unstubAllEnvs()}
});

it('publica solo las tres páginas informativas con la web habilitada', async () => {
  const { app } = setup({ mode: 'token', token: TOKEN });
  const off = setup({ mode: 'off' }).app;
  for (const url of ['/inicio', '/privacidad', '/terminos']) {
    const response = await app.request(url);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('href="/privacidad"');
    expect((await off.request(url)).status).toBe(404);
  }
  expect((await app.request('/api/items')).status).toBe(401);
});

describe('Permisos de Google por cuenta', () => {
  beforeAll(() => {
    vi.stubEnv('GOOGLE_CLIENT_ID', 'test');
    vi.stubEnv('GOOGLE_CLIENT_SECRET', 'test');
    vi.stubEnv('GOOGLE_VAULT_KEY', Buffer.alloc(32, 7).toString('base64'));
    vi.stubEnv('GOOGLE_REDIRECT_URI', 'https://silo.gnrx.ar/api/google/callback');
  });
  afterAll(() => vi.unstubAllEnvs());

  it('rechaza cruces entre dos cuentas laborales y entre ámbitos antes de llamar a Google', async () => {
    const { app, store } = setup({ mode: 'token', token: TOKEN });
    const { googleOwner, vault } = await import('../src/http/google.js');
    const owner = googleOwner({ method:'token' });
    await store.setSetting(owner, vault(Buffer.alloc(32,7),owner).seal(['a','b'].map(id => ({
      id, email:id+'@example.org', scope:'work', services:['gmail'], gmailWrite:true, refresh:id,
    }))));
    const mock = vi.fn();
    vi.stubGlobal('fetch',mock);
    try {
      for (const [id,scope] of [['a','personal'], ['b','work']]) {
        const body = { id, scope, email:'a@example.org', action:'draft', title:'test', confirm:true };
        expect((await app.request('/api/google/create',authed(json('POST',body)))).status).toBe(403);
        const draft = {accountId:id, scope, account:body.email, messageId:'m', consent:true};
        expect((await app.request('/api/prepare-draft',authed(json('POST',draft)))).status).toBe(404);
      }
      expect(mock).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it.each([[false,false,false], [true,false,false], [false,true,false], [true,true,false], [true,true,true]])(
    'controla eventos %s y borradores %s con denegación parcial %s',
    async (calendarWrite, gmailWrite, partial) => {
      const { app } = setup({ mode: 'token', token: TOKEN });
      const call = (path: string, data: object) => app.request('/api/google/' + path, authed(json('POST', data)));
      const response = await call('connect', { scope: 'personal', services: ['gmail','calendar'], calendarWrite, gmailWrite });
      const params = new URL((await response.json() as {url:string}).url).searchParams;
      const scopes = params.get('scope')!.split(' ');
      expect(scopes.some(s => s.endsWith('/calendar.events'))).toBe(calendarWrite);
      expect(scopes.some(s => s.endsWith('/gmail.compose'))).toBe(gmailWrite);
      expect(scopes.join(' ')).not.toMatch(/drive|tasks/);
      const cookie = COOKIE + '; ' + response.headers.get('set-cookie')!.split(';')[0];
      const mock = vi.fn().mockResolvedValueOnce(Response.json({
        access_token: 'tmp', refresh_token: 'secret', scope: scopes.filter(s => !partial || !s.endsWith('/gmail.compose')).join(' '),
      })).mockResolvedValueOnce(Response.json({email_verified:true,sub:'a',email:'a@example.org'}))
        .mockImplementation(async () => Response.json({access_token:'tmp'}));
      vi.stubGlobal('fetch', mock);
      try {
        expect((await app.request('/api/google/callback?code=c&state=' + params.get('state'), authed({}, {cookie}))).status).toBe(302);
        for (const action of ['event','draft']) {
          const allowed = action === 'event' ? calendarWrite : gmailWrite && !partial;
          const result = await call('create', {id:'a', scope:'personal', email:'a@example.org', action, confirm:true, title:'test', start: NOW.toISOString()});
          expect(result.status).toBe(allowed ? 200 : 403);
        }
        expect(mock).toHaveBeenCalledTimes(2 + 2 * Number(calendarWrite) + 2 * Number(gmailWrite && !partial));
        mock.mockResolvedValueOnce(Response.json({error:'invalid_grant'}, {status:400}));
        expect((await call('check',{id:'a'})).status).toBe(409);
        mock.mockResolvedValueOnce(Response.json({}, {status:503}));
        expect((await call('check',{id:'a'})).status).toBe(502);
        expect((await call('renew',{id:'a',services:['tasks']})).status).toBe(400);
        const renew = await call('renew',{id:'a'});
        expect(new URL((await renew.json() as {url:string}).url).searchParams.get('scope')).toBe(scopes.filter(s => !partial || !s.endsWith('/gmail.compose')).join(' '));
      } finally { vi.unstubAllGlobals(); }
    },
  );
});

it('protege el informe de sistema incluso con la web sin autenticación', async () => {
  const {app} = setup({ mode:'token',token:TOKEN });
  expect((await app.request('/api/system')).status).toBe(401);
  expect((await setup({mode:'none'}).app.request('/api/system')).status).toBe(403);
  const res = await app.request('/api/system',authed());
  expect(res.status).toBe(503);
  expect(res.headers.get('cache-control')).toContain('no-store');
});

it('comparte preguntas de Telegram y web solo en el perfil y el ámbito autorizados', async () => {
  vi.stubEnv('GOOGLE_VAULT_KEY', Buffer.alloc(32, 3).toString('base64'));
  try {
    const {app,store,ai}=setup({mode:'token', token:TOKEN});
    const {memory}=await import('../src/conversation.js');
    const {googleOwner}=await import('../src/http/google.js');
    const url='/api/conversation?area=work';
    expect((await app.request(url)).status).toBe(401);
    expect((await setup({mode:'none'}).app.request(url)).status).toBe(403);
    expect((await app.request('/api/conversation',authed())).status).toBe(400);
    const change=(data:object)=>app.request(url,authed(json('POST',data)));
    expect((await change({action:'preferences',enabled:true,style:'detail'})).status).toBe(200);
    const profile=memory(store,googleOwner({method:'token'}),'work');
    await (await profile.start('Notas sobre facturas','telegram',NOW)).remember('ejemplo','notes');
    const item=await store.insertItem({scope:'work',kind:'note',status:'open',title:'Factura'});
    store.ftsResults=[{id:item.id,score:1}];
    const answer=await app.request('/api/ask',authed(json('POST',{question:'¿Y los plazos?',area:'work'})));
    expect(answer.status).toBe(200);
    expect(ai.answerCalls[0]?.user).toContain('Notas sobre facturas');
    expect(ai.answerCalls[0]?.system).toContain('detalle');
    expect((await profile.read()).turns).toHaveLength(2);
    expect((await app.request(url,authed())).headers.get('cache-control')).toContain('no-store');
    expect(await (await app.request('/api/conversation?area=personal',authed())).text()).not.toContain('facturas');
    await change({action:'clear'});
    expect((await profile.read()).turns).toEqual([]);
  } finally {vi.unstubAllEnvs();}
});

it('combina sin IA, sin caché y valida las fuentes',async()=>{
 const {app,store,ai}=setup({mode:'token',token:TOKEN});
 await store.insertItem({scope:'work',kind:'note',status:'open',title:'Atlas'});
 const ask=(services:string[])=>app.request('/api/ask',authed(json('POST',{area:'work',question:'Estado',combined:{services}})));
 expect((await ask(['notes','notes'])).status).toBe(400);
 const res=await ask(['notes','tasks']);
 expect(res.headers.get('cache-control')).toContain('no-store');
 expect(await res.json()).toMatchObject({references:[{n:1,title:'Atlas'}]});
 expect(ai.answerCalls).toHaveLength(0);
});

it('rechaza proyectos cruzados y exige memoria para las correcciones',async()=>{
 const {app,store}=setup({mode:'token',token:TOKEN});
 const project=await store.createProject({scope:'personal',name:'Demo',slug:'demo',aliases:[]});
 const save=(projectId:string|null)=>app.request('/api/operational',authed(json('POST',{area:'work',scope:'work',key:'a'.repeat(64),priority:'low',status:'resolved',projectId})));
 expect((await save(project.id)).status).toBe(400);
 expect((await save(null)).status).toBe(409);
});
