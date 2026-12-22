// Panel de Silo sobre linkedom. Cualquier pedido de red que haga el panel hace fallar la prueba.
import { parseHTML } from 'linkedom';
import { act, StrictMode, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SiloAskButton, SiloLauncher, SiloPanel } from '../src/components/SiloPanel';
import { AppProvider, useApp } from '../src/lib/app';
import { answerOf, baseContext, internalHref, matchQuestion, resolveContext, routeKeyOf, threadKey, type SiloContext, type SiloQuestion } from '../src/lib/contexto';
import { parseHash } from '../src/lib/parseHash';
import { SiloProvider, useSiloContext } from '../src/lib/silo';
import type { Project, Scope, ScopeFilter } from '../src/lib/types';

const question = (id: string, label: string, text: string, keywords: string[] = []): SiloQuestion => ({
  id, label, keywords, answer: () => ({ text, facts: [{ label: 'Total', value: '330' }], source: 'Prueba' }),
});
const context = (over: Partial<SiloContext> = {}): SiloContext => ({
  key: 'dic', area: 'personal', title: 'Diciembre', questions: [question('mas', '¿Por qué gasté más?', 'Subió la comida.')], ...over,
});
const project = (n: number, scope: Scope, openTasks: number): Project =>
  ({ id: `p${n}`, slug: `p-${n}`, name: `Proyecto ${n}`, scope, aliases: [], description: null, is_active: true, counts: { openTasks, knowledge: 1, totalActive: openTasks + 1 } }) as unknown as Project;

describe('resolveContext', () => {
  const at = (scope: ScopeFilter, routeKey = 'finanzas') => ({ scope, routeKey, base: null });
  const reg = (c: SiloContext | null, scope: ScopeFilter = 'personal', routeKey = 'finanzas') => ({ routeKey, scope, context: c });

  it('usa la última registración de esta ruta y este ámbito', () => {
    const list = [reg(context()), reg(context({ key: 'detalle' })), reg(null)];
    expect(resolveContext({ ...at('personal'), registrations: list })).toMatchObject({ status: 'ready', context: { key: 'detalle' } });
  });
  it('ignora registraciones de otra ruta u otro ámbito', () => {
    expect(resolveContext({ ...at('personal', 'compras'), registrations: [reg(context())] })).toEqual({ status: 'empty' });
    expect(resolveContext({ ...at('all'), registrations: [reg(context())] })).toEqual({ status: 'empty' });
  });
  it('bloquea datos de otro ámbito sin exponer el contexto', () => {
    expect(resolveContext({ ...at('work'), registrations: [reg(context(), 'work')] })).toEqual({ status: 'blocked', area: 'personal' });
    expect(resolveContext({ ...at('work'), registrations: [reg(context({ area: 'all' }), 'work')] })).toEqual({ status: 'blocked', area: 'all' });
    expect(resolveContext({ ...at('all'), registrations: [reg(context(), 'all')] })).toMatchObject({ status: 'ready' });
  });
  it('separa conversaciones por ámbito, ruta y selección', () => {
    const r = (c: SiloContext) => ({ status: 'ready', context: c }) as const;
    const keys = [threadKey('personal', 'finanzas', r(context())), threadKey('all', 'finanzas', r(context())), threadKey('personal', 'compras', r(context())), threadKey('personal', 'finanzas', r(context({ key: 'nov' })))];
    expect(new Set(keys).size).toBe(4);
  });
  it('distingue proyectos, ítems, encargos y filtros en la ruta', () => {
    const id = '0b8f7a52-6f0e-4a53-9a55-0a4f5f1f2c11';
    const hashes = ['#proyecto/a', '#proyecto/b', `#item/${id}`, '#encargos', '#encargos/work/a', '#encargos/personal/a', '#biblioteca', '#biblioteca?proyecto=none'];
    expect(new Set(hashes.map((h) => routeKeyOf(parseHash(h)))).size).toBe(hashes.length);
  });
});

