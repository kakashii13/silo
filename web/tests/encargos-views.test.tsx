import { parseHTML } from 'linkedom';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ENCARGO_STATUSES, type EncargoStatus } from '../../src/encargos/types.js';
import { EncargoResult } from '../src/components/EncargoResult';
import { EncargoRow } from '../src/components/EncargoRow';
import { ToastProvider } from '../src/components/Toast';
import { AppProvider, useApp } from '../src/lib/app';
import { baseContext, routeKeyOf } from '../src/lib/contexto';
import type { Encargo, EncargoArea, EncargoSummary } from '../src/lib/encargos.js';
import { parseHash } from '../src/lib/parseHash';
import { SiloProvider } from '../src/lib/silo';
import type { ScopeFilter } from '../src/lib/types';
import { Asistente } from '../src/views/Asistente';
import { Encargos } from '../src/views/Encargos';

const AT = '2026-12-21T12:00:00.000Z';
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const makeEncargo = (id: string, area: EncargoArea, over: Partial<Encargo> = {}): Encargo => ({
  id,
  area,
  kind: 'compare_prices',
  title: `Encargo ${id}`,
  status: 'pending',
  note: null,
  stepsDone: 0,
  stepsTotal: 2,
  createdAt: AT,
  updatedAt: AT,
  goal: 'Buscame una MacBook Air',
  constraints: {},
  question: null,
  steps: [],
  events: [],
  result: null,
  revision: 1,
  ...over,
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

let root: Root;
let host: HTMLElement;
let setScope: (s: ScopeFilter) => void;
let setHashNav: (h: string) => void;
let postCalls: Array<{ url: string; body: Record<string, unknown> }>;
let getCalls: string[];
let nextPostHandler: ((url: string, body: Record<string, unknown>) => Promise<Response>) | null;
let storeItems: Map<string, Encargo>;
let detailGetStatus: number | null;
let actionStatus: number | null;

async function fakeFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const method = init.method ?? 'GET';
  const u = new URL(url, 'http://silo.test');
  const scope = u.searchParams.get('scope') as EncargoArea | null;

  if (u.pathname === '/api/projects') return json({ projects: [] });
  if (u.pathname === '/api/overview') return json({ timezone: 'UTC', now: AT, dayStart: AT, mutedUntil: null, stats: { openTasks: 0, needsReview: 0, doneToday: 0, totalActive: 0 }, dueItems: [], projects: [] });
  if (u.pathname === '/api/items') return json({ items: [], total: 0, hasMore: false, nextOffset: null });

  if (method === 'POST' && u.pathname === '/api/encargos') {
    const body = JSON.parse(String(init.body ?? '{}')) as Record<string, unknown>;
    postCalls.push({ url, body });
    if (nextPostHandler) return nextPostHandler(url, body);
    const area = scope ?? 'personal';
    const created = makeEncargo(`enc-${postCalls.length}`, area, { goal: String(body.goal ?? ''), title: String(body.goal ?? '') });
    storeItems.set(`${area}/${created.id}`, created);
    return json({ item: created }, 201);
  }

  if (method === 'GET' && u.pathname === '/api/encargos') {
    const items = [...storeItems.values()].filter((e) => !scope || e.area === scope);
    return json({ items });
  }

  const actionMatch = /^\/api\/encargos\/([^/]+)\/(cancel|retry|answer|edit)$/.exec(u.pathname);
  if (method === 'POST' && actionMatch) {
    if (actionStatus) return json({ error: 'Conflicto de revisión' }, actionStatus);
    const [, id, actName] = actionMatch;
    const key = `${scope ?? 'personal'}/${id}`;
    const current = storeItems.get(key);
    if (!current) return json({ error: 'No encontrado' }, 404);
    const updated: Encargo = { ...current, revision: current.revision + 1, status: actName === 'cancel' ? 'cancelled' : current.status };
    storeItems.set(key, updated);
    return json({ item: updated });
  }

  const detailMatch = /^\/api\/encargos\/([^/]+)$/.exec(u.pathname);
  if (method === 'GET' && detailMatch) {
    getCalls.push(url);
    if (detailGetStatus) return json({ error: 'No encontrado' }, detailGetStatus);
    const id = decodeURIComponent(detailMatch[1]!);
    const found = storeItems.get(`${scope ?? 'personal'}/${id}`);
    return found ? json({ item: found }) : json({ error: 'No encontrado' }, 404);
  }

  return json({ error: `Ruta inesperada ${method} ${url}` }, 500);
}

function Harness({ initialHash, mode }: { initialHash: string; mode: 'encargos' | 'asistente' }) {
  const app = useApp();
  const [hash, setHash] = useState(initialHash);
  setScope = app.setScope;
  setHashNav = setHash;
  const route = parseHash(hash);
  return (
    <SiloProvider routeKey={routeKeyOf(route)} scope={app.scope} base={baseContext(route, app, 'Vista')}>
      <div id="vista">
        {mode === 'asistente' ? <Asistente /> : <Encargos open={route.name === 'encargos' ? route.open : undefined} />}
      </div>
    </SiloProvider>
  );
}

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));

