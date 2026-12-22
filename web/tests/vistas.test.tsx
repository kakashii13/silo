// Monta las vistas V3 reales sobre linkedom con la API simulada en fetch: contexto registrado, ámbito, errores y estados vacíos.
import { parseHTML } from 'linkedom';
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SiloLauncher, SiloPanel } from '../src/components/SiloPanel';
import { ToastProvider } from '../src/components/Toast';
import { AppProvider, useApp } from '../src/lib/app';
import { baseContext, routeKeyOf } from '../src/lib/contexto';
import { parseHash } from '../src/lib/parseHash';
import { SiloProvider } from '../src/lib/silo';
import type { Item, Project, Scope, ScopeFilter } from '../src/lib/types';
import { Encargos } from '../src/views/Encargos';
import { Hoy } from '../src/views/Hoy';
import { ItemPage } from '../src/views/ItemPage';
import { Tareas } from '../src/views/Pendientes';
import { Proyecto } from '../src/views/Proyecto';
import { Revisar } from '../src/views/Revisar';
import { Semanal } from '../src/views/Semanal';

const AT = '2026-12-20T12:00:00.000Z';
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const item = (n: number, title: string, scope: Scope, over: Partial<Item> = {}): Item => ({
  id: uuid(n), capture_id: null, scope, kind: 'task', status: 'open', title, summary: null, body_md: null, project_id: null, tags: [], people: [], priority: 'normal',
  due_at: null, remind_at: null, confidence: null, created_at: AT, updated_at: AT, ...over,
});
const project = (n: number, name: string, scope: Scope, over: Partial<Project> = {}): Project => ({
  id: uuid(900 + n), slug: name.toLowerCase(), name, scope, description: null, aliases: [], is_active: true, created_at: AT, counts: { openTasks: 2, knowledge: 7, totalActive: 9 }, ...over,
});
const VIAJE = project(1, 'Viaje', 'personal');
const VIEJO = project(2, 'Viejo', 'work', { is_active: false });

let items: Item[];
let broken: string[];
let calls: string[];
let root: Root;
let host: HTMLElement;
let nav: (hash: string) => void;
let setScope: (s: ScopeFilter) => void;

