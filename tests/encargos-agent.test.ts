import { existsSync } from 'node:fs';
import { copyFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { runMigrations } from '../src/db/migrate.js';
import { agentStep, MAX_AGENT_TIMEOUT_MS, type AgentAdapter, type AgentRequest } from '../src/encargos/agent.js';
import { processAgent } from '../src/encargos/agent-process.js';
import { createEncargoEngine, type EncargoEngine } from '../src/encargos/engine.js';
import type { Access } from '../src/encargos/store.js';
import type { StepContext } from '../src/encargos/types.js';
import { silentLogger } from '../src/logger.js';
import { testAgent } from './helpers/agent-fake.js';
import { fakeExecutor } from './helpers/encargo-fake.js';

type StepOptions = Parameters<typeof agentStep>[0];
const step = (over: Partial<StepOptions> = {}) =>
  agentStep({
    key: 'search',
    title: 'Buscar con agente',
    adapter: testAgent(),
    request: (ctx) => ({ instructions: 'Buscar', data: { mode: ctx.goal } }),
    output: z.unknown(),
    ...over,
  });
const context = (over: Partial<StepContext> = {}): StepContext => ({
  goal: 'ok', constraints: {}, answers: [], outputs: {}, now: new Date(), signal: new AbortController().signal, ...over,
});
const inProcess = (run: AgentAdapter['run'], requires: AgentAdapter['requires'] = []): AgentAdapter => ({ id: 'memoria', billable: false, requires, run });
const replying = (value: unknown) => inProcess(async () => value);

describe('paso con agente', () => {
  it('comparte solo lo elegido, sin permisos por defecto, y valida la salida', async () => {
    const run = vi.fn(async (_: AgentRequest) => ({ type: 'ok', output: { n: 1 }, detail: 'Listo' }));
    const s = step({ adapter: inProcess(run), output: z.object({ n: z.number() }), request: () => ({ instructions: 'Contar', data: [1] }) });
    expect(await s.run(context({ goal: 'dato no compartido' }))).toEqual({ type: 'ok', output: { n: 1 }, detail: 'Listo' });
    expect(run.mock.calls[0]![0]).toMatchObject({ instructions: 'Contar', data: [1], permissions: [] });
    expect(JSON.stringify(run.mock.calls[0]![0])).not.toContain('no compartido');
  });

  it('bloquea antes de ejecutar si falta un permiso o el pedido es privado', async () => {
    const run = vi.fn(async () => ({ type: 'ok', output: 1 }));
    const adapter = inProcess(run, ['web:read']);
    expect(await step({ adapter }).run(context())).toMatchObject({ type: 'block', reason: expect.stringContaining('web:read') });
    const granted = step({ adapter, grants: ['web:read'], request: () => ({ instructions: 'x', data: null }) });
    for (const over of [{ goal: 'Comprar #privado' }, { answers: ['es #Privada'] }, { constraints: { required: { nota: '#privado' } } }])
      expect(await granted.run(context(over))).toMatchObject({ type: 'block', reason: expect.stringContaining('#privado') });
    expect(run).not.toHaveBeenCalled();
    expect(await granted.run(context())).toMatchObject({ type: 'ok' });
  });

  it('admite preguntar y bloquear', async () => {
    for (const value of [{ type: 'ask', question: '¿Moneda?' }, { type: 'block', reason: 'Sin fuentes' }])
      expect(await step({ adapter: replying(value) }).run(context())).toEqual(value);
  });

  it('rechaza respuestas inválidas, imposibles de guardar o enormes', async () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    const ok = (output: unknown) => ({ type: 'ok', output });
    for (const value of [undefined, 'hola', { type: 'done' }, { ...ok(1), status: 'done' }, { type: 'ask', question: ' ' }, ok('a\0'), ok({ 'b\0': 1 }), ok('\ud800'), ok(cyclic), ok(1n)])
      await expect(step({ adapter: replying(value) }).run(context())).rejects.toMatchObject({ name: 'AgentInvalidOutput' });
    await expect(step({ adapter: replying(ok('texto')), output: z.number() }).run(context())).rejects.toMatchObject({ name: 'AgentInvalidOutput' });
    await expect(step({ adapter: replying(ok('x'.repeat(200))), limits: { maxOutputBytes: 100 } }).run(context())).rejects.toMatchObject({ name: 'AgentOutputTooLarge' });
    await expect(step({ limits: { maxInputBytes: 10 } }).run(context())).rejects.toMatchObject({ name: 'AgentInputTooLarge' });
  });

  it('corta a un adaptador que ignora la señal y no propaga sus errores', async () => {
    const deaf = inProcess(() => new Promise(() => undefined));
    await expect(step({ adapter: deaf, limits: { timeoutMs: 30 } }).run(context())).rejects.toMatchObject({ name: 'StepTimeout' });
    const abort = new AbortController();
    const run = step({ adapter: deaf }).run(context({ signal: abort.signal }));
    abort.abort('revoked');
    await expect(run).rejects.toMatchObject({ name: 'AgentFailed' });
    const leaky = inProcess(async () => { throw Object.assign(new Error('clave-secreta'), { name: 'clave-secreta' }); });
    const err = await step({ adapter: leaky }).run(context()).catch((e: unknown) => e);
    expect(String((err as Error).stack)).not.toContain('secreta');
  });

  it('rechaza límites inválidos, adaptadores con gasto y comandos relativos', () => {
    for (const limits of [{ timeoutMs: 0 }, { timeoutMs: Infinity }, { timeoutMs: MAX_AGENT_TIMEOUT_MS + 1 }, { maxOutputBytes: -1 }]) expect(() => step({ limits })).toThrow('Límites');
    expect(() => step({ adapter: { ...replying(1), billable: true } as unknown as AgentAdapter })).toThrow('gasto');
    expect(() => processAgent({ id: 'x', command: 'node' })).toThrow('absoluta');
  });
});

