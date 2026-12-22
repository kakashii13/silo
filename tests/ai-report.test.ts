import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPacedEmbedder } from '../src/ai/embed-paced.js';
import { taskReport } from '../src/ai/report.js';
import { createAiService } from '../src/ai/service.js';
import type { Recorder, TaskRun } from '../src/ai/usage.js';
import { loadConfig } from '../src/config.js';
import { silentLogger } from '../src/logger.js';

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

afterEach(() => vi.unstubAllGlobals());

describe('embedder con control de tasa y telemetría', () => {
  it('reintentar un lote tras la espera larga conserva el mismo id de tarea', async () => {
    const vec = new Array(768).fill(0.25);
    let call = 0;
    const fetchMock = vi.fn(async () => {
      call++;
      if (call <= 2) return json({ error: { code: 429, message: 'quota' } }, 429);
      return json({ data: [{ index: 0, embedding: vec }], usage: { prompt_tokens: 12 } });
    });
    vi.stubGlobal('fetch', fetchMock);

    const runs: TaskRun[] = [];
    const record: Recorder = { run: (r) => runs.push(r), reject: () => {} };
    const local = cfg({ LLM_PROVIDER: 'ollama', OLLAMA_BASE_URL: 'http://ollama.test/v1', OLLAMA_EMBEDDING_MODEL: 'e' });
    const ai = createAiService(local, silentLogger, record);
    const embedder = createPacedEmbedder(ai, {
      minIntervalMs: 0,
      retryDelayMs: [10, 10],
      sleep: async () => {},
    });

    const out = await embedder.embedTexts(['texto de prueba'], 'document');
    expect(out).toEqual([vec]);
    expect(embedder.stats.retries).toBe(1);
    expect(runs).toHaveLength(2);
    expect(runs[0]!.id).toBe(runs[1]!.id);
    expect(runs[0]!.cause).not.toBeNull();
    expect(runs[1]!.cause).toBeNull();
  });

  it('si embedMany recibe más de 16 textos genera un id propio por grupo', async () => {
    const vec = new Array(768).fill(0.1);
    const batch = (n: number) => () =>
      json({ data: Array.from({ length: n }, (_, index) => ({ index, embedding: vec })), usage: { prompt_tokens: 5 } });
    const responses = [batch(16), batch(4)];
    vi.stubGlobal('fetch', vi.fn(async () => responses.shift()!()));

    const runs: TaskRun[] = [];
    const record: Recorder = { run: (r) => runs.push(r), reject: () => {} };
    const local = cfg({ LLM_PROVIDER: 'ollama', OLLAMA_BASE_URL: 'http://ollama.test/v1', OLLAMA_EMBEDDING_MODEL: 'e' });
    const ai = createAiService(local, silentLogger, record);

    const fixedId = randomUUID();
    await ai.embedMany!(Array.from({ length: 20 }, (_, i) => `t${i}`), 'document', fixedId);
    expect(runs).toHaveLength(2);
    expect(runs[0]!.id).not.toBe(fixedId);
    expect(runs[1]!.id).not.toBe(fixedId);
    expect(runs[0]!.id).not.toBe(runs[1]!.id);
  });
});