describe('respuestas', () => {
  it('descarta lo que no trae datos, fuente o falla', () => {
    const q = (answer: SiloQuestion['answer']): SiloQuestion => ({ id: 'x', label: 'x', answer });
    expect(answerOf(q(() => null))).toBeNull();
    expect(answerOf(q(() => { throw new Error('x'); }))).toBeNull();
    expect(answerOf(q(() => ({ text: 'Sí', facts: [] as never, source: 'X' })))).toBeNull();
    expect(answerOf(q(() => ({ text: 'Sí', facts: [{ label: 'a', value: '1' }], source: ' ' })))).toBeNull();
  });
  it('solo enlaza dentro de Silo', () => {
    expect(internalHref('#proyecto/a')).toBe('#proyecto/a');
    for (const h of ['https://x.test', 'javascript:alert(1)', '//x.test', '', undefined]) expect(internalHref(h)).toBeNull();
  });
  it('reconoce la pregunta escrita de otra forma y ante la duda no contesta', () => {
    const c = context({ questions: [question('mas', '¿Por qué gasté más?', 'a', ['aumento', 'subió']), question('cat', '¿En qué categoría gasté más?', 'b')] });
    expect(matchQuestion('por que gaste mas', c)?.id).toBe('mas');
    expect(matchQuestion('¿a qué se debe el aumento de diciembre?', c)).toBeNull();
    expect(matchQuestion('¿subió en diciembre?', c)?.id).toBe('mas');
    expect(matchQuestion('categorías', c)?.id).toBe('cat');
    for (const t of ['', '¿?', '¿cuánto gasté en taxis?', 'mandale un mail a Ana', 'diciembre']) expect(matchQuestion(t, c)).toBeNull();
  });
});

describe('baseContext', () => {
  const projects = [project(1, 'personal', 2), project(2, 'work', 5), project(3, 'personal', 0)];
  const app = (scope: ScopeFilter) => ({ scope, projects, projectsLoaded: true });

  it('cuenta solo los proyectos del ámbito', () => {
    const c = baseContext({ name: 'hoy' }, app('personal'), 'Hoy')!;
    const a = answerOf(c.questions[0]!)!;
    expect(c.area).toBe('personal');
    expect(a.text).toBe('1 proyecto tiene tareas abiertas: 2 en total.');
    expect(JSON.stringify(a)).not.toContain('Proyecto 2');
    expect(answerOf(baseContext({ name: 'hoy' }, app('all'), 'Hoy')!.questions[0]!)!.text).toContain('7 en total');
  });
  it('no toma un conteo ausente como cero', () => {
    const c = baseContext({ name: 'hoy' }, { scope: 'all', projects: [{ ...projects[0]!, counts: undefined } as unknown as Project], projectsLoaded: true }, 'Hoy')!;
    expect(answerOf(c.questions[0]!)).toBeNull();
  });
  it('no inventa contexto donde el shell no tiene datos', () => {
    for (const h of ['#finanzas', '#compras', '#encargos', '#buscar', '#proyecto/otro']) expect(baseContext(parseHash(h), app('all'), 'X')).toBeNull();
    expect(baseContext({ name: 'hoy' }, { ...app('all'), projectsLoaded: false }, 'Hoy')).toBeNull();
  });
  it('conserva el ámbito del proyecto', () => expect(baseContext(parseHash('#proyecto/p-2'), app('personal'), 'X')!.area).toBe('work'));
});

// ---------------------------------------------------------------------------

let root: Root;
let host: HTMLElement;
let docked: boolean;
let calls: string[];
let set: { route: (r: string) => void; month: (m: string) => void; total: (n: number) => void; scope: (s: ScopeFilter) => void; view: (v: boolean) => void };

function View({ month, total }: { month: string; total: number }) {
  const { ask } = useSiloContext(
    context({ key: month, title: month, questions: [{ id: 'mas', label: '¿Por qué gasté más?', answer: () => ({ text: `Total ${total}`, facts: [{ label: 'Total', value: String(total) }], source: 'Prueba' }) }] }),
  );
  return <SiloAskButton onAsk={() => ask('mas')}>Consultar</SiloAskButton>;
}
function Harness() {
  const { scope, setScope } = useApp();
  const [route, setRoute] = useState('finanzas');
  const [month, setMonth] = useState('diciembre');
  const [total, setTotal] = useState(330);
  const [view, setView] = useState(true);
  set = { route: setRoute, month: setMonth, total: setTotal, scope: setScope, view: setView };
  return (
    <SiloProvider routeKey={route} scope={scope} base={null}>
      <SiloLauncher />
      {view ? <View month={month} total={total} /> : null}
      <SiloPanel />
    </SiloProvider>
  );
}
const app = (on: boolean) => (
  <StrictMode>{on ? <AppProvider auth={{ mode: 'off', authenticated: true }} onLogout={() => undefined}><Harness /></AppProvider> : <p>Ingresar</p>}</StrictMode>
);
const run = (fn: () => void) => act(async () => { fn(); await new Promise((r) => setTimeout(r, 5)); });
const panel = () => host.querySelector('[data-testid="silo-panel"]');
const text = () => panel()?.textContent ?? '';
const log = () => panel()?.querySelectorAll('[role="log"] li').length ?? 0;
const click = (label: string) => {
  const el = [...host.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent ?? '').startsWith(label))!;
  return run(() => void el.dispatchEvent(new window.Event('click', { bubbles: true })));
};