const encargo = {
  id: 'e1', area: 'work', kind: 'compare_prices', title: 'Comparar notebooks', status: 'waiting', note: 'Espera tu respuesta', stepsDone: 0, stepsTotal: 1, createdAt: AT, updatedAt: AT,
  goal: 'Buscá', constraints: {}, question: '¿En qué moneda?', steps: [{ key: 'a', title: 'Buscar', status: 'pending', detail: null, startedAt: null, finishedAt: null }], events: [], result: null, revision: 1,
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
async function fakeFetch(url: string): Promise<Response> {
  calls.push(url);
  const u = new URL(url, 'http://silo.test');
  const q = u.searchParams;
  if (broken.some((b) => url.includes(b))) return json({ error: 'Servicio caído' }, 503);
  const scope = q.get('scope');
  const mine = items.filter((i) => !scope || i.scope === scope);
  if (u.pathname === '/api/projects') return json({ projects: q.has('includeInactive') ? [VIAJE, VIEJO] : [VIAJE], unassignedCounts: { openTasks: 0, knowledge: 0, totalActive: 41 } });
  if (u.pathname === '/api/overview') return json({ timezone: 'UTC', now: AT, dayStart: '2026-12-20T00:00:00.000Z', mutedUntil: null, stats: { openTasks: 77, needsReview: 66, doneToday: 55, totalActive: 88 }, dueItems: mine.filter((i) => i.due_at), projects: [VIAJE] });
  if (u.pathname === '/api/facets') return json({ tags: [], people: [] });
  if (u.pathname === '/api/review/weekly')
    return json({
      period: { since: AT, until: AT, days: 7 }, lastReviewedAt: null, doneItems: [], stalledItems: [], needsReviewItems: [], unassignedItems: [], projectHealth: [], overdueItems: mine,
      summary: { doneThisWeek: 3, createdThisWeek: 4, overdue: 45, stalled: 0, needsReview: 0, unassigned: 0, totalOpenTasks: 5 },
    });
  if (u.pathname === '/api/encargos/e1') return json({ item: encargo });
  if (u.pathname.startsWith('/api/items/')) {
    const found = items.find((i) => u.pathname.endsWith(i.id));
    return found ? json({ item: found, attachments: [], isPrivate: false, gcalUrl: null, related: [] }) : json({ error: 'No encontrado' }, 404);
  }
  if (u.pathname === '/api/items') {
    const status = q.get('view') === 'revisar' ? 'needs_review' : (q.get('status') ?? 'open');
    const all = mine.filter((i) => (status === 'active' ? i.status !== 'done' : i.status === status) && (!q.get('projectId') || i.project_id === q.get('projectId')));
    return json({ items: all.slice(0, Number(q.get('limit'))), total: all.length, hasMore: false, nextOffset: null });
  }
  return json({ error: `Ruta inesperada ${url}` }, 500);
}

function Harness({ first }: { first: string }) {
  const app = useApp();
  const [hash, setHash] = useState(first);
  nav = setHash;
  setScope = app.setScope;
  const route = parseHash(hash);
  const views: Record<string, () => ReactNode> = {
    hoy: () => <Hoy key={app.scope} />,
    tareas: () => <Tareas />,
    revisar: () => <Revisar />,
    semanal: () => <Semanal />,
    proyecto: () => (route.name === 'proyecto' ? <Proyecto slug={route.slug} /> : null),
    item: () => (route.name === 'item' ? <ItemPage id={route.id} /> : null),
    encargos: () => (route.name === 'encargos' ? <Encargos open={route.open} /> : null),
  };
  return (
    <SiloProvider routeKey={routeKeyOf(route)} scope={app.scope} base={baseContext(route, app, 'Vista')}>
      <SiloLauncher />
      <div id="vista">{views[route.name]!()}</div>
      <SiloPanel />
    </SiloProvider>
  );
}
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 15))));
async function mount(hash: string, scope: ScopeFilter = 'all') {
  localStorage.setItem('silo.scope', scope);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <ToastProvider>
        <AppProvider auth={{ mode: 'off', authenticated: true }} onLogout={() => undefined}>
          <Harness first={hash} />
        </AppProvider>
      </ToastProvider>,
    ),
  );
  await settle();
}
const view = () => host.querySelector('#vista')?.textContent ?? '';
const panel = () => host.querySelector('[data-testid="silo-panel"]')?.textContent ?? '';
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').startsWith(label));
const click = async (label: string) => {
  const el = button(label);
  if (!el) throw new Error(`Sin botón ${label}`);
  await act(async () => void el.dispatchEvent(new window.Event('click', { bubbles: true })));
  await settle();
};

