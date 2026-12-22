import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteFeedback, FEEDBACK_REASONS, saveFeedback } from '../src/ai/feedback.js';
import { taskReport } from '../src/ai/report.js';
import { cb, feedbackKeyboard, parseFeedbackCallback } from '../src/bot/format.js';
import { combinedAnswer } from '../src/combined.js';
import { createWebAuthenticator, deriveSessionToken } from '../src/http/auth.js';
import { buildApp } from '../src/http/server.js';
import { askGoogle } from '../src/http/workspace.js';
import { silentLogger } from '../src/logger.js';
import { FakeAi, FakeMessenger, FakeStore } from './helpers/fakes.js';

const TZ = 'America/Argentina/Buenos_Aires';
const NOW = new Date('2026-12-15T13:00:00Z');
const TOKEN = 'token-de-prueba-super-largo-123';
const COOKIE = `silo_session=${deriveSessionToken(TOKEN)}`;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe('valoración de respuestas (unitario)', () => {
  it('callback data de valoración entra en 64 bytes y hace ida y vuelta', () => {
    const id = randomUUID();
    const list = [
      cb.feedbackUp(id),
      cb.feedbackDown(id),
      ...FEEDBACK_REASONS.map((r) => cb.feedbackReason(r, id)),
    ];
    for (const data of list) {
      expect(Buffer.byteLength(data, 'utf8')).toBeLessThanOrEqual(64);
      const parsed = parseFeedbackCallback(data);
      expect(parsed).not.toBeNull();
      expect(parsed!.taskId).toBe(id);
    }
    expect(parseFeedbackCallback(cb.feedbackUp(id))).toEqual({ action: 'feedback', rating: 'up', taskId: id });
    expect(parseFeedbackCallback(cb.feedbackDown(id))).toEqual({ action: 'feedback', rating: 'down', taskId: id });
    expect(parseFeedbackCallback(cb.feedbackReason('sources', id))).toEqual({
      action: 'feedback',
      rating: 'down',
      reason: 'sources',
      taskId: id,
    });
    expect(parseFeedbackCallback('f:r:x:' + id)).toBeNull();
    expect(parseFeedbackCallback('f:u:no-es-uuid')).toBeNull();
    expect(parseFeedbackCallback('ok:' + id)).toBeNull();

    expect(feedbackKeyboard(id)[0]).toHaveLength(2);
    expect(feedbackKeyboard(id, { chooseReason: true })).toHaveLength(2);
  });

  it('combinedAnswer no devuelve feedbackId cuando cae al respaldo por fuente', async () => {
    const store = new FakeStore();
    await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title: 'Nota sobre Alpha' });
    await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 'Tarea sobre Alpha' });

    const noAi = await combinedAnswer(
      store,
      'owner',
      'work',
      'notas y tareas sobre Alpha',
      { services: ['notes', 'tasks'], topic: 'Alpha' },
      NOW,
      TZ,
    );
    expect(noAi.feedbackId).toBeUndefined();

    const failingAi = new FakeAi();
    failingAi.answer = async () => {
      throw new Error('falló proveedor');
    };
    const fallback = await combinedAnswer(
      store,
      'owner',
      'work',
      'notas y tareas sobre Alpha',
      { services: ['notes', 'tasks'], topic: 'Alpha' },
      NOW,
      TZ,
      failingAi,
    );
    expect(fallback.feedbackId).toBeUndefined();
    expect(fallback.warnings.some((w) => w.includes('por fuente'))).toBe(true);
  });

  it('combinedAnswer devuelve feedbackId cuando la síntesis IA es válida', async () => {
    const store = new FakeStore();
    await store.insertItem({ scope: 'work', kind: 'note', status: 'open', title: 'Nota sobre Alpha' });
    await store.insertItem({ scope: 'work', kind: 'task', status: 'open', title: 'Tarea sobre Alpha' });

    const ai = new FakeAi();
    let seenTaskId: string | undefined;
    ai.answer = async (req) => {
      seenTaskId = req.taskId;
      return JSON.stringify({
        points: [
          {
            text: 'Resumen sobre Alpha',
            refs: [1, 2],
            kind: 'fact',
            status: 'pending',
            priority: 'normal',
            organization: '',
          },
        ],
      });
    };

    const res = await combinedAnswer(
      store,
      'owner',
      'work',
      'notas y tareas sobre Alpha',
      { services: ['notes', 'tasks'], topic: 'Alpha' },
      NOW,
      TZ,
      ai,
    );
    expect(res.feedbackId).toMatch(UUID_RE);
    expect(res.feedbackId).toBe(seenTaskId);
  });

  it('askGoogle no usa el id de la llamada de ruteo ni devuelve feedbackId sin resumen IA', async () => {
    const store = new FakeStore();
    const ai = new FakeAi();
    const calls: Array<{ taskId?: string; system: string }> = [];
    ai.answer = async (req) => {
      calls.push({ ...(req.taskId ? { taskId: req.taskId } : {}), system: req.system });
      return 'notas';
    };

    const routed = await askGoogle(store, 'owner', 'personal', 'algo ambiguo', NOW, TZ, ai);
    expect(routed).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.taskId).toBeUndefined();
  });

  it('endpoint /api/ai-feedback exige auth, CSRF, validación Zod y pool', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'silo-fb-'));
    try {
      const store = new FakeStore();
      await store.insertItem({ scope: 'personal', kind: 'note', status: 'open', title: 'Nota sobre silo' });
      const ai = new FakeAi();
      const app = buildApp(
        { db: async () => true, queue: async () => true },
        {
          startedAt: NOW,
          version: 'test',
          web: {
            auth: createWebAuthenticator({ mode: 'token', token: TOKEN }),
            store,
            ai,
            messenger: new FakeMessenger(),
            logger: silentLogger,
            config: { timezone: TZ, confidenceThreshold: 0.75, dataDir },
            enqueueCapture: async () => 'job-1',
            now: () => NOW,
          },
        },
      );

      // Sin pool, /api/ask no ofrece feedbackId
      const askRes = await app.request('/api/ask', {
        method: 'POST',
        headers: { cookie: COOKIE, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: 'silo', area: 'all' }),
      });
      expect(askRes.status).toBe(200);
      expect(((await askRes.json()) as { feedbackId?: string }).feedbackId).toBeUndefined();

      // Sin auth -> 401
      const noAuth = await app.request('/api/ai-feedback', {
        method: 'POST',
        headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: randomUUID(), rating: 'up' }),
      });
      expect(noAuth.status).toBe(401);

      // Sin CSRF -> 403
      const noCsrf = await app.request('/api/ai-feedback', {
        method: 'POST',
        headers: { cookie: COOKIE, 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: randomUUID(), rating: 'up' }),
      });
      expect(noCsrf.status).toBe(403);

      // Sin pool -> 503
      const noPool = await app.request('/api/ai-feedback', {
        method: 'POST',
        headers: { cookie: COOKIE, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: randomUUID(), rating: 'up' }),
      });
      expect(noPool.status).toBe(503);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!process.env.SILO_TEST_DATABASE_URL)('valoración de respuestas sobre Postgres real', () => {
  const schema = `ai_feedback_${process.pid}_${Date.now()}`;
  const pool = new pg.Pool({ connectionString: process.env.SILO_TEST_DATABASE_URL, options: `-c search_path=${schema}` });

  const insertTask = async (id: string, operation = 'answer') => {
    await pool.query(
      `INSERT INTO ai_tasks (id, operation, outcome, cause, started_at, finished_at, duration_ms)
       VALUES ($1, $2, 'resolved', NULL, now(), now(), 50)`,
      [id, operation],
    );
  };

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

  it('permite revalorar, limpia el motivo al pasar a positiva y permite borrar', async () => {
    const id = randomUUID();
    await insertTask(id, 'answer');

    const down = await saveFeedback(pool, { taskId: id, rating: 'down', reason: 'incomplete', channel: 'web' });
    expect(down).toEqual({ ok: true, rating: 'down', reason: 'incomplete' });

    const up = await saveFeedback(pool, { taskId: id, rating: 'up', channel: 'telegram' });
    expect(up).toEqual({ ok: true, rating: 'up', reason: null });

    const { rows } = await pool.query('SELECT rating, reason, channel FROM ai_feedback WHERE task_id = $1', [id]);
    expect(rows).toEqual([{ rating: 'up', reason: null, channel: 'telegram' }]);

    expect(await deleteFeedback(pool, id)).toEqual({ ok: true, deleted: true });
    expect(await deleteFeedback(pool, id)).toEqual({ ok: true, deleted: false });
  });

  it('rechaza motivos inválidos, tareas inexistentes y operaciones que no son respuestas', async () => {
    const id = randomUUID();
    await insertTask(id, 'answer');
    expect(await saveFeedback(pool, { taskId: id, rating: 'down', reason: 'invalid' as never, channel: 'web' })).toEqual({
      ok: false,
      error: 'invalid_reason',
    });
    expect(await saveFeedback(pool, { taskId: id, rating: 'up', reason: 'slow', channel: 'web' })).toEqual({
      ok: false,
      error: 'invalid_reason',
    });

    const classifyId = randomUUID();
    await insertTask(classifyId, 'classify');
    expect(await saveFeedback(pool, { taskId: classifyId, rating: 'up', channel: 'web' })).toEqual({
      ok: false,
      error: 'invalid_operation',
    });

    const t0 = performance.now();
    expect(await saveFeedback(pool, { taskId: randomUUID(), rating: 'up', channel: 'web' })).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(performance.now() - t0).toBeLessThan(1_000);
  });

  it('valida Zod en el endpoint HTTP con Postgres real', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'silo-fb-pg-'));
    try {
      const store = new FakeStore();
      const app = buildApp(
        { db: async () => true, queue: async () => true },
        {
          startedAt: NOW,
          version: 'test',
          web: {
            auth: createWebAuthenticator({ mode: 'token', token: TOKEN }),
            store,
            pool,
            ai: new FakeAi(),
            messenger: new FakeMessenger(),
            logger: silentLogger,
            config: { timezone: TZ, confidenceThreshold: 0.75, dataDir },
            enqueueCapture: async () => 'job-1',
            now: () => NOW,
          },
        },
      );

      const id = randomUUID();
      await insertTask(id, 'combined');

      const bad = await app.request('/api/ai-feedback', {
        method: 'POST',
        headers: { cookie: COOKIE, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: id, rating: 'up', reason: 'slow' }),
      });
      expect(bad.status).toBe(400);

      const ok = await app.request('/api/ai-feedback', {
        method: 'POST',
        headers: { cookie: COOKIE, 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId: id, rating: 'down', reason: 'sources' }),
      });
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ ok: true, rating: 'down', reason: 'sources' });

      const del = await app.request(`/api/ai-feedback/${id}`, {
        method: 'DELETE',
        headers: { cookie: COOKIE, 'X-Requested-With': 'fetch' },
      });
      expect(del.status).toBe(200);
      expect(await del.json()).toEqual({ ok: true, deleted: true });
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it('taskReport agrupa ratings por el modelo del último intento exitoso sin multiplicar por intentos', async () => {
    const t1 = randomUUID();
    const t2 = randomUUID();
    const tOld = randomUUID();
    await insertTask(t1, 'answer');
    await insertTask(t2, 'combined');
    await insertTask(tOld, 'answer');

    // t1: falla en flash, luego ok en flash-lite -> debe contar 1 up para flash-lite
    await pool.query(
      `INSERT INTO ai_attempts (task_id, seq, provider, model, operation, outcome, cause, http_status, started_at, duration_ms)
       VALUES ($1, 1, 'gemini', 'gemini-3.5-flash', 'answer', 'failed', 'server', 503, now(), 20),
              ($1, 2, 'gemini', 'gemini-3.5-flash', 'answer', 'failed', 'timeout', 504, now(), 30),
              ($1, 3, 'gemini', 'gemini-3.5-flash-lite', 'answer', 'ok', NULL, NULL, now(), 40),
              ($2, 1, 'gemini', 'gemini-3.5-flash', 'combined', 'ok', NULL, NULL, now(), 50),
              ($2, 2, 'gemini', 'gemini-3.5-flash-lite', 'combined', 'ok', NULL, NULL, now(), 60),
              ($3, 1, 'gemini', 'gemini-3.5-flash', 'answer', 'ok', NULL, NULL, now() - interval '40 days', 50)`,
      [t1, t2, tOld],
    );

    await saveFeedback(pool, { taskId: t1, rating: 'up', channel: 'web' });
    await saveFeedback(pool, { taskId: t2, rating: 'down', reason: 'slow', channel: 'telegram' });
    await pool.query(
      `INSERT INTO ai_feedback (task_id, rating, reason, channel, created_at, updated_at)
       VALUES ($1, 'up', NULL, 'web', now() - interval '40 days', now() - interval '40 days')`,
      [tOld],
    );

    const rep = await taskReport(pool);
    expect(rep.ratings).toEqual([{ model: 'gemini-3.5-flash-lite', up: 1, down: 1 }]);
  });
});