describe('panel', () => {
  beforeEach(async () => {
    const { window: w, document: d } = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
    docked = true;
    calls = [];
    const store = new Map([['silo.scope', 'personal']]);
    Object.defineProperty(d, 'visibilityState', { value: 'visible', configurable: true });
    vi.stubGlobal('window', w);
    vi.stubGlobal('document', d);
    vi.stubGlobal('location', { hash: '#finanzas' });
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
    vi.stubGlobal('matchMedia', () => ({ matches: docked, addEventListener: () => undefined, removeEventListener: () => undefined }));
    vi.stubGlobal('HTMLIFrameElement', class {});
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify(url.includes('/projects') ? { projects: [] } : { timezone: 'UTC', mutedUntil: null, stats: { needsReview: 0 } }));
    }));
    host = d.getElementById('root') as unknown as HTMLElement;
    root = createRoot(host);
    await run(() => root.render(app(true)));
    calls = [];
  });
  afterEach(async () => {
    await run(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it('abre desde la vista, responde con datos y fuente, y no usa la red', async () => {
    await click('Consultar');
    expect(text()).toContain('Total 330');
    expect(text()).toContain('Fuente: Prueba.');
    expect(log()).toBe(1);
    expect(calls).toEqual([]);
  });
  it('recalcula la respuesta si cambian los datos de la misma selección', async () => {
    await click('Consultar');
    await run(() => set.total(400));
    expect(text()).toContain('Total 400');
    expect(text()).not.toContain('Total 330');
    expect(log()).toBe(1);
  });
  it('borra la conversación al cambiar de selección y no la recupera al volver', async () => {
    await click('Consultar');
    await run(() => set.month('noviembre'));
    expect(text()).toContain('noviembre');
    expect(log()).toBe(0);
    await run(() => set.month('diciembre'));
    expect(log()).toBe(0);
  });
  it('borra la conversación al cambiar de ruta o desmontar la vista', async () => {
    await click('Consultar');
    await run(() => set.route('compras'));
    expect(log()).toBe(0);
    await click('Consultar');
    expect(log()).toBe(1);
    await run(() => set.view(false));
    expect(text()).toContain('todavía no comparte datos');
    expect(text()).not.toContain('Total');
  });
  it('cierra al cambiar de ámbito y bloquea los datos ajenos', async () => {
    await click('Consultar');
    await run(() => set.scope('work'));
    expect(panel()).toBeNull();
    await click('Silo: consultar');
    expect(text()).toContain('no pertenece al ámbito Trabajo');
    expect(text()).not.toMatch(/diciembre|Total|gasté/);
    await run(() => set.scope('personal'));
    await click('Silo: consultar');
    expect(log()).toBe(0);
  });
  it('no deja nada tras cerrar sesión', async () => {
    await click('Consultar');
    await run(() => root.render(app(false)));
    expect(host.textContent).toBe('Ingresar');
    await run(() => root.render(app(true)));
    expect(panel()).toBeNull();
    await click('Silo: consultar');
    expect(log()).toBe(0);
  });
  it('es complementario en escritorio y diálogo modal en pantallas chicas', async () => {
    await click('Silo: consultar');
    expect(panel()!.getAttribute('role')).toBe('complementary');
    expect(host.querySelector('[data-modal-open]')).toBeNull();
    await click('Cerrar Silo');
    docked = false;
    await click('Silo: consultar');
    expect(panel()!.getAttribute('role')).toBe('dialog');
    expect(panel()!.getAttribute('aria-modal')).toBe('true');
    expect(host.querySelector('[data-modal-open]')).not.toBeNull();
  });
});
