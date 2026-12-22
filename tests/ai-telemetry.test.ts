import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { classifyAiError } from '../src/ai/errors.js';
import { createAiService } from '../src/ai/service.js';
import { createRecorder, runTask, saveRun, type Attempt, type Recorder, type TaskRun } from '../src/ai/usage.js';
import { loadConfig } from '../src/config.js';
import { silentLogger } from '../src/logger.js';

const SECRET = 'saldo-secreto-9981';
const cfg = (extra: Record<string, string> = {}) =>
  loadConfig({
    TELEGRAM_BOT_TOKEN: '123456:abcdefghij',
    ALLOWED_TELEGRAM_USER_ID: '42',
    DATABASE_URL: 'postgres://x@localhost/db',
    GEMINI_API_KEY: 'clave-privada-123',
    GEMINI_MODEL: 'gemini-3.5-flash',
    GEMINI_FALLBACK_MODELS: 'gemini-3.5-flash-lite',
    ...extra,
  });

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const fail = (status: number) => () => json({ error: { code: status, message: `fallo ${SECRET}`, status: 'X' } }, status);
const reply = (text: string, usage: unknown = { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110 }) => () =>
  json({ candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }], ...(usage ? { usageMetadata: usage } : {}) });

/** Proveedor simulado: responde en orden y registra las URL pedidas. */
function provider(...responses: Array<() => Response>) {
  const mock = vi.fn(async (_url: unknown) => {
    const next = responses.shift();
    if (!next) throw new Error('llamada inesperada');
    return next();
  });
  vi.stubGlobal('fetch', mock);
  return mock;
}

function memory() {
  const runs: TaskRun[] = [];
  const rejected: string[] = [];
  const record: Recorder = { run: (r) => runs.push(r), reject: (id) => rejected.push(id) };
  return { runs, rejected, record };
}

const ask = { system: SECRET, user: SECRET };
afterEach(() => vi.unstubAllGlobals());

