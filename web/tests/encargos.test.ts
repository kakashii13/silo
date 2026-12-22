import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENCARGO_STATUSES } from '../../src/encargos/types.js';
import { api, ApiError } from '../src/lib/api';
import * as E from '../src/lib/encargos.js';
import { parseHash } from '../src/lib/parseHash.js';

afterEach(() => vi.unstubAllGlobals());

describe('rutas', () => {
  it('lista, detalle y enlaces rotos', () => {
    expect(parseHash('#encargos')).toEqual({ name: 'encargos' });
    expect(parseHash('#encargos/work/abc-1')).toEqual({ name: 'encargos', open: { area: 'work', id: 'abc-1' } });
    for (const h of ['#encargos/otro/abc', '#encargos/work/a%2Fb', '#encargos/work/%E0', '#encargos/work/']) expect(parseHash(h)).toEqual({ name: 'encargos' });
    expect(parseHash(E.encargoHref({ area: 'personal', id: 'x_9' }))).toEqual({ name: 'encargos', open: { area: 'personal', id: 'x_9' } });
  });

  it('siempre manda un ámbito concreto', () => {
    expect(E.areasFor('all')).toEqual(['personal', 'work']);
    expect(E.areasFor('work')).toEqual(['work']);
    expect(E.encargosPath('work')).toBe('/encargos?scope=work');
    expect(E.encargosPath('personal', 'a b')).toBe('/encargos/a%20b?scope=personal');
    expect(E.encargosPath('personal', 'x', 'retry')).toBe('/encargos/x/retry?scope=personal');
  });

  it('las escrituras llevan CSRF y revisión, y un 409 conserva su estado', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ error: 'revisión vieja' }), { status: 409 }));
    vi.stubGlobal('fetch', fetchMock);
    const err = await api(E.encargosPath('work', 'x', 'cancel'), { method: 'POST', body: { revision: 4 } }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(409);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/encargos/x/cancel?scope=work');
    expect(init).toMatchObject({ method: 'POST', body: '{"revision":4}', headers: { 'X-Requested-With': 'fetch' } });
  });
});

describe('estados y refresco', () => {
  it('ofrece las acciones que corresponden', () => {
    const where = (fn: (s: E.EncargoStatus) => boolean) => ENCARGO_STATUSES.filter(fn);
    expect(where(E.canCancel)).toEqual(['pending', 'running', 'waiting', 'verifying']);
    expect(where(E.canRetry)).toEqual(['blocked', 'failed']);
    expect(where(E.canEdit)).toEqual(['pending', 'running', 'waiting', 'verifying', 'done', 'blocked', 'failed']);
  });

  it('refresca mientras hay actividad y se detiene al terminar', () => {
    for (const s of ['pending', 'running', 'verifying'] as const) expect(E.refreshDelay(['done', s])).toBe(3000);
    expect(E.refreshDelay(['waiting'])).toBe(15000);
    expect(E.refreshDelay(['done', 'failed', 'blocked', 'cancelled'])).toBeNull();
    expect(E.refreshDelay([])).toBeNull();
  });

  it('espacia los reintentos y no insiste con errores 4xx', () => {
    expect([1, 2, 3, 20].map((n) => E.errorDelay(503, n))).toEqual([6000, 12000, 24000, 60000]);
    expect(E.errorDelay(0, 1)).toBe(6000);
    expect(E.errorDelay(429, 1)).toBe(6000);
    expect(E.errorDelay(404, 1)).toBeNull();
  });
});

describe('formulario', () => {
  it.each([
    ['1.500.000', 1500000],
    ['1500000', 1500000],
    ['$ 1.500,50', 1500.5],
    ['1500.50', 1500.5],
    ['1.500', 1500],
    ['0', null],
    ['-5', null],
    ['1.50.000', null],
    ['mil', null],
  ])('precio %s', (text, n) => expect(E.parsePrice(text)).toBe(n));

  it('valida y omite lo vacío', () => {
    expect(E.fromDraft(E.NEW_DRAFT)).toEqual({ ok: true, body: { goal: E.NEW_DRAFT.goal, constraints: {} } });
    expect(E.fromDraft({ ...E.NEW_DRAFT, goal: ' ' }).ok).toBe(false);
    expect(E.fromDraft({ ...E.NEW_DRAFT, maxPrice: '1000' })).toEqual({ ok: false, error: 'Elegí la moneda del precio máximo.' });
  });

  it('editar sin tocar nada conserva todo, incluso características desconocidas', () => {
    const c: E.CompareConstraints = { maxPrice: 1999.5, currency: 'USD', required: { ram: '24 GB', teclado: 'español' } };
    expect(E.fromDraft(E.toDraft('Una MacBook', c))).toEqual({ ok: true, body: { goal: 'Una MacBook', constraints: c } });
  });
});
