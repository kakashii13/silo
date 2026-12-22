// Monta la vista real sobre linkedom con la API simulada en fetch. Ningún pedido sale de la prueba.
import { parseHTML } from 'linkedom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ENCARGO_STATUSES, type EncargoStatus } from '../../src/encargos/types.js';
import { ToastProvider } from '../src/components/Toast';
import { encargoGroup, ENCARGOS_LIMIT, groupsFor } from '../src/lib/actividad';
import { AppProvider, useApp } from '../src/lib/app';
import type { EncargoArea, EncargoSummary } from '../src/lib/encargos.js';
import type { Item, ItemStatus, Scope, ScopeFilter } from '../src/lib/types';
import { Actividad } from '../src/views/Actividad';

const AT = '2026-12-20T12:00:00.000Z';
const task = (n: number, title: string, scope: Scope, status: ItemStatus): Item => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, capture_id: null, scope, kind: 'task', status, title, summary: null, body_md: null, project_id: null,
  tags: [], people: [], priority: 'normal', due_at: null, remind_at: null, confidence: null, created_at: AT, updated_at: AT,
});
const encargo = (id: string, title: string, area: EncargoArea, status: EncargoStatus): EncargoSummary => ({
  id, area, kind: 'compare_prices', title, status, note: null, stepsDone: 1, stepsTotal: 3, createdAt: AT, updatedAt: AT,
});

let tasks: Item[];
let encargos: EncargoSummary[];
/** Prefijo de ruta → código de error. */
let broken: Record<string, number>;
let calls: Array<{ method: string; url: string }>;
let hold: ((url: string) => Promise<void> | undefined) | null;
let root: Root;
let host: HTMLElement;
let setScope: (s: ScopeFilter) => void;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
async function fakeFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const method = init.method ?? 'GET';
  calls.push({ method, url });
  await hold?.(url);
  const bad = Object.keys(broken).find((p) => url.startsWith(p));
  if (bad) return json({ error: 'Servicio caído' }, broken[bad]);
  const u = new URL(url, 'http://silo.test');
  const scope = u.searchParams.get('scope');
  if (u.pathname === '/api/projects') return json({ projects: [] });
  if (u.pathname === '/api/overview') return json({ timezone: 'UTC', mutedUntil: null, stats: { needsReview: 0 } });
  if (u.pathname === '/api/encargos') return json({ items: encargos.filter((e) => e.area === scope) });
  if (u.pathname === '/api/items') {
    const all = tasks.filter((t) => t.status === u.searchParams.get('status') && (!scope || t.scope === scope));
    const from = Number(u.searchParams.get('offset'));
    const items = all.slice(from, from + Number(u.searchParams.get('limit')));
    return json({ items, total: all.length, hasMore: from + items.length < all.length, nextOffset: null });
  }
  const patched = method === 'PATCH' && tasks.find((t) => u.pathname === `/api/items/${t.id}`);
  if (patched) {
    Object.assign(patched, JSON.parse(String(init.body)));
    return json({ item: patched, changed: ['status'], gcalUrl: null });
  }
  return json({ error: `Ruta inesperada ${method} ${url}` }, 500);
}