describe('telemetría de IA por tarea', () => {
  it('un fallo seguido de éxito es una tarea resuelta con dos intentos', async () => {
    provider(fail(503), reply(SECRET));
    const { runs, record } = memory();
    await expect(createAiService(cfg(), silentLogger, record).answer(ask)).resolves.toBe(SECRET);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ operation: 'answer', cause: null });
    expect(runs[0]!.attempts).toMatchObject([
      { model: 'gemini-3.5-flash', cause: 'server', httpStatus: 503, inputTokens: null, outputTokens: null },
      { model: 'gemini-3.5-flash-lite', cause: null, httpStatus: null, inputTokens: 100, outputTokens: 10 },
    ]);
    expect(JSON.stringify(runs)).not.toMatch(/secreto|clave-privada/);
  });

  it('dos fallos son una tarea fallida con la causa del último', async () => {
    provider(fail(503), fail(429));
    const { runs, record } = memory();
    await expect(createAiService(cfg(), silentLogger, record).answer(ask)).rejects.toThrow();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.cause).toBe('rate_limit');
    expect(runs[0]!.attempts.map((a) => a.cause)).toEqual(['server', 'rate_limit']);
    expect(JSON.stringify(runs)).not.toMatch(/secreto|clave-privada/);
  });

  it('una salida fuera de esquema es un intento fallido que conserva su consumo', async () => {
    provider(reply('{"items":"no"}'));
    const { runs, record } = memory();
    await expect(createAiService(cfg(), silentLogger, record).classify(ask)).rejects.toThrow();
    expect(runs[0]).toMatchObject({ cause: 'invalid_output', attempts: [{ cause: 'invalid_output', inputTokens: 100, outputTokens: 10 }] });
  });

  it('una salida cortada por largo conserva su consumo', async () => {
    provider(() => json({
      candidates: [{ content: { role: 'model', parts: [{ text: '{"items":[' }] }, finishReason: 'MAX_TOKENS' }],
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110 },
    }));
    const { runs, record } = memory();
    await expect(createAiService(cfg(), silentLogger, record).classify(ask)).rejects.toThrow();
    expect(runs[0]!.attempts).toMatchObject([{ cause: 'invalid_output', inputTokens: 100, outputTokens: 10 }]);
  });

  it('cuenta el reintento interno del SDK en los embeddings', async () => {
    provider(fail(503), () => json({ embedding: { values: new Array(768).fill(0.1) } }));
    const { runs, record } = memory();
    const vec = await createAiService(cfg(), silentLogger, record).embed('hola', 'query');
    expect(vec).toHaveLength(768);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ operation: 'embed-query', cause: null });
    expect(runs[0]!.attempts.map((a) => a.cause)).toEqual(['server', null]);
  });

  it('cada lote de embeddings es una tarea y una dimensión inválida la marca fallida', async () => {
    const batch = (n: number, dims: number) => () =>
      json({ data: Array.from({ length: n }, (_, index) => ({ index, embedding: new Array(dims).fill(0.1) })), usage: { prompt_tokens: 7 } });
    provider(batch(16, 768), batch(4, 10));
    const { runs, record } = memory();
    const local = cfg({ LLM_PROVIDER: 'ollama', OLLAMA_BASE_URL: 'http://ollama.test/v1', OLLAMA_EMBEDDING_MODEL: 'e' });
    await createAiService(local, silentLogger, record).embedMany!(Array.from({ length: 20 }, (_, i) => `t${i}`), 'document');
    expect(runs.map((r) => [r.cause, r.attempts.length])).toEqual([[null, 1], ['invalid_output', 1]]);
    expect(runs[0]!.attempts[0]).toMatchObject({ inputTokens: 7, outputTokens: 0 });
  });

  it('un registro caído no afecta la respuesta', async () => {
    provider(reply('ok'));
    const onError = vi.fn();
    const recorder = createRecorder({ connect: async () => { throw new Error('db'); } } as unknown as pg.Pool, onError);
    await expect(createAiService(cfg(), silentLogger, recorder).answer(ask)).resolves.toBe('ok');
    await recorder.flush();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('separa consumo desconocido de cero', async () => {
    const { runs, record } = memory();
    const call = { provider: 'gemini', model: 'm', operation: 'x' };
    await runTask(record, { id: randomUUID(), operation: 'x' }, async ({ measure }) => {
      await measure(call, async () => ({ usage: { inputTokens: 0, outputTokens: 0 } }));
      await measure(call, async () => ({ usage: { tokens: NaN } }));
      await measure(call, async () => ({}));
    });
    expect(runs[0]!.attempts.map((a) => [a.inputTokens, a.outputTokens])).toEqual([[0, 0], [null, null], [null, null]]);
  });

  it.each([
    [{ statusCode: 401 }, 'auth'], [{ statusCode: 404 }, 'model_not_found'], [{ statusCode: 400 }, 'bad_request'],
    [{ statusCode: 504 }, 'timeout'], [{ name: 'TimeoutError' }, 'timeout'], [{ code: 'ECONNRESET' }, 'network'],
    [{ name: 'AI_JSONParseError', statusCode: 200 }, 'invalid_output'], [{}, 'unknown'],
  ])('normaliza %j como %s', (props, cause) => {
    expect(classifyAiError(new Error('envuelto', { cause: Object.assign(new Error('x'), props) })).cause).toBe(cause);
  });
});