describe('adaptador de prueba en un proceso aparte', () => {
  it('no recibe el entorno de Silo ni accede a archivos, y borra su carpeta', async () => {
    vi.stubEnv('SILO_CLAVE_FICTICIA', 'secreta');
    try {
      const s = step({ request: () => ({ instructions: 'x', data: { mode: 'inspect', file: resolve('package.json') } }) });
      const out = (await s.run(context())) as { output: { env: string[]; cwd: string } };
      expect(out.output).toMatchObject({ permissions: [], noRead: true, noWrite: true, noSpawn: true });
      expect(out.output.env).not.toContain('SILO_CLAVE_FICTICIA');
      if (process.platform !== 'win32') expect(out.output.env).toEqual([]);
      expect(out.output.cwd).toContain('silo-agent-');
      expect(existsSync(out.output.cwd)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('normaliza fallos, basura y exceso de salida', async () => {
    const cases = { crash: 'AgentFailed', garbage: 'AgentInvalidOutput', flood: 'AgentOutputTooLarge' };
    await Promise.all(Object.entries(cases).map(([goal, name]) => expect(step().run(context({ goal }))).rejects.toMatchObject({ name })));
    const absent = processAgent({ id: 'x', command: resolve('no-existe') });
    await expect(step({ adapter: absent }).run(context())).rejects.toMatchObject({ name: 'AgentFailed' });
  });

  it('al cancelar mata el proceso', async () => {
    const abort = new AbortController();
    const request: AgentRequest = { instructions: 'x', data: { mode: 'hang' }, permissions: [], limits: { timeoutMs: 1, maxInputBytes: 1, maxOutputBytes: 1_000 } };
    let settled = false;
    // El adaptador solo termina cuando el proceso cerró, así que rechazar demuestra que murió.
    const run = testAgent().run(request, abort.signal).finally(() => (settled = true));
    run.catch(() => undefined);
    await new Promise((r) => setTimeout(r, 500));
    expect(settled).toBe(false);
    abort.abort();
    await expect(run).rejects.toMatchObject({ name: 'AgentFailed' });
  });
});

describe.skipIf(!process.env.SILO_TEST_DATABASE_URL)('agente dentro del motor de encargos', () => {
  const schema = `agentes_${process.pid}_${Date.now()}`;
  const pool = new pg.Pool({ connectionString: process.env.SILO_TEST_DATABASE_URL, options: `-c search_path=${schema}`, max: 5 });
  const me: Access = { owner: 'yo', area: 'personal' };
  const engines: EncargoEngine[] = [];
  const engine = (over: Partial<StepOptions> = {}) => {
    const executor = fakeExecutor();
    executor.steps[0] = step(over);
    const e = createEncargoEngine({ pool, executors: [executor], logger: silentLogger, heartbeatMs: 30 });
    engines.push(e);
    return e;
  };

  beforeAll(async () => {
    await pool.query(`CREATE SCHEMA ${schema}`);
    const dir = await mkdtemp(join(tmpdir(), 'silo-mig-'));
    try {
      for (const file of ['012_encargos.sql', '013_encargo_origin.sql']) await copyFile(`src/db/migrations/${file}`, join(dir, file));
      await runMigrations(pool, silentLogger, dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  afterEach(async () => {
    await Promise.all(engines.splice(0).map((e) => e.stop()));
    await pool.query('DELETE FROM encargos');
  });
  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool.end();
  });

  it('completa con los estados y pasos existentes', async () => {
    const e = engine();
    const { id } = await e.create(me, { goal: 'ok', constraints: {} });
    await e.runOnce();
    const item = (await e.get(id, me))!;
    expect(item.status).toBe('done');
    expect(item.steps[0]).toMatchObject({ status: 'done', detail: 'Dos resultados ficticios' });
  });

  it('cancelar corta al agente y no guarda nada', async () => {
    let signal: AbortSignal | undefined;
    const real = testAgent();
    const e = engine({ adapter: { ...real, run: (request, s) => ((signal = s), real.run(request, s)) } });
    const { id } = await e.create(me, { goal: 'hang', constraints: {} });
    const run = e.runOnce();
    await vi.waitFor(() => expect(signal).toBeDefined());
    expect((await e.mutate(id, me, 1, { type: 'cancel' })).ok).toBe(true);
    await run;
    expect(signal!.aborted).toBe(true);
    expect(await e.get(id, me)).toMatchObject({ status: 'cancelled', stepsDone: 0, result: null });
  });

  it('la demora y el fallo terminan en failed, y la falta de permiso en blocked, sin filtrar detalles', async () => {
    const cases: [string, Partial<StepOptions>, object][] = [
      ['hang', { limits: { timeoutMs: 100 } }, { status: 'failed', note: expect.stringContaining('por demora') }],
      ['crash', {}, { status: 'failed' }],
      ['ok', { adapter: { ...testAgent(), requires: ['web:read'] } }, { status: 'blocked', note: expect.stringContaining('web:read') }],
    ];
    for (const [goal, over, expected] of cases) {
      const e = engine(over);
      const { id } = await e.create(me, { goal, constraints: {} });
      await e.runOnce();
      const item = await e.get(id, me);
      expect(item).toMatchObject(expected);
      expect(JSON.stringify(item)).not.toContain('secreta');
    }
  });
});