function Capture() {
  setScope = useApp().setScope;
  return null;
}
const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
async function mount(scope: ScopeFilter = 'all') {
  localStorage.setItem('silo.scope', scope);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <ToastProvider>
        <AppProvider auth={{ mode: 'off', authenticated: true }} onLogout={() => undefined}>
          <Capture />
          <Actividad />
        </AppProvider>
      </ToastProvider>,
    );
  });
  await settle();
}
const text = () => host.textContent ?? '';
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').startsWith(label))!;
const click = async (el: Element) => {
  await act(async () => void el.dispatchEvent(new window.Event('click', { bubbles: true })));
  await settle();
};
const section = (label: string) => host.querySelector(`section[aria-label="${label}"]`)?.textContent ?? '';
const urls = (path: string) => calls.filter((c) => c.url.startsWith(path)).map((c) => c.url);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const { window: w, document: d } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  const store = new Map<string, string>();
  Object.defineProperty(d, 'visibilityState', { value: 'visible', configurable: true });
  vi.stubGlobal('window', w);
  vi.stubGlobal('document', d);
  vi.stubGlobal('location', { hash: '#actividad' });
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  vi.stubGlobal('HTMLIFrameElement', class {});
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // linkedom reenvía los temporizadores a globalThis: se fijan los simulados.
  Object.assign(w, { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout });
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  host = d.getElementById('root') as unknown as HTMLElement;
  calls = [];
  broken = {};
  hold = null;
  tasks = [task(1, 'Llamar', 'personal', 'open'), task(2, 'Informe', 'work', 'open'), task(3, 'Confirmar', 'personal', 'needs_review'), task(4, 'Pagado', 'work', 'done')];
  encargos = [
    encargo('e1', 'Espera', 'personal', 'waiting'),
    encargo('e2', 'Buscando', 'work', 'running'),
    encargo('e3', 'Fallido', 'work', 'failed'),
    encargo('e4', 'Comparado', 'personal', 'done'),
    encargo('e5', 'Anulado', 'personal', 'cancelled'),
  ];
});
afterEach(async () => {
  // El filtro se recuerda entre montajes: se deja como al inicio.
  await click(button('Todo'));
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('Actividad', () => {
  it('ubica cada estado en un solo grupo y lo muestra en Todo', async () => {
    expect(Object.fromEntries(ENCARGO_STATUSES.map((s) => [s, encargoGroup(s)]))).toEqual({
      pending: 'running', running: 'running', verifying: 'running', waiting: 'turn', blocked: 'turn', failed: 'turn', done: 'done', cancelled: 'cancelled',
    });
    for (const s of ENCARGO_STATUSES) expect(groupsFor('all')).toContain(encargoGroup(s));
    await mount();
    for (const t of ['Espera', 'Fallido', 'Confirmar']) expect(section('Tu turno')).toContain(t);
    expect(section('En curso')).toContain('Buscando');
    expect(section('Mi tarea')).toMatch(/Llamar.*Informe/);
    expect(section('Hecho')).toMatch(/Comparado.*Pagado/);
    expect(section('Hecho')).not.toContain('Anulado');
    expect(section('Cancelado')).toContain('Anulado');
  });

  it('filtra e informa el filtro activo y su cantidad', async () => {
    await mount();
    const turn = button('Tu turno');
    expect(turn.textContent).toBe('Tu turno3');
    await click(turn);
    expect(turn.getAttribute('aria-pressed')).toBe('true');
    expect(button('Todo').getAttribute('aria-pressed')).toBe('false');
    expect(text()).toContain('Espera');
    expect(text()).not.toContain('Llamar');
    await click(button('Mi tarea'));
    expect(text()).toContain('Llamar');
    expect(text()).not.toContain('Espera');
    // Volver de un detalle conserva el filtro.
    await act(async () => root.unmount());
    await mount();
    expect(button('Mi tarea').getAttribute('aria-pressed')).toBe('true');
  });

  it('enlaza al detalle existente de encargos y tareas', async () => {
    await mount();
    const hrefs = [...host.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).toContain('#encargos/personal/e1?desde=actividad');
    expect(hrefs).toContain('#encargos/work/e2?desde=actividad');
    await click(host.querySelector(`[data-id="${tasks[0]!.id}"] [role="link"]`)!);
    expect(location.hash).toBe(`#item/${tasks[0]!.id}`);
  });

  it('pide sólo el ámbito elegido y al cambiarlo no deja datos del anterior', async () => {
    await mount('personal');
    expect(urls('/api/encargos')).toEqual(['/api/encargos?scope=personal']);
    expect(urls('/api/items').every((u) => u.includes('scope=personal'))).toBe(true);
    expect(text()).not.toMatch(/Informe|Buscando/);

    let release = () => undefined as void;
    const gate = new Promise<void>((r) => (release = r));
    hold = () => gate;
    await act(async () => setScope('work'));
    expect(text()).not.toMatch(/Llamar|Espera/);
    expect(text()).toContain('Cargando actividad');
    release();
    await settle();
    expect(text()).toMatch(/Buscando.*Informe/);
    expect(text()).not.toMatch(/Llamar|Espera/);
  });

  it('en Todo consulta los dos ámbitos de encargos por separado', async () => {
    await mount();
    expect(urls('/api/encargos').sort()).toEqual(['/api/encargos?scope=personal', '/api/encargos?scope=work']);
    expect(urls('/api/items').some((u) => u.includes('scope='))).toBe(false);
  });

  it('sigue el estado de los encargos sin recargar la página', async () => {
    await mount();
    encargos = encargos.map((e) => (e.id === 'e2' ? { ...e, status: 'done' } : e));
    await settle(3_000);
    expect(section('En curso')).toBe('');
    expect(section('Hecho')).toContain('Buscando');
  });

  it('Actualizar vuelve a pedir tareas y encargos', async () => {
    await mount();
    tasks.push(task(9, 'Desde Telegram', 'personal', 'open'));
    calls = [];
    await click(button('Actualizar'));
    expect(text()).toContain('Desde Telegram');
    expect(urls('/api/items')).toHaveLength(3);
    expect(urls('/api/encargos')).toHaveLength(2);
  });

  it('marca una tarea como hecha en el ítem existente, sin crear nada', async () => {
    await mount();
    await click(host.querySelector(`[data-id="${tasks[0]!.id}"] button[aria-label="Marcar hecho"]`)!);
    await settle(200);
    expect(section('Mi tarea')).not.toContain('Llamar');
    expect(section('Hecho')).toContain('Llamar');
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([{ method: 'PATCH', url: `/api/items/${tasks[0]!.id}` }]);
  });

  it('un encargo caído no oculta las tareas ni simula estar vacío', async () => {
    broken = { '/api/encargos': 503 };
    await mount();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('No se pudieron cargar los encargos: Servicio caído');
    expect(text()).toContain('Llamar');
    expect(button('Tu turno').textContent).toBe('Tu turno');
    await click(button('En curso'));
    expect(text()).not.toContain('Todo despejado');
    broken = {};
    await click(button('Reintentar'));
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(text()).toContain('Buscando');
  });

  it('informa el ámbito que falló y conserva el otro', async () => {
    broken = { '/api/encargos?scope=work': 500 };
    await mount();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('los encargos de Trabajo');
    expect(text()).toContain('Espera');
  });

  it('un error de tareas conserva lo visto y lo avisa', async () => {
    await mount();
    broken = { '/api/items': 500 };
    await click(button('Actualizar'));
    expect(text()).toContain('Lo que ves puede estar desactualizado');
    expect(text()).toContain('Llamar');
  });

  it('sin datos lo dice, y no ofrece delegar', async () => {
    tasks = [];
    encargos = [];
    await mount();
    expect(text()).toContain('Todavía no hay actividad');
    await click(button('En curso'));
    expect(text()).toContain('Todo despejado en este filtro');
    expect(button('Delegar')).toBeUndefined();
    expect(text()).toContain('todavía no se pueden delegar');
  });

  it('pagina las tareas y avisa cuando los encargos llegan al tope', async () => {
    tasks = Array.from({ length: 31 }, (_, i) => task(i + 1, `T${i + 1}.`, 'work', 'open'));
    encargos = Array.from({ length: ENCARGOS_LIMIT }, (_, i) => encargo(`w${i}`, `E${i}`, 'work', 'done'));
    await mount('work');
    expect(text()).toContain('Mostrando 30 de 31');
    expect(text()).toContain(`últimos ${ENCARGOS_LIMIT} encargos creados en Trabajo`);
    await click(button('Cargar más'));
    expect(text()).toContain('T31.');
  });
});