describe.skipIf(!process.env.SILO_TEST_DATABASE_URL)('telemetría de IA sobre Postgres real', () => {
  const schema = `ai_tasks_${process.pid}_${Date.now()}`;
  const pool = new pg.Pool({ connectionString: process.env.SILO_TEST_DATABASE_URL, options: `-c search_path=${schema}` });
  const daily = async () => (await pool.query('SELECT sum(calls)::int calls, sum(errors)::int errors, sum(missing)::int missing FROM ai_usage_daily')).rows[0];
  const attempt = (extra: Partial<Attempt> = {}): Attempt => ({
    provider: 'gemini', model: 'gemini-3.5-flash', operation: 'classify', startedAt: new Date(), durationMs: 5,
    cause: null, httpStatus: null, inputTokens: 100, outputTokens: 10, ...extra,
  });
  const run = (attempts: Attempt[], extra: Partial<TaskRun> = {}): TaskRun => ({
    id: randomUUID(), operation: 'classify', startedAt: new Date(), durationMs: 10, cause: attempts.at(-1)?.cause ?? null, attempts, ...extra,
  });

  beforeAll(async () => {
    await pool.query(`CREATE SCHEMA ${schema}`);
    await pool.query(await readFile('src/db/migrations/004_ai_usage.sql', 'utf8'));
    await pool.query("INSERT INTO ai_usage_daily VALUES ('2026-01-01','gemini','viejo','answer',9,2,1,1,0)");
    await pool.query(await readFile('src/db/migrations/009_ai_tasks.sql', 'utf8'));
  });
  beforeEach(() => pool.query("DELETE FROM ai_tasks; DELETE FROM ai_usage_daily WHERE model<>'viejo'"));
  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool.end();
  });

  it('la migración conserva los totales históricos sin inventar intentos', async () => {
    expect(await daily()).toEqual({ calls: 9, errors: 2, missing: 0 });
    expect((await pool.query('SELECT * FROM ai_attempts')).rows).toEqual([]);
  });

  it('un reintento de la cola continúa la misma tarea y los totales coinciden con los intentos', async () => {
    const id = randomUUID();
    const bad = attempt({ cause: 'server', httpStatus: 503, inputTokens: null, outputTokens: null });
    await saveRun(pool, run([bad, bad], { id }));
    await saveRun(pool, run([attempt()], { id }));
    const { rows: tasks } = await pool.query('SELECT outcome,cause,duration_ms FROM ai_tasks');
    expect(tasks).toEqual([{ outcome: 'resolved', cause: null, duration_ms: 20 }]);
    const { rows } = await pool.query('SELECT seq,cause,cost_usd::float8 AS usd FROM ai_attempts ORDER BY seq');
    expect(rows).toEqual([{ seq: 1, cause: 'server', usd: null }, { seq: 2, cause: 'server', usd: null }, { seq: 3, cause: null, usd: 0.00024 }]);
    expect(await daily()).toEqual({ calls: 12, errors: 4, missing: 2 });
  });

  it('la reversión documentada deja intactos los totales diarios', async () => {
    await saveRun(pool, run([attempt()]));
    const before = await daily();
    const db = await pool.connect();
    try {
      await db.query('BEGIN; DROP TABLE ai_attempts; DROP TABLE ai_tasks;');
      expect((await db.query('SELECT sum(calls)::int calls FROM ai_usage_daily')).rows[0].calls).toBe(before.calls);
    } finally {
      await db.query('ROLLBACK');
      db.release();
    }
  });

  it('distingue costo cero de desconocido', async () => {
    await saveRun(pool, run([attempt({ inputTokens: 0, outputTokens: 0 }), attempt({ model: 'sin-tarifa' })]));
    const { rows } = await pool.query('SELECT cost_usd::float8 AS usd FROM ai_attempts ORDER BY seq');
    expect(rows).toEqual([{ usd: 0 }, { usd: null }]);
  });

  it('soporta escrituras simultáneas en tareas distintas y en la misma', async () => {
    const id = randomUUID();
    const a = attempt();
    const b = attempt({ model: 'gemini-3.5-flash-lite' });
    await Promise.all(Array.from({ length: 30 }, (_, i) => saveRun(pool, run(i % 2 ? [a, b] : [b, a], i < 10 ? { id } : {}))));
    const { rows } = await pool.query('SELECT max(seq)::int seq, count(*)::int n FROM ai_attempts WHERE task_id=$1', [id]);
    expect(rows[0]).toEqual({ seq: 20, n: 20 });
    expect((await pool.query('SELECT count(*)::int n FROM ai_tasks')).rows[0].n).toBe(21);
    expect((await daily()).calls).toBe(69);
  });

  it('una respuesta rechazada y luego corregida queda resuelta, sin datos sensibles', async () => {
    provider(reply(SECRET), reply(SECRET));
    const recorder = createRecorder(pool, () => { throw new Error('no debería fallar'); });
    const ai = createAiService(cfg(), silentLogger, recorder);
    const taskId = randomUUID();
    await ai.answer({ ...ask, taskId });
    ai.rejectTask!(taskId);
    await recorder.flush();
    expect((await pool.query('SELECT outcome,cause FROM ai_tasks')).rows).toEqual([{ outcome: 'failed', cause: 'invalid_output' }]);
    await ai.answer({ ...ask, taskId });
    await recorder.flush();
    expect((await pool.query('SELECT outcome FROM ai_tasks')).rows).toEqual([{ outcome: 'resolved' }]);
    const { rows } = await pool.query('SELECT * FROM ai_attempts ORDER BY seq');
    expect(rows.map((r) => r.outcome)).toEqual(['failed', 'ok']);
    expect(await daily()).toMatchObject({ calls: 11, errors: 2 });
    expect(JSON.stringify(rows)).not.toMatch(/secreto|clave-privada/);
  });
});