describe.skipIf(!process.env.SILO_TEST_DATABASE_URL)('taskReport sobre Postgres real', () => {
  const schema = `ai_report_${process.pid}_${Date.now()}`;
  const pool = new pg.Pool({ connectionString: process.env.SILO_TEST_DATABASE_URL, options: `-c search_path=${schema}` });

  beforeAll(async () => {
    await pool.query(`CREATE SCHEMA ${schema}`);
    await pool.query(await readFile('src/db/migrations/009_ai_tasks.sql', 'utf8'));
    await pool.query(await readFile('src/db/migrations/011_ai_feedback.sql', 'utf8'));
  });
  beforeEach(() => pool.query('DELETE FROM ai_tasks'));
  afterAll(async () => {
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool.end();
  });

  it('devuelve ceros y percentiles nulos cuando las tablas están vacías', async () => {
    const rep = await taskReport(pool);
    expect(rep).toEqual({
      today: { tasks: 0, resolved: 0, failed: 0, attempts: 0, retries: 0, usd: 0, unknownCost: 0, p50Ms: null, p95Ms: null },
      month: { tasks: 0, resolved: 0, failed: 0, attempts: 0, retries: 0, usd: 0, unknownCost: 0, p50Ms: null, p95Ms: null },
      causes: [],
      ratings: [],
    });
    expect(typeof rep.today.usd).toBe('number');
    expect(typeof rep.today.tasks).toBe('number');
  });

  it('no multiplica tareas ni duraciones cuando una tarea tiene múltiples intentos', async () => {
    const t1 = randomUUID();
    const t2 = randomUUID();
    const now = new Date();
    await pool.query(
      `INSERT INTO ai_tasks (id, operation, outcome, cause, started_at, finished_at, duration_ms)
       VALUES ($1, 'answer', 'resolved', NULL, $3, $3, 100),
              ($2, 'classify', 'failed', 'server', $3, $3, 300)`,
      [t1, t2, now],
    );
    await pool.query(
      `INSERT INTO ai_attempts (task_id, seq, provider, model, operation, outcome, cause, http_status, started_at, duration_ms, input_tokens, output_tokens, cost_usd)
       VALUES ($1, 1, 'gemini', 'gemini-3.5-flash', 'answer', 'failed', 'server', 503, $3, 30, NULL, NULL, NULL),
              ($1, 2, 'gemini', 'gemini-3.5-flash', 'answer', 'failed', 'timeout', 504, $3, 30, NULL, NULL, NULL),
              ($1, 3, 'gemini', 'gemini-3.5-flash-lite', 'answer', 'ok', NULL, NULL, $3, 40, 100, 10, 0.0005),
              ($2, 1, 'gemini', 'gemini-3.5-flash', 'classify', 'failed', 'server', 503, $3, 300, 0, 0, 0)`,
      [t1, t2, now],
    );

    const rep = await taskReport(pool);
    expect(rep.today.tasks).toBe(2);
    expect(rep.today.resolved).toBe(1);
    expect(rep.today.failed).toBe(1);
    expect(rep.today.attempts).toBe(4);
    expect(rep.today.retries).toBe(2);
    expect(rep.today.p50Ms).toBe(200);
    expect(rep.today.p95Ms).toBe(290);
    expect(rep.today.usd).toBeCloseTo(0.0005, 9);
    expect(rep.today.unknownCost).toBe(2);
  });

  it('distingue costo cero de costo desconocido', async () => {
    const id = randomUUID();
    const now = new Date();
    await pool.query(
      `INSERT INTO ai_tasks (id, operation, outcome, cause, started_at, finished_at, duration_ms)
       VALUES ($1, 'answer', 'resolved', NULL, $2, $2, 50)`,
      [id, now],
    );
    await pool.query(
      `INSERT INTO ai_attempts (task_id, seq, provider, model, operation, outcome, cause, http_status, started_at, duration_ms, input_tokens, output_tokens, cost_usd)
       VALUES ($1, 1, 'gemini', 'gemini-3.5-flash', 'answer', 'ok', NULL, NULL, $2, 25, 0, 0, 0),
              ($1, 2, 'ollama', 'llama3', 'answer', 'ok', NULL, NULL, $2, 25, NULL, NULL, NULL)`,
      [id, now],
    );

    const rep = await taskReport(pool);
    expect(rep.today.usd).toBe(0);
    expect(rep.today.unknownCost).toBe(1);
  });

  it('respeta límites de día UTC, mes UTC y causas de los últimos 7 días (máximo 10)', async () => {
    const now = new Date();
    const startOfTodayUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const prevMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0, 23, 59, 0));
    const threeDaysAgo = new Date(now.getTime() - 3 * 86_400_000);
    const tenDaysAgo = new Date(now.getTime() - 10 * 86_400_000);

    // Tarea que empezó antes del día UTC actual pero terminó hoy UTC.
    const crossDayId = randomUUID();
    const beforeToday = new Date(startOfTodayUtc.getTime() - 60_000);
    await pool.query(
      `INSERT INTO ai_tasks (id, operation, outcome, cause, started_at, finished_at, duration_ms)
       VALUES ($1, 'answer', 'resolved', NULL, $2, $3, 120)`,
      [crossDayId, beforeToday, startOfTodayUtc],
    );
    await pool.query(
      `INSERT INTO ai_attempts (task_id, seq, provider, model, operation, outcome, cause, http_status, started_at, duration_ms, input_tokens, output_tokens, cost_usd)
       VALUES ($1, 1, 'gemini', 'gemini-3.5-flash', 'answer', 'ok', NULL, NULL, $2, 120, 10, 10, 0.001)`,
      [crossDayId, beforeToday],
    );

    // Tarea del mes pasado (no entra en today ni en month).
    const oldTaskId = randomUUID();
    await pool.query(
      `INSERT INTO ai_tasks (id, operation, outcome, cause, started_at, finished_at, duration_ms)
       VALUES ($1, 'answer', 'resolved', NULL, $2, $2, 500)`,
      [oldTaskId, prevMonth],
    );
    await pool.query(
      `INSERT INTO ai_attempts (task_id, seq, provider, model, operation, outcome, cause, http_status, started_at, duration_ms, input_tokens, output_tokens, cost_usd)
       VALUES ($1, 1, 'gemini', 'gemini-3.5-flash', 'answer', 'ok', NULL, NULL, $2, 500, 10, 10, 99)`,
      [oldTaskId, prevMonth],
    );

    // 11 modelos/causas distintos en últimos 7 días + 1 viejo (> 7 días) para verificar tope 10 y ventana.
    const causesTaskId = randomUUID();
    await pool.query(
      `INSERT INTO ai_tasks (id, operation, outcome, cause, started_at, finished_at, duration_ms)
       VALUES ($1, 'classify', 'failed', 'server', $2, $2, 10)`,
      [causesTaskId, threeDaysAgo],
    );
    let seq = 1;
    for (let i = 0; i < 11; i++) {
      const count = i + 1;
      for (let j = 0; j < count; j++) {
        await pool.query(
          `INSERT INTO ai_attempts (task_id, seq, provider, model, operation, outcome, cause, http_status, started_at, duration_ms, input_tokens, output_tokens, cost_usd)
           VALUES ($1, $2, 'gemini', $3, 'classify', 'failed', 'server', 503, $4, 10, 0, 0, 0)`,
          [causesTaskId, seq++, `m-${String(i).padStart(2, '0')}`, threeDaysAgo],
        );
      }
    }
    await pool.query(
      `INSERT INTO ai_attempts (task_id, seq, provider, model, operation, outcome, cause, http_status, started_at, duration_ms, input_tokens, output_tokens, cost_usd)
       VALUES ($1, $2, 'gemini', 'viejo', 'classify', 'failed', 'timeout', 504, $3, 10, 0, 0, 0)`,
      [causesTaskId, seq++, tenDaysAgo],
    );

    const rep = await taskReport(pool);
    // crossDayId terminó hoy UTC, su intento empezó antes de hoy UTC.
    expect(rep.today.tasks).toBe(1);
    expect(rep.today.attempts).toBe(0);
    // oldTaskId es del mes pasado, así que no suma en month.
    // El día 1 el intento de anoche pertenece al mes anterior.
    expect(rep.month.usd).toBeCloseTo(now.getUTCDate() === 1 ? 0 : 0.001, 9);
    expect(rep.causes).toHaveLength(10);
    expect(rep.causes[0]).toEqual({ model: 'm-10', cause: 'server', attempts: 11 });
    expect(rep.causes.some((c) => c.model === 'm-00' || c.model === 'viejo')).toBe(false);
  });
});