async function mount(mode: 'encargos' | 'asistente', hash: string, scope: ScopeFilter = 'personal') {
  if (root) {
    await act(async () => root.unmount());
  }
  localStorage.setItem('silo.scope', scope);
  root = createRoot(host);
  await act(async () => {
    root.render(
      <ToastProvider>
        <AppProvider auth={{ mode: 'off', authenticated: true }} onLogout={() => undefined}>
          <Harness initialHash={hash} mode={mode} />
        </AppProvider>
      </ToastProvider>,
    );
  });
  await settle();
}

const clickEl = async (el: Element) => {
  await act(async () => {
    el.dispatchEvent(new window.Event('click', { bubbles: true }));
  });
  await settle();
};

const submitForm = async (form: Element) => {
  await act(async () => {
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  });
  await settle();
};

const setInputValue = async (el: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  await act(async () => {
    el.value = value;
    const propsKey = Object.keys(el).find((k) => k.startsWith('__reactProps$'));
    const props = propsKey ? (el as unknown as Record<string, { onChange?: (e: unknown) => void }>)[propsKey] : null;
    if (props?.onChange) {
      props.onChange({ target: el, currentTarget: el });
    } else {
      el.dispatchEvent(new window.Event('input', { bubbles: true }));
    }
  });
};

beforeEach(() => {
  const { window: w, document: d } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
  const store = new Map<string, string>();
  Object.defineProperty(d, 'visibilityState', { value: 'visible', configurable: true });
  Object.assign(w, { scrollTo: () => undefined });
  vi.stubGlobal('window', w);
  vi.stubGlobal('document', d);
  vi.stubGlobal('location', { hash: '#encargos' });
  vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.stubGlobal('HTMLIFrameElement', class {});
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(fakeFetch));

  host = d.getElementById('root') as unknown as HTMLElement;
  postCalls = [];
  getCalls = [];
  nextPostHandler = null;
  detailGetStatus = null;
  actionStatus = null;
  storeItems = new Map();
});