beforeEach(() => {
  const { window: w, document: d } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  const store = new Map<string, string>();
  Object.defineProperty(d, 'visibilityState', { value: 'visible', configurable: true });
  Object.assign(w, { scrollTo: () => undefined });
  vi.stubGlobal('window', w);
  vi.stubGlobal('document', d);
  vi.stubGlobal('location', { hash: '#hoy' });
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.stubGlobal('HTMLIFrameElement', class {});
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  host = d.getElementById('root') as unknown as HTMLElement;
  calls = [];
  broken = [];
  items = [
    item(1, 'Reservar hotel', 'personal', { project_id: VIAJE.id, due_at: '2020-01-01T12:00:00.000Z', body_md: '- [ ] Pedir precio\n- [x] Elegir zona' }),
    item(2, 'Informe ajeno', 'work', { project_id: VIAJE.id, due_at: '2020-01-01T12:00:00.000Z' }),
    item(3, 'Captura dudosa', 'personal', { status: 'needs_review' }),
  ];
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('contexto registrado', () => {
  it('proyecto: responde con las tareas cargadas de su ámbito y sin pedir nada', async () => {
    await mount('#proyecto/viaje');
    expect(view()).toMatch(/Reservar hotel.*Informe ajeno/);
    calls = [];
    await click('¿Qué tareas están vencidas?');
    expect(panel()).toContain('Hay 1 tarea vencida.');
    expect(panel()).toContain('Reservar hotel');
    expect(panel()).not.toContain('Informe ajeno');
    expect(calls).toEqual([]);
  });
  it('proyecto: al ver las hechas deja de responder sobre las abiertas', async () => {
    await mount('#proyecto/viaje');
    await click('¿Qué tareas están vencidas?');
    await click('Hechas');
    expect(panel()).not.toContain('Reservar hotel');
    expect(panel()).toContain('¿Cuántas tareas quedan abiertas?');
  });
  it('proyecto de otro ámbito: bloquea el panel y no ofrece preguntar', async () => {
    await mount('#proyecto/viaje', 'work');
    expect(button('¿Qué tareas están vencidas?')).toBeUndefined();
    await click('Silo: consultar');
    expect(panel()).toContain('no pertenece al ámbito Trabajo');
    expect(panel()).not.toMatch(/Viaje|Reservar/);
  });
  it('encargo: usa su ámbito y su pregunta pendiente', async () => {
    await mount('#encargos/work/e1');
    await click('¿En qué estado está?');
    expect(panel()).toContain('Trabajo · Encargo');
    expect(panel()).toContain('Necesita tu respuesta. ¿En qué moneda?');
  });
  it('ítem: responde lo pendiente y al pasar a otro no conserva la conversación', async () => {
    await mount(`#item/${uuid(1)}`);
    await click('¿Qué queda pendiente?');
    expect(panel()).toContain('Queda 1 casilla sin marcar de 2.');
    await act(async () => nav(`#item/${uuid(3)}`));
    await settle();
    expect(panel()).toContain('Captura dudosa');
    expect(panel()).not.toMatch(/Reservar hotel|Pedir precio/);
  });
  it('ítem de otro ámbito: no muestra sus datos en el panel', async () => {
    await mount(`#item/${uuid(1)}`, 'work');
    await click('Silo: consultar');
    expect(panel()).toContain('no pertenece al ámbito Trabajo');
    expect(panel()).not.toContain('Reservar');
  });
});

describe('vistas', () => {
  it('Hoy: con un ámbito elegido no muestra los contadores de los dos', async () => {
    await mount('#hoy', 'personal');
    expect(host.querySelector('section[aria-label="Tareas abiertas"]')?.textContent).toMatch(/^Tareas abiertas1/);
    expect(view()).toContain('1 captura para revisar');
    expect(view()).not.toMatch(/77|66|55|88|41/);
  });
  it('Hoy: si un contador falla lo dice en vez de mostrar cero', async () => {
    broken = ['view=tareas'];
    await mount('#hoy', 'personal');
    expect(host.querySelector('section[aria-label="Tareas abiertas"]')?.textContent).toContain('Sin dato');
  });
  it('Hoy: ofrece reintentar si no carga', async () => {
    broken = ['/overview'];
    await mount('#hoy');
    expect(view()).toContain('No se pudo cargar tu día');
    broken = [];
    await click('Reintentar');
    expect(view()).toContain('77');
  });
  it('Proyecto archivado: muestra su nombre y estado aunque no esté en el menú', async () => {
    await mount('#proyecto/viejo');
    expect(view()).toMatch(/Viejo.*Archivado/);
    expect(view()).toContain('Sin tareas abiertas en este proyecto');
  });
  it('Semanal: avisa cuando la lista está recortada y no conserva datos de otro ámbito', async () => {
    await mount('#semanal', 'personal');
    expect(view()).toContain('Mostrando 2 de 45');
    broken = ['/review/weekly'];
    await act(async () => setScope('work'));
    await settle();
    expect(view()).toContain('No se pudo cargar la revisión');
    expect(view()).not.toContain('Reservar hotel');
  });
  it('Tareas: si falla el cambio de ámbito no deja a la vista las del anterior', async () => {
    await mount('#tareas', 'personal');
    expect(view()).toContain('Reservar hotel');
    broken = ['view=tareas'];
    await act(async () => setScope('work'));
    await settle();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Servicio caído');
    expect(view()).not.toContain('Reservar hotel');
  });
  it('Tareas: los filtros plegados conservan todos los controles', async () => {
    await mount('#tareas');
    expect(host.querySelector('select[aria-label="Período"]')).toBeNull();
    await click('Filtros');
    expect(button('Filtros')!.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('select[aria-label="Período"]')).not.toBeNull();
    for (const t of ['Persona', 'Etiqueta', 'Alta']) expect(view()).toContain(t);
  });
  it('Revisar: no repite en la descripción lo que ya muestran los controles', async () => {
    await mount('#revisar');
    expect(view()).toContain('Captura dudosa');
    expect(host.querySelector('#vista [role="link"]')?.textContent).toBe('Captura dudosa');
    expect(button('Confirmar')).toBeDefined();
  });
});
