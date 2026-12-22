import { spawn } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { runMigrations } from '../src/db/migrate.js';
import { createEncargoEngine, type EncargoEngine, type EngineOptions } from '../src/encargos/engine.js';
import * as db from '../src/encargos/store.js';
import type { Encargo, StepContext, StepOutcome } from '../src/encargos/types.js';
import { createWebAuthenticator, deriveSessionToken } from '../src/http/auth.js';
import { buildApp } from '../src/http/server.js';
import { silentLogger } from '../src/logger.js';
import { demoResult, fakeExecutor } from './helpers/encargo-fake.js';
import { FakeAi, FakeMessenger, FakeStore } from './helpers/fakes.js';

const TOKEN = 'token-de-prueba-super-largo-123';
const COOKIE = `silo_session=${deriveSessionToken(TOKEN)}`;
const HEADERS = { cookie: COOKIE, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' };
const ME: db.Access = { owner: 'yo', area: 'personal' };
const GOAL = { goal: 'Comparar notebooks', constraints: {} };

function webApp(engine?: EncargoEngine) {
  return buildApp(
    { db: async () => true, queue: async () => true },
    {
      startedAt: new Date(),
      version: 'test',
      web: {
        auth: createWebAuthenticator({ mode: 'token', token: TOKEN }),
        store: new FakeStore(),
        ...(engine ? { encargos: engine } : {}),
        ai: new FakeAi(),
        messenger: new FakeMessenger(),
        logger: silentLogger,
        config: { timezone: 'UTC', confidenceThreshold: 0.75, dataDir: '.' },
        enqueueCapture: async () => 'job',
        now: () => new Date(),
      },
    },
  );
}

describe('rutas de encargos sin motor', () => {
  it('exige sesión y CSRF, y avisa si el motor no está', async () => {
    const app = webApp();
    const url = '/api/encargos?scope=personal';
    expect((await app.request(url)).status).toBe(401);
    expect((await app.request(url, { method: 'POST', headers: { cookie: COOKIE }, body: '{}' })).status).toBe(403);
    expect((await app.request(url, { headers: HEADERS })).status).toBe(503);
  });
});

describe.skipIf(!process.env.SILO_TEST_DATABASE_URL)('encargos sobre Postgres real', () => {
  const schema = `encargos_${process.pid}_${Date.now()}`;
  const makePool = () => new pg.Pool({ connectionString: process.env.SILO_TEST_DATABASE_URL, options: `-c search_path=${schema}`, max: 5 });
  const pool = makePool();
  const poolB = makePool();
  const engines: EncargoEngine[] = [];
  const engine = (over: Partial<EngineOptions> = {}) => {
    const e = createEncargoEngine({ pool, executors: [fakeExecutor()], logger: silentLogger, leaseMs: 2_000, heartbeatMs: 30, pollMs: 20, ...over });
    engines.push(e);
    return e;
  };
  const read = async (id: string) => (await db.getEncargo(pool, id, ME))!;
  const types = (e: Encargo) => e.events.map((v) => v.type);
  const expire = (id: string) => pool.query(`UPDATE encargos SET lease_until = now() - interval '1 second' WHERE id = $1`, [id]);
  /** Paso que queda en curso hasta que la prueba lo suelta. Ignora la señal, como un ejecutor mal portado. */
  const gate = () => {
    let release!: (o: StepOutcome) => void;
    let ctx: StepContext | undefined;
    const done = new Promise<StepOutcome>((r) => (release = r));
    return {
      run: (c: StepContext) => ((ctx = c), done),
      release: () => release({ type: 'ok', output: 'tarde' }),
      started: () => vi.waitFor(() => { if (!ctx) throw new Error('sin iniciar'); return ctx; }, { timeout: 5_000, interval: 5 }),
    };
  };

  beforeAll(async () => {
    await pool.query(`CREATE SCHEMA ${schema}`);
    const dir = await mkdtemp(join(tmpdir(), 'silo-mig-'));
    try {
      const files = ['012_encargos.sql', '013_encargo_origin.sql'];
      for (const file of files) await copyFile(`src/db/migrations/${file}`, join(dir, file));
      expect(await runMigrations(pool, silentLogger, dir)).toEqual(files);
      expect(await runMigrations(pool, silentLogger, dir)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  beforeEach(() => pool.query('DELETE FROM encargos'));
  afterEach(async () => {
    await Promise.all(engines.splice(0).map((e) => e.stop()));
  });
  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await Promise.all([pool.end(), poolB.end()]);
  });

  it('completa los pasos, comprueba el resultado y deja historial', async () => {
    const compare = vi.fn(async (ctx: StepContext): Promise<StepOutcome> => ({ type: 'ok', output: ctx.outputs }));
    const finish = vi.fn(() => demoResult('Dos opciones'));
    const e = engine({ executors: [fakeExecutor({ compare, finish })] });
    const created = await e.create(ME, { goal: '  Comparar   MacBook  ', constraints: { maxPrice: 10, currency: 'USD' } });
    expect(created).toMatchObject({ status: 'pending', title: 'Comparar MacBook', revision: 1, stepsDone: 0, stepsTotal: 2, result: null });
    expect(await e.runOnce()).toBe(true);
    const done = await read(created.id);
    expect(done).toMatchObject({ status: 'done', note: 'Dos opciones', stepsDone: 2, result: demoResult('Dos opciones') });
    expect(types(done)).toEqual(['created', 'started', 'step', 'step', 'done']);
    expect(done.steps[0]).toMatchObject({ key: 'search', status: 'done', detail: '2 ofertas' });
    expect(done.steps[0]!.startedAt).toMatch(/Z$/);
    expect(compare.mock.calls[0]![0]).toMatchObject({ outputs: { search: { found: 2 } }, constraints: { maxPrice: 10, currency: 'USD' } });
    expect(finish).toHaveBeenCalledOnce();
    expect(await e.runOnce()).toBe(false);
    expect((await e.list(ME)).map((i) => i.id)).toEqual([created.id]);
  });

  it('con varios trabajadores cada encargo se ejecuta una sola vez', async () => {
    const seen: string[] = [];
    const executors = [fakeExecutor({ search: async (c) => (seen.push(c.goal), { type: 'ok', output: 1 }) })];
    const a = engine({ executors, concurrency: 4 });
    const b = engine({ executors, concurrency: 4, pool: poolB });
    await Promise.all(Array.from({ length: 20 }, (_, i) => a.create(ME, { goal: `g${i}`, constraints: {} })));
    a.start();
    b.start();
    await vi.waitFor(async () => expect((await a.list(ME)).every((i) => i.status === 'done')).toBe(true), { timeout: 8_000 });
    expect(seen).toHaveLength(20);
    expect(new Set(seen).size).toBe(20);
  });

  it('una reserva vigente no se roba y una vencida se retoma sin repetir lo hecho', async () => {
    const search = vi.fn(async (): Promise<StepOutcome> => ({ type: 'ok', output: 'nuevo' }));
    const compare = vi.fn(async (ctx: StepContext): Promise<StepOutcome> => ({ type: 'ok', output: ctx.outputs }));
    const executors = [fakeExecutor({ search, compare })];
    const e = engine({ executors });
    const { id } = await e.create(ME, GOAL);
    const dead = (await db.claimEncargo(poolB, executors, 60_000))!;
    // Un paso terminado con salida null también cuenta como hecho.
    await db.completeStep(poolB, dead, executors[0]!.steps[0]!, 'null', undefined);
    await db.startStep(poolB, dead, executors[0]!.steps[1]!);
    expect(await e.runOnce()).toBe(false);
    await expire(id);
    expect(await e.runOnce()).toBe(true);
    expect(search).not.toHaveBeenCalled();
    expect(compare.mock.calls[0]![0].outputs).toEqual({ search: null });
    const item = await read(id);
    expect(item.status).toBe('done');
    expect(types(item)).toContain('resumed');
    // El trabajador anterior revive: nada de lo que escriba entra.
    expect(await db.completeStep(poolB, dead, executors[0]!.steps[1]!, '"viejo"', undefined)).toBe(false);
    expect(await db.failEncargo(poolB, dead, 'x')).toBe(false);
    expect(await db.renewLease(poolB, dead, 1_000)).toBe(false);
    expect(await read(id)).toEqual(item);
  });

  it('sobrevive a la muerte real del proceso', async () => {
    const search = vi.fn(async (): Promise<StepOutcome> => ({ type: 'ok', output: 1 }));
    const compare = vi.fn(async (): Promise<StepOutcome> => ({ type: 'ok', output: 1 }));
    const e = engine({ executors: [fakeExecutor({ search, compare })] });
    const { id } = await e.create(ME, GOAL);
    const child = spawn(process.execPath, ['--import', 'tsx', 'tests/helpers/encargo-crash.ts'], {
      env: { ...process.env, ENCARGO_SCHEMA: schema },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const closed = new Promise((r) => child.once('exit', r));
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout.once('data', () => resolve());
        child.once('exit', () => reject(new Error('El hijo terminó antes de tiempo')));
      });
    } finally {
      child.kill('SIGKILL');
      await closed;
    }
    expect((await read(id)).status).toBe('running');
    e.start();
    await vi.waitFor(async () => expect((await read(id)).status).toBe('done'), { timeout: 8_000 });
    expect(search).not.toHaveBeenCalled();
    expect(compare.mock.calls).toHaveLength(1);
  }, 25_000);

  it('corta un encargo que tumba el proceso una y otra vez', async () => {
    const e = engine();
    const { id } = await e.create(ME, GOAL);
    for (let i = 0; i < db.MAX_CRASHES; i++) {
      const claim = await db.claimEncargo(pool, [fakeExecutor()], 60_000);
      expect(claim).not.toBeNull();
      await expire(id);
    }
    expect(await e.runOnce()).toBe(false);
    expect((await read(id)).status).toBe('failed');
    expect((await e.mutate(id, ME, 1, { type: 'retry' })).ok).toBe(true);
    await e.runOnce();
    expect((await read(id)).status).toBe('done');
  });

  it('renueva la reserva mientras un paso largo sigue vivo', async () => {
    const g = gate();
    const e = engine({ leaseMs: 400, executors: [fakeExecutor({ search: g.run })] });
    const { id } = await e.create(ME, GOAL);
    const run = e.runOnce();
    await g.started();
    await new Promise((r) => setTimeout(r, 900));
    expect(await db.claimEncargo(poolB, [fakeExecutor()], 1_000)).toBeNull();
    g.release();
    await run;
    expect((await read(id)).status).toBe('done');
  });

  it('cancelar corta el paso en curso y descarta lo que llegue tarde', async () => {
    const g = gate();
    const e = engine({ executors: [fakeExecutor({ search: g.run })] });
    const { id } = await e.create(ME, GOAL);
    const run = e.runOnce();
    const ctx = await g.started();
    const res = await e.mutate(id, ME, 1, { type: 'cancel' });
    expect(res).toMatchObject({ ok: true, item: { status: 'cancelled' } });
    expect(ctx.signal.aborted).toBe(true);
    await run;
    g.release();
    expect(await e.runOnce()).toBe(false);
    const item = await read(id);
    expect(item).toMatchObject({ status: 'cancelled', result: null, stepsDone: 0 });
    expect(item.steps[0]!.status).toBe('pending');
    // Repetir es inocuo; un cancelado no se reintenta ni se edita.
    expect((await e.mutate(id, ME, 1, { type: 'cancel' })).ok).toBe(true);
    expect(types(await read(id)).filter((t) => t === 'cancelled')).toHaveLength(1);
    expect(await e.mutate(id, ME, 1, { type: 'retry' })).toEqual({ ok: false, error: 'invalid_state' });
    expect(await e.mutate(id, ME, 1, { type: 'edit', goal: 'x' })).toEqual({ ok: false, error: 'invalid_state' });
  });

  it('cancelar desde otro proceso llega por la renovación', async () => {
    const g = gate();
    const e = engine({ executors: [fakeExecutor({ search: g.run })] });
    const { id } = await e.create(ME, GOAL);
    const run = e.runOnce();
    const ctx = await g.started();
    await engine({ pool: poolB }).mutate(id, ME, 1, { type: 'cancel' });
    await run;
    expect(ctx.signal.aborted).toBe(true);
    expect((await read(id)).status).toBe('cancelled');
  });

  it('pregunta, espera y sigue con la respuesta sin rehacer pasos', async () => {
    const search = vi.fn(async (): Promise<StepOutcome> => ({ type: 'ok', output: 1 }));
    const compare = async (c: StepContext): Promise<StepOutcome> =>
      c.answers.length < 2 ? { type: 'ask', question: `¿Dato ${c.answers.length + 1}?` } : { type: 'ok', output: c.answers };
    const e = engine({ executors: [fakeExecutor({ search, compare })] });
    const { id } = await e.create(ME, GOAL);
    await e.runOnce();
    expect(await read(id)).toMatchObject({ status: 'waiting', question: '¿Dato 1?', revision: 1 });
    expect(await e.runOnce()).toBe(false);
    // Dos respuestas simultáneas: entra una sola.
    const both = await Promise.all(['a', 'b'].map((answer) => e.mutate(id, ME, 1, { type: 'answer', answer })));
    expect(both.filter((r) => r.ok)).toHaveLength(1);
    expect(both.find((r) => !r.ok)).toEqual({ ok: false, error: 'stale' });
    await e.runOnce();
    expect(await read(id)).toMatchObject({ status: 'waiting', question: '¿Dato 2?', revision: 2 });
    // La pestaña que quedó en la primera pregunta no contesta la segunda.
    expect(await e.mutate(id, ME, 1, { type: 'answer', answer: 'vieja' })).toEqual({ ok: false, error: 'stale' });
    await e.mutate(id, ME, 2, { type: 'answer', answer: 'c' });
    await e.runOnce();
    expect(await read(id)).toMatchObject({ status: 'done', question: null });
    expect(search).toHaveBeenCalledOnce();
  });

  it('editar en curso reinicia con el pedido nuevo e invalida la revisión anterior', async () => {
    const g = gate();
    let calls = 0;
    const goals: string[] = [];
    const search = (c: StepContext) => (goals.push(c.goal), calls++ === 0 ? g.run(c) : Promise.resolve<StepOutcome>({ type: 'ok', output: 'nuevo' }));
    const e = engine({ executors: [fakeExecutor({ search, finish: (c) => demoResult(String(c.outputs.search)) })] });
    const { id } = await e.create(ME, { goal: 'viejo', constraints: { maxPrice: 5 } });
    const run = e.runOnce();
    await g.started();
    const res = await e.mutate(id, ME, 1, { type: 'edit', goal: 'corregido' });
    expect(res).toMatchObject({ ok: true, item: { status: 'pending', revision: 2, title: 'corregido', constraints: { maxPrice: 5 } } });
    await run;
    g.release();
    for (const type of ['cancel', 'retry'] as const) expect(await e.mutate(id, ME, 1, { type })).toEqual({ ok: false, error: 'stale' });
    await e.runOnce();
    expect(await read(id)).toMatchObject({ status: 'done', note: 'nuevo' });
    expect(goals).toEqual(['viejo', 'corregido']);
    // Editar un terminado descarta el resultado anterior.
    expect(await e.mutate(id, ME, 2, { type: 'edit', constraints: {} })).toMatchObject({ ok: true, item: { status: 'pending', result: null, stepsDone: 0, constraints: {} } });
  });

  it('un fallo no filtra el error, y reintentar conserva los pasos previos', async () => {
    const search = vi.fn(async (): Promise<StepOutcome> => ({ type: 'ok', output: 1 }));
    let broken = true;
    const compare = async (): Promise<StepOutcome> => {
      if (broken) throw new Error('secreto-interno');
      return { type: 'ok', output: 1 };
    };
    const e = engine({ executors: [fakeExecutor({ search, compare })] });
    const { id } = await e.create(ME, GOAL);
    await e.runOnce();
    const failed = await read(id);
    expect(failed).toMatchObject({ status: 'failed', stepsDone: 1 });
    expect(failed.steps[1]!.status).toBe('failed');
    expect(JSON.stringify(failed)).not.toContain('secreto');
    broken = false;
    await e.mutate(id, ME, 1, { type: 'retry' });
    await e.runOnce();
    expect((await read(id)).status).toBe('done');
    expect(search).toHaveBeenCalledOnce();
  });

  it('un bloqueo se reintenta desde el principio', async () => {
    let blocked = true;
    const search = vi.fn(async (): Promise<StepOutcome> => ({ type: 'ok', output: 1 }));
    const compare = async (): Promise<StepOutcome> => (blocked ? { type: 'block', reason: 'Sin ofertas' } : { type: 'ok', output: 1 });
    const e = engine({ executors: [fakeExecutor({ search, compare })] });
    const { id } = await e.create(ME, GOAL);
    await e.runOnce();
    expect(await read(id)).toMatchObject({ status: 'blocked', note: 'Sin ofertas' });
    blocked = false;
    await e.mutate(id, ME, 1, { type: 'retry' });
    await e.runOnce();
    expect((await read(id)).status).toBe('done');
    expect(search).toHaveBeenCalledTimes(2);
  });

  it('falla si el resultado no se comprueba o no se declara ficticio, y si un paso se demora', async () => {
    const cases = [
      fakeExecutor({ finish: () => { throw new Error('no cierra'); } }),
      fakeExecutor({ finish: () => ({ ...demoResult(), demo: false }) }),
      fakeExecutor({ search: () => new Promise(() => undefined) }),
    ];
    for (const executor of cases) {
      const e = engine({ executors: [executor], stepTimeoutMs: 60 });
      const { id } = await e.create(ME, GOAL);
      await e.runOnce();
      expect(await read(id)).toMatchObject({ status: 'failed', result: null });
    }
  });

  it('el apagado devuelve el trabajo a la cola sin contarlo como caída', async () => {
    const g = gate();
    const e = engine({ executors: [fakeExecutor({ search: g.run })] });
    const { id } = await e.create(ME, GOAL);
    e.start();
    await g.started();
    await e.stop();
    expect(await read(id)).toMatchObject({ status: 'pending' });
    expect((await pool.query('SELECT crashes FROM encargos')).rows).toEqual([{ crashes: 0 }]);
    await engine().runOnce();
    expect((await read(id)).status).toBe('done');
  });

  it('si cambian los pasos entre versiones, empieza de nuevo', async () => {
    const old = fakeExecutor();
    old.steps[1]!.key = 'otro';
    const e = engine({ executors: [old] });
    const { id } = await e.create(ME, GOAL);
    const claim = (await db.claimEncargo(pool, [old], 60_000))!;
    await db.completeStep(pool, claim, old.steps[0]!, '1', undefined);
    await expire(id);
    const search = vi.fn(async (): Promise<StepOutcome> => ({ type: 'ok', output: 2 }));
    await engine({ executors: [fakeExecutor({ search })] }).runOnce();
    expect(search).toHaveBeenCalledOnce();
    expect((await read(id)).steps.map((s) => s.key)).toEqual(['search', 'compare']);
  });

  it('web y API: compara, pide moneda y completa el encargo demo', async () => {
    const { compareExecutor } = await import('../src/encargos/compare.js');
    const { encargosPath } = await import('../web/src/lib/encargos.js');
    const e = engine({ executors: [compareExecutor] });
    const app = webApp(e);
    const call = async (path: string, body?: unknown) => {
      const res = await app.request('/api' + path, { headers: HEADERS, ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}) });
      expect(res.ok).toBe(true);
      return ((await res.json()) as { item: Encargo }).item;
    };
    const { id } = await call(encargosPath('personal'), { goal: 'MacBook', constraints: { maxPrice: 2000 } });
    await e.runOnce();
    const waiting = await call(encargosPath('personal', id));
    expect(waiting.status).toBe('waiting');
    await call(encargosPath('personal', id, 'answer'), { revision: waiting.revision, answer: 'USD' });
    await e.runOnce();
    const done = await call(encargosPath('personal', id));
    expect(done.status).toBe('done');
    expect(done.result?.demo).toBe(true);
    expect(done.result?.groups[0]?.currency).toBe('USD');
  });
  it('API: contrato, validación, ámbito y perfiles', async () => {
    const e = engine();
    const app = webApp(e);
    const call = async (path: string, body?: unknown) => {
      const res = await app.request(`/api/encargos${path}`, { headers: HEADERS, ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }) });
      return { status: res.status, body: (await res.json()) as { item: Encargo; items: Encargo[]; error?: string } };
    };
    expect((await call('')).status).toBe(400);
    expect((await call('?scope=all')).status).toBe(400);
    for (const bad of [{}, { goal: ' ' }, { goal: 'x\0' }, { goal: 'x', extra: 1 }, { goal: 'x', constraints: { maxPrice: -1 } }, { goal: 'x', constraints: { currency: 'EUR' } }])
      expect((await call('?scope=personal', bad)).status).toBe(400);

    const created = await call('?scope=personal', { goal: 'MacBook', constraints: { required: { ram: '24 GB' } } });
    expect(created.status).toBe(201);
    const { id } = created.body.item;
    expect(created.body.item).toMatchObject({ area: 'personal', constraints: { required: { ram: '24 GB' } } });
    expect(Object.keys(created.body.item)).not.toContain('owner');
    expect((await call('?scope=personal')).body.items).toHaveLength(1);
    expect((await call(`/${id}?scope=personal`)).body.item.id).toBe(id);

    // Otro ámbito u otro perfil: no existe, ni para leer ni para modificar.
    expect((await call('?scope=work')).body.items).toEqual([]);
    expect((await call(`/${id}?scope=work`)).status).toBe(404);
    expect((await call(`/${id}/cancel?scope=work`, { revision: 1 })).status).toBe(404);
    expect(await e.get(id, ME)).toBeNull();
    expect(await e.mutate(id, ME, 1, { type: 'cancel' })).toEqual({ ok: false, error: 'not_found' });
    expect((await call('/no-uuid?scope=personal')).status).toBe(404);

    expect((await call(`/${id}/cancel?scope=personal`, {})).status).toBe(400);
    expect((await call(`/${id}/edit?scope=personal`, { revision: 1 })).status).toBe(400);
    expect((await call(`/${id}/answer?scope=personal`, { revision: 1, answer: 'x' })).status).toBe(409);
    const edited = await call(`/${id}/edit?scope=personal`, { revision: 1, goal: 'Otra' });
    expect(edited).toMatchObject({ status: 200, body: { item: { revision: 2, goal: 'Otra' } } });
    expect((await call(`/${id}/cancel?scope=personal`, { revision: 1 })).status).toBe(409);
    expect((await call(`/${id}/cancel?scope=personal`, { revision: 2 })).body.item.status).toBe('cancelled');
  });

  it('API: requestId repite el mismo encargo y no revela el de otro ámbito', async () => {
    const app = webApp(engine());
    const post = async (scope: string, body: object) => {
      const res = await app.request(`/api/encargos?scope=${scope}`, { method: 'POST', headers: HEADERS, body: JSON.stringify(body) });
      return { status: res.status, body: (await res.json()) as { item: Encargo; error?: string } };
    };
    const requestId = 'a3bb189e-8bf9-4c4f-9e2b-3a1d5c7e9f01';
    const both = await Promise.all([1, 2].map(() => post('personal', { goal: 'MacBook', requestId })));
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(both[0]!.body).toEqual(both[1]!.body);
    const { id } = both[0]!.body.item;
    // El UUID vale igual en mayúsculas, y el pedido original no cambia aunque el texto sea otro.
    expect((await post('personal', { goal: 'Otro texto', requestId: requestId.toUpperCase() })).body.item).toMatchObject({ id, goal: 'MacBook' });
    const conflict = await post('work', { goal: 'MacBook', requestId });
    expect(conflict.status).toBe(409);
    expect(Object.keys(conflict.body)).toEqual(['error']);
    expect(JSON.stringify(conflict.body)).not.toMatch(new RegExp(`${id}|${requestId}|MacBook|personal`));
    // Sin requestId sigue como antes: cada envío es un encargo.
    expect((await post('personal', { goal: 'MacBook' })).body.item.id).not.toBe(id);
    for (const bad of [{ requestId: 'x' }, { requestId: null }, { requestId, channel: 'telegram' }, { origin: { channel: 'telegram', key: '1:2' } }])
      expect((await post('personal', { goal: 'MacBook', ...bad })).status).toBe(400);
    expect((await pool.query('SELECT origin_channel, origin_key FROM encargos WHERE origin_key IS NOT NULL')).rows).toEqual([{ origin_channel: 'web', origin_key: requestId }]);
  });

  it('la reversión documentada elimina solo las tablas nuevas', async () => {
    const sql = (await readFile('docs/SISTEMA.md', 'utf8')).match(/```sql\s+(BEGIN;\s+DROP TABLE encargo_events[\s\S]*?COMMIT;)/)![1]!;
    const other = `${schema}_rev`;
    const client = new pg.Client({ connectionString: process.env.SILO_TEST_DATABASE_URL, options: `-c search_path=${other}` });
    await client.connect();
    try {
      await client.query(`CREATE SCHEMA ${other}; CREATE TABLE schema_migrations (version text); INSERT INTO schema_migrations VALUES ('011_ai_feedback.sql'), ('012_encargos.sql')`);
      await client.query(await readFile('src/db/migrations/012_encargos.sql', 'utf8'));
      await client.query(sql);
      expect((await client.query('SELECT version FROM schema_migrations')).rows).toEqual([{ version: '011_ai_feedback.sql' }]);
      expect((await client.query('SELECT tablename FROM pg_tables WHERE schemaname = $1', [other])).rows).toEqual([{ tablename: 'schema_migrations' }]);
    } finally {
      await client.query(`DROP SCHEMA ${other} CASCADE`);
      await client.end();
    }
  });
});