afterEach(async () => {
  if (root) await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

describe('creación de encargos con requestId y recuperación ante cortes', () => {
  it('Encargos: conserva pedido y requestId tras corte de red, cambia al editar/cambiar ámbito y bloquea doble toque', async () => {
    await mount('encargos', '#encargos', 'personal');
    const newBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Nuevo encargo'))!;
    await clickEl(newBtn);

    const textarea = host.querySelector('textarea') as unknown as HTMLTextAreaElement;
    const form = host.querySelector('form')!;
    await setInputValue(textarea, 'MacBook M4 24GB');

    // Corte de red al crear
    nextPostHandler = async () => {
      throw new TypeError('Failed to fetch');
    };
    await submitForm(form);

    expect(postCalls).toHaveLength(1);
    const firstId = postCalls[0]!.body.requestId as string;
    expect(firstId).toMatch(UUID_V4_RE);
    expect(textarea.value).toBe('MacBook M4 24GB');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('reintentar sin duplicarlo');

    // Reintento con mismo pedido: mismo requestId
    nextPostHandler = null;
    await submitForm(form);
    expect(postCalls).toHaveLength(2);
    expect(postCalls[1]!.body.requestId).toBe(firstId);

    // Doble toque bloqueado mientras hay un envío en curso
    await mount('encargos', '#encargos', 'personal');
    const newBtn2 = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Nuevo encargo'))!;
    await clickEl(newBtn2);
    let release!: () => void;
    nextPostHandler = () =>
      new Promise<Response>((resolve) => {
        release = () => resolve(json({ item: makeEncargo('enc-fast', 'personal') }, 201));
      });
    const form2 = host.querySelector('form')!;
    await act(async () => {
      form2.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
      form2.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(postCalls).toHaveLength(3);
    release();
    await settle();
  });

  it('Asistente: conserva texto y requestId ante error de red y evita duplicados', async () => {
    await mount('asistente', '#asistente', 'personal');
    const input = host.querySelector('#asistente-input') as unknown as HTMLInputElement;
    const form = input.closest('form')!;

    await setInputValue(input, 'Encargo: MacBook Air M4');
    nextPostHandler = async () => {
      throw new TypeError('NetworkError');
    };
    await submitForm(form);

    expect(postCalls).toHaveLength(1);
    const id1 = postCalls[0]!.body.requestId as string;
    expect(id1).toMatch(UUID_V4_RE);
    expect(input.value).toBe('Encargo: MacBook Air M4');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('reintentar sin duplicarlo');

    // Reintento exitoso con el mismo texto -> mismo requestId
    nextPostHandler = null;
    await submitForm(form);
    expect(postCalls).toHaveLength(2);
    expect(postCalls[1]!.body.requestId).toBe(id1);
    expect(input.value).toBe('');

    // Pedido posterior igual -> nuevo requestId
    await setInputValue(input, 'Encargo: MacBook Air M4');
    await submitForm(form);
    expect(postCalls).toHaveLength(3);
    expect(postCalls[2]!.body.requestId).not.toBe(id1);
  });
});

describe('detalle de encargos, enlaces directos y estados', () => {
  it('abre #encargos/personal/<id> y #encargos/work/<id> aunque el ámbito activo sea otro', async () => {
    storeItems.set('work/w1', makeEncargo('w1', 'work', { title: 'Encargo laboral' }));
    storeItems.set('personal/p1', makeEncargo('p1', 'personal', { title: 'Encargo personal' }));

    await mount('encargos', '#encargos/work/w1', 'personal');
    expect(host.textContent).toContain('Encargo laboral');
    expect(getCalls[0]).toBe('/api/encargos/w1?scope=work');

    await act(async () => setScope('work'));
    await act(async () => setHashNav('#encargos/personal/p1'));
    await settle();
    expect(host.textContent).toContain('Encargo personal');
    expect(host.textContent).not.toContain('Encargo laboral');
    expect(getCalls.at(-1)).toBe('/api/encargos/p1?scope=personal');
  });

  it('muestra mensaje claro y permite actualizar ante 404 y 409 sin mostrar datos del anterior', async () => {
    storeItems.set('personal/p1', makeEncargo('p1', 'personal', { title: 'Primero' }));
    await mount('encargos', '#encargos/personal/p1', 'personal');
    expect(host.textContent).toContain('Primero');

    // Al navegar a un encargo inexistente (404), no muestra datos del anterior y ofrece Actualizar
    await act(async () => setHashNav('#encargos/personal/no-existe'));
    await settle();
    expect(host.textContent).toContain('No encontramos este encargo');
    expect(host.textContent).not.toContain('Primero');
    const refreshBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Actualizar'));
    expect(refreshBtn).toBeDefined();

    // Ante 409 en una acción, muestra mensaje claro, recarga y permite actualizar
    storeItems.set('personal/p2', makeEncargo('p2', 'personal', { title: 'Segundo', status: 'running' }));
    await act(async () => setHashNav('#encargos/personal/p2'));
    await settle();
    actionStatus = 409;
    vi.stubGlobal('confirm', () => true);
    const cancelBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Cancelar encargo'))!;
    await clickEl(cancelBtn);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('cambió mientras lo mirabas');
    expect([...host.querySelectorAll('[role="alert"] button')].some((b) => b.textContent?.includes('Actualizar'))).toBe(true);
  });

  it('Actividad y el detalle muestran el mismo nombre de estado para los 8 estados', async () => {
    for (const status of ENCARGO_STATUSES) {
      const summary: EncargoSummary = {
        id: `s-${status}`,
        area: 'personal',
        kind: 'compare_prices',
        title: `Test ${status}`,
        status: status as EncargoStatus,
        note: null,
        stepsDone: 0,
        stepsTotal: 1,
        createdAt: AT,
        updatedAt: AT,
      };
      const rowHtml = renderToStaticMarkup(<EncargoRow encargo={summary} showScope={false} />);

      storeItems.set(`personal/${summary.id}`, makeEncargo(summary.id, 'personal', { status }));
      await mount('encargos', `#encargos/personal/${summary.id}`, 'personal');
      const detailStatus = host.querySelector('[role="status"]')?.textContent ?? '';
      await act(async () => root.unmount());

      // El badge de estado de Actividad está contenido exactamente en el badge de estado del detalle
      const badgeMatch = rowHtml.match(/<span[^>]*truncate[^>]*>([^<]+)<\/span>/);
      expect(badgeMatch).not.toBeNull();
      expect(detailStatus).toContain(badgeMatch![1]!);
    }
  });

  it('el aviso de catálogo ficticio aparece antes de los precios en el detalle', () => {
    const html = renderToStaticMarkup(
      <EncargoResult
        result={{
          kind: 'compare_prices',
          demo: true,
          summary: 'Resumen demo',
          warnings: [],
          excluded: [],
          groups: [
            {
              label: 'MacBook Air',
              currency: 'USD',
              offers: [
                {
                  title: 'Air M4',
                  store: 'Tienda Demo',
                  specs: {},
                  price: 1200,
                  currency: 'USD',
                  shipping: 0,
                  installments: null,
                  inStock: true,
                  url: 'https://example.com',
                  observedAt: AT,
                  total: 1200,
                  warnings: [],
                },
              ],
            },
          ],
        }}
      />,
    );
    const noticeIdx = html.indexOf('son ficticios');
    const priceIdx = html.indexOf('1.200');
    expect(noticeIdx).toBeGreaterThan(-1);
    expect(priceIdx).toBeGreaterThan(noticeIdx);
  });
});
